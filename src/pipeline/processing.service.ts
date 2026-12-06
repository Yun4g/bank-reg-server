import { Inject, Injectable, Logger } from '@nestjs/common';
import { appConfig } from '../config/app.config';
import { RegulatorConfig } from '../config/regulator.types';
import { ageInDays, formatDateStr, yearFromTitle } from '../common/text.utils';
import { DB, Db } from '../db/database';
import { Prisma } from '../generated/prisma/client';
import { AiService, sharedBriefingContext } from '../monitor/ai.service';
import { ClassifierService } from '../monitor/classifier.service';
import { ContentService } from '../monitor/content.service';
import { ItemFetcherService } from '../monitor/fetchers/item-fetcher.service';
import { Analysis, MonitorItem } from '../monitor/item.types';
import { AiUsageRecorder } from './ai-usage.recorder';
import { PlatformStatus, statusFromVerdict } from './decisions';

export interface ProcessResult {
  status: 'no-items' | 'silent-first-run' | 'nothing-new' | 'processed';
  retrieved: number;
  alreadySeen: number;
  newItems: number;
  agedOut: number;
  yearFiltered: number;
  classified: number;
  relevant: number;
  /** More relevant items than the regulator's bulk threshold in this run (decision D3). */
  bulk: boolean;
  /** Ids of the publications this run inserted (to link them to the run afterwards). */
  insertedIds: string[];
}

const CHUNK = 500;

/**
 * Stage A of the tenant-aware pipeline (Phase 5): the work done ONCE per regulator,
 * whoever subscribes. Fetch, find what is new against `publications` (the global
 * seen list that replaces seen_<key>.json), filter, classify with the regulator's
 * keywords and a bank-neutral AI prompt, and analyse each relevant publication once.
 */
