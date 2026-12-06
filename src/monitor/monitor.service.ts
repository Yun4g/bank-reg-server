import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { appConfig, legacyBriefingContext } from '../config/app.config';
import { ageInDays, yearFromTitle } from '../common/text.utils';
import { ClassifierService } from './classifier.service';
import { ContentService } from './content.service';
import { AiService } from './ai.service';
import { ItemFetcherService } from './fetchers/item-fetcher.service';
import { MonitorItem, RunResult } from './item.types';
import { MailerService } from './mailer.service';
import { StateService } from './state.service';
import { countsFrom, RUN_HISTORY, RunHistoryStore, statusFor } from '../history/run-record';
import { RegulatorConfig } from '../config/regulator.types';
import { REGULATOR_CONFIG, RegulatorConfigSource } from '../monitoring/regulator-config.source';
import { DryRunItem, DryRunReport } from './dry-run.types';


export interface LegacyRunOptions {
  triggeredBy?: string;
  runId?: string;
  trigger?: 'schedule' | 'manual' | 'cli';
  triggeredByTenantId?: string | null;
  pipeline?: 'legacy' | 'shadow';
}

@Injectable()
export class MonitorService {
  private readonly log = new Logger('Monitor');
  
  private readonly running = new Set<string>();

  constructor(
    private readonly state: StateService,
    private readonly fetcher: ItemFetcherService,
    private readonly classifier: ClassifierService,
    private readonly content: ContentService,
    private readonly ai: AiService,
    private readonly mailer: MailerService,
    @Inject(RUN_HISTORY) private readonly history: RunHistoryStore,
    @Inject(REGULATOR_CONFIG) private readonly configs: RegulatorConfigSource,
  ) {}

  isRunning(key: string): boolean {
    return this.running.has(key);
  }


  async run(rawKey: string, opts: LegacyRunOptions = {}): Promise<RunResult> {
    const key = (rawKey ?? '').trim().toLowerCase();
    if (this.running.has(key)) {
      throw new ConflictException(`A run for '${key}' is already in progress`);
    }
    this.running.add(key);

    const startedAt = new Date();
    const result: RunResult = {
      runId: opts.runId ?? randomUUID(),
      regulator: key,
      status: 'nothing-new',
      retrieved: 0,
      alreadySeen: 0,
      newItems: 0,
      agedOut: 0,
      yearFiltered: 0,
      classified: 0,
      relevant: 0,
      sentTitles: [],
      routing: null,
      testMode: appConfig().testMode,
    };

    try {
      const final = await this.runOnce(key, result);
      if (final.status !== 'unknown-regulator') {
        await this.record(final, startedAt, opts, null);
      }
      return final;
    } catch (e) {
      await this.record(result, startedAt, opts, e);
      throw e;
    } finally {
      this.running.delete(key);
    }
  }

  /** Append to the run history. A failure here is logged, never thrown. */
  private async record(result: RunResult, startedAt: Date, opts: LegacyRunOptions, error: unknown) {
    const outcome = error ? 'error' : result.status;
    try {
      await this.history.append({
        id: result.runId,
        regulator: result.regulator,
        startedAt: startedAt.toISOString(),
        finishedAt: new Date().toISOString(),
        status: statusFor(outcome),
        outcome,
        counts: countsFrom(result),
        titlesSent: result.sentTitles,
        routing: result.routing,
        testMode: result.testMode,
        triggeredBy: opts.triggeredBy || 'api',
        error: error ? String((error as Error)?.message ?? error).slice(0, 1000) : null,
        ...(opts.trigger ? { trigger: opts.trigger } : {}),
        triggeredByTenantId: opts.triggeredByTenantId ?? null,
        pipeline: opts.pipeline ?? 'legacy',
      });
    } catch (e) {
      this.log.error(`Could not write run history (${this.history.kind}): ${(e as Error)?.message ?? String(e)}`);
    }
  }