@Injectable()
export class ProcessingService {
  private readonly log = new Logger('Processing');

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly fetcher: ItemFetcherService,
    private readonly classifier: ClassifierService,
    private readonly content: ContentService,
    private readonly ai: AiService,
    private readonly usage: AiUsageRecorder,
  ) {}

  /** Active subscriptions of active banks for this regulator. */
  async subscriberCount(key: string): Promise<number> {
    return this.db.subscription.count({ where: { regulatorKey: key, active: true, tenant: { status: 'active' } } });
  }

  async process(key: string, reg: RegulatorConfig): Promise<ProcessResult> {
    const cfg = appConfig();
    const result: ProcessResult = {
      status: 'nothing-new',
      retrieved: 0,
      alreadySeen: 0,
      newItems: 0,
      agedOut: 0,
      yearFiltered: 0,
      classified: 0,
      relevant: 0,
      bulk: false,
      insertedIds: [],
    };

    const fetched = await this.fetcher.fetchItems(reg);
    const items = [...new Map(fetched.map((i) => [i.id, i])).values()];
    result.retrieved = items.length;
    if (!items.length) {
      this.log.error(`${key}: no items retrieved from any source.`);
      return { ...result, status: 'no-items' };
    }

    const known = await this.knownIds(key, items.map((i) => i.id));
    result.alreadySeen = known.size;
    const fresh = items.filter((i) => !known.has(i.id));
    result.newItems = fresh.length;

    // Decision D7: a regulator with no publications yet records everything as a
    // baseline and sends nothing (the old silentFirstRun, always on here).
    if ((await this.db.publication.count({ where: { regulatorKey: key } })) === 0) {
      result.insertedIds = await this.insert(key, fresh.map((i) => ({ item: i, status: 'baseline' as const, reason: 'first run' })));
      this.log.log(`${key}: first run, ${fresh.length} item(s) recorded as baseline. Nothing sent.`);
      return { ...result, status: 'silent-first-run' };
    }
    if (!fresh.length) return result;

    const subscribers = await this.subscriberCount(key);
    const cutoff = reg.daysLookback ?? cfg.daysLookback;
    const minYear = reg.yearLookback === undefined || reg.yearLookback === null ? null : new Date().getFullYear() - reg.yearLookback;

    const decided: Array<{ item: MonitorItem; status: PlatformStatus; reason: string }> = [];
    let toClassify: MonitorItem[] = [];
    for (const i of fresh) {
      if (i.date && ageInDays(i.date) > cutoff) {
        decided.push({ item: i, status: 'aged_out', reason: `older than ${cutoff} days` });
        result.agedOut++;
        continue;
      }
      const y = minYear === null ? null : yearFromTitle(i.title);
      if (y !== null && minYear !== null && y < minYear) {
        decided.push({ item: i, status: 'year_filtered', reason: `title year ${y} < ${minYear}` });
        result.yearFiltered++;
        continue;
      }
      toClassify.push(i);
    }
    if (cfg.testMode && toClassify.length > 3) {
      this.log.log(`TEST MODE: classifying 3 of ${toClassify.length} item(s); the rest stay new for the next run.`);
      toClassify = toClassify.slice(0, 3);
    }

    const onUsage = this.usage.for({ regulatorKey: key });
    for (const i of toClassify) {
      const v = this.classifier.explain(i.title, reg);
      const byKeyword = statusFromVerdict(v);
      if (byKeyword) {
        decided.push({ item: i, status: byKeyword, reason: `keyword ${v.rule}` });
      } else if (!subscribers) {
        // Decision D6: nobody subscribes, so no AI is spent on this regulator.
        decided.push({ item: i, status: 'irrelevant', reason: 'ai not run: no active subscribers' });
      } else {
        const keep = await this.ai.isRelevant(i, reg, sharedBriefingContext(reg), onUsage);
        decided.push({ item: i, status: keep ? 'relevant' : 'irrelevant', reason: keep ? 'ai: relevant' : 'ai: not relevant' });
      }
    }
    result.classified = toClassify.length;
    result.relevant = decided.filter((d) => d.status === 'relevant').length;
    result.bulk = result.relevant > (reg.bulkThreshold ?? cfg.bulkThreshold);

    result.insertedIds = await this.insert(key, decided);
    result.status = 'processed';

    if (subscribers) {
      const relevant = await this.db.publication.findMany({
        where: { regulatorKey: key, id: { in: result.insertedIds }, status: 'relevant', analysedAt: null },
      });
      for (const p of relevant) await this.analyse(key, reg, p);
    }
    this.log.log(
      `${key}: ${result.newItems} new, ${result.agedOut} aged out, ${result.yearFiltered} year-filtered, ` +
        `${result.relevant} relevant of ${result.classified} classified${result.bulk ? ' (BULK)' : ''}.`,
    );
    return result;
  }

  /** Reads and analyses one publication once, storing the shared analysis on it. Reused by rescues (D2). */
  async analyse(
    key: string,
    reg: RegulatorConfig,
    p: { id: string; externalId: string; title: string; link: string; publishedAt: Date | null; categories: string[] },
  ): Promise<Analysis> {
    const item = toItem(p);
    const content = await this.content.getContent(item, reg);
    const analysis = await this.ai.analyse(item, content, reg, sharedBriefingContext(reg), this.usage.for({ regulatorKey: key, publicationId: p.id }));
    await this.db.publication.update({
      where: { id: p.id },
      data: {
        analysis: analysis as unknown as Prisma.InputJsonValue,
        analysedAt: new Date(),
        contentSource: content.source,
        titleEnglish: analysis.title_english || null,
      },
    });
    return analysis;
  }

  private async knownIds(key: string, ids: string[]): Promise<Set<string>> {
    const known = new Set<string>();
    for (let n = 0; n < ids.length; n += CHUNK) {
      const rows = await this.db.publication.findMany({
        where: { regulatorKey: key, externalId: { in: ids.slice(n, n + CHUNK) } },
        select: { externalId: true },
      });
      rows.forEach((r) => known.add(r.externalId));
    }
    return known;
  }

  private async insert(key: string, rows: Array<{ item: MonitorItem; status: PlatformStatus; reason: string }>): Promise<string[]> {
    const ids: string[] = [];
    for (let n = 0; n < rows.length; n += CHUNK) {
      const created = await this.db.publication.createManyAndReturn({
        data: rows.slice(n, n + CHUNK).map(({ item, status, reason }) => ({
          regulatorKey: key,
          externalId: item.id,
          title: item.title.slice(0, 2000),
          link: item.link,
          publishedAt: item.date,
          categories: item.categories,
          status,
          statusReason: reason,
        })),
        skipDuplicates: true,
        select: { id: true },
      });
      ids.push(...created.map((c) => c.id));
    }
    return ids;
  }
}

/** A stored publication as the item shape the content service, AI and email builder use. */
export function toItem(p: {
  externalId: string;
  title: string;
  link: string;
  publishedAt: Date | null;
  categories: string[];
}): MonitorItem {
  const d = p.publishedAt;
  return {
    id: p.externalId,
    title: p.title,
    link: p.link,
    date: d,
    dateStr: formatDateStr(d),
    categories: p.categories ?? [],
  };
}