  private async runOnce(key: string, result: RunResult): Promise<RunResult> {
    const cfg = appConfig();
    const reg = await this.configs.get(key);
    if (!reg) {
      this.log.error(`Unknown REGULATOR '${key}'. Available: ${(await this.configs.keys()).join(', ')}`);
      return { ...result, status: 'unknown-regulator' };
    }

    this.log.log('='.repeat(60));
    this.log.log(`Group Monitor: ${reg.regulator} (${reg.country})${cfg.testMode ? ' [TEST MODE]' : ''}`);

    const seen = this.state.load(reg.stateFile);
    const isFirstRun = seen.size === 0;
    result.alreadySeen = seen.size;

    const allItems = await this.fetcher.fetchItems(reg);
    result.retrieved = allItems.length;
    if (!allItems.length) {
      this.log.error('No items retrieved from any source. Aborting without changing state.');
      return { ...result, status: 'no-items' };
    }

    // Silent first run: record the back catalogue as seen and email nothing,
    // so go-live does not produce one enormous batch of historical documents.
    if (isFirstRun && reg.silentFirstRun) {
      this.log.log(
        `SILENT FIRST RUN: recording ${allItems.length} existing item(s) as seen. No email will be sent. ` +
          'Future runs will alert only on genuinely new publications.',
      );
      allItems.forEach((i) => seen.add(i.id));
      this.state.save(reg.stateFile, seen);
      this.finish(reg.regulator);
      return { ...result, status: 'silent-first-run' };
    }

    const newItems = allItems.filter((i) => !seen.has(i.id));
    result.newItems = newItems.length;
    this.log.log(`Total retrieved: ${allItems.length} | Already seen: ${seen.size} | New: ${newItems.length}`);

    // Age filter on EVERY run (the NAICOM lesson: a source can present old
    // material as new, and a first-run-only filter gives no ongoing cover).
    const cutoff = reg.daysLookback ?? cfg.daysLookback;
    let recent: MonitorItem[] = [];
    const agedOut: MonitorItem[] = [];
    for (const i of newItems) {
      if (i.date && ageInDays(i.date) > cutoff) agedOut.push(i);
      else recent.push(i);
    }
    if (agedOut.length) {
      this.log.log(`Age filter: ${agedOut.length} item(s) older than ${cutoff} days, not emailing:`);
      for (const i of agedOut) {
        this.log.log(`  SKIPPING (dated ${i.dateStr}): ${i.title.slice(0, 65)}`);
        seen.add(i.id);
      }
    }
    result.agedOut = agedOut.length;

    // Year filter for undated sources, also on EVERY run. No year -> keep.
    if (reg.yearLookback !== undefined && reg.yearLookback !== null) {
      const minYear = new Date().getFullYear() - reg.yearLookback;
      const kept: MonitorItem[] = [];
      let dropped = 0;
      for (const i of recent) {
        const y = yearFromTitle(i.title);
        if (y !== null && y < minYear) {
          this.log.log(`  SKIPPING (title year ${y}, older than ${minYear}): ${i.title.slice(0, 60)}`);
          seen.add(i.id);
          dropped++;
        } else {
          kept.push(i);
        }
      }
      if (dropped) this.log.log(`Year filter: ${dropped} item(s) older than ${minYear}, not emailing`);
      result.yearFiltered = dropped;
      recent = kept;
    }

    if (isFirstRun) this.log.log(`First run. Alerting only on items from the last ${cutoff} days.`);

    if (!recent.length) {
      this.log.log('Nothing new to alert on.');
      this.state.save(reg.stateFile, seen);
      return { ...result, status: 'nothing-new' };
    }

    if (cfg.testMode) {
      this.log.log(`TEST MODE: limiting from ${recent.length} to 3 items`);
      recent = recent.slice(0, 3);
    }

    // Classification
    this.log.log(`Classifying ${recent.length} item(s)...`);
    const relevant: MonitorItem[] = [];
    for (const [n, i] of recent.entries()) {
      this.log.log(`[${n + 1}/${recent.length}] ${i.title.slice(0, 70)}`);
      if (await this.classifier.classify(i, reg, legacyBriefingContext(reg))) relevant.push(i);
      else seen.add(i.id);
    }
    result.classified = recent.length;
    result.relevant = relevant.length;

    this.log.log(`Classification: ${relevant.length} relevant of ${recent.length}`);
    if (!relevant.length) {
      this.log.log('Nothing relevant to send.');
      recent.forEach((i) => seen.add(i.id));
      this.state.save(reg.stateFile, seen);
      return { ...result, status: 'nothing-relevant' };
    }

    // Bulk safeguard: an unusually large batch is treated as a re-listing
    // event and routed to a reviewer rather than to the group.
    const bulkThreshold = reg.bulkThreshold ?? cfg.bulkThreshold;
    const reviewMode = relevant.length > bulkThreshold;
    if (reviewMode) {
      this.log.log(
        `BULK BATCH DETECTED: ${relevant.length} relevant items in one run ` +
          `(threshold ${bulkThreshold}). Routing to review.`,
      );
    }

    // Read and analyse each item
    this.log.log(`Processing ${relevant.length} item(s)...`);
    for (const [n, i] of relevant.entries()) {
      this.log.log(`[${n + 1}/${relevant.length}] ${i.title.slice(0, 70)}`);
      i.ai = await this.ai.analyse(i, await this.content.getContent(i, reg), reg, legacyBriefingContext(reg));
    }

    try {
      result.routing = await this.mailer.send(key, relevant, reg, reviewMode);
      recent.forEach((i) => seen.add(i.id));
      this.state.save(reg.stateFile, seen);
    } catch (e) {
      this.log.error(`Send failed: ${(e as Error).message}`);
      throw e;
    }

    this.finish(reg.regulator);
    return {
      ...result,
      status: reviewMode ? 'review-sent' : 'sent',
      sentTitles: relevant.map((i) => i.title),
    };
  }

  /**
   * Fetches and classifies like a live run, without sending, saving state or
   * recording a run. For admins testing a configuration before it goes live.
   * The AI is asked only when opts.useAi, at most opts.aiLimit times.
   */
  async dryRun(key: string, reg: RegulatorConfig, opts: { useAi: boolean; aiLimit: number }): Promise<DryRunReport> {
    const cfg = appConfig();
    const started = Date.now();
    const report: DryRunReport = {
      regulator: key,
      checkedAt: new Date(started).toISOString(),
      durationMs: 0,
      ok: true,
      error: null,
      retrieved: 0,
      firstRun: false,
      silentFirstRun: false,
      counts: { alreadySeen: 0, agedOut: 0, yearFiltered: 0, send: 0, skip: 0, undecided: 0, aiCalls: 0 },
      wouldGoToReview: false,
      items: [],
    };
    const done = () => ({ ...report, durationMs: Date.now() - started });

    let items: MonitorItem[];
    try {
      items = await this.fetcher.fetchItems(reg);
    } catch (e) {
      report.ok = false;
      report.error = `Fetch failed: ${(e as Error)?.message ?? String(e)}`;
      return done();
    }
    report.retrieved = items.length;
    if (!items.length) {
      report.ok = false;
      report.error = 'No items retrieved from any source. Check the feeds, listing pages and patterns.';
      return done();
    }

    const seen = this.state.load(reg.stateFile);
    report.firstRun = seen.size === 0;
    report.silentFirstRun = report.firstRun && !!reg.silentFirstRun;

    const cutoff = reg.daysLookback ?? cfg.daysLookback;
    const minYear = reg.yearLookback !== undefined && reg.yearLookback !== null ? new Date().getFullYear() - reg.yearLookback : null;
    const out: DryRunItem[] = [];
    const add = (i: MonitorItem, decision: DryRunItem['decision'], stage: DryRunItem['stage'], detail = '') => {
      out.push({ title: i.title, link: i.link, date: i.date ? i.dateStr : null, decision, stage, detail });
      report.counts[decision === 'send' ? 'send' : decision === 'skip' ? 'skip' : 'undecided']++;
    };

    for (const i of items) {
      if (seen.has(i.id)) {
        report.counts.alreadySeen++;
        add(i, 'skip', 'already_seen');
        continue;
      }
      if (i.date && ageInDays(i.date) > cutoff) {
        report.counts.agedOut++;
        add(i, 'skip', 'aged_out', `older than ${cutoff} days`);
        continue;
      }
      const y = minYear === null ? null : yearFromTitle(i.title);
      if (y !== null && minYear !== null && y < minYear) {
        report.counts.yearFiltered++;
        add(i, 'skip', 'year_filtered', `title year ${y} < ${minYear}`);
        continue;
      }
      const v = this.classifier.explain(i.title, reg);
      if (v.decision !== 'ambiguous') {
        add(i, v.decision === 'keep' ? 'send' : 'skip', v.rule as DryRunItem['stage']);
        continue;
      }
      if (opts.useAi && report.counts.aiCalls < opts.aiLimit) {
        report.counts.aiCalls++;
        const relevant = await this.ai.isRelevant(i, reg);
        add(i, relevant ? 'send' : 'skip', 'ai', relevant ? 'relevant' : 'not relevant');
      } else {
        add(i, 'undecided', 'ai_not_run');
      }
    }

    report.wouldGoToReview = report.counts.send > (reg.bulkThreshold ?? cfg.bulkThreshold);
    report.items = out.slice(0, 200);
    return done();
  }

  private finish(regulator: string) {
    this.log.log(`${regulator} monitor finished`);
    this.log.log('='.repeat(60));
  }
}
