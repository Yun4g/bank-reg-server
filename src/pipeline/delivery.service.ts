import { Inject, Injectable, Logger } from '@nestjs/common';
import { appConfig } from '../config/app.config';
import { RegulatorConfig } from '../config/regulator.types';
import { DB, Db } from '../db/database';
import { Prisma } from '../generated/prisma/client';
import { AiService } from '../monitor/ai.service';
import { ClassifierService, KeywordVerdict } from '../monitor/classifier.service';
import { Analysis, MonitorItem } from '../monitor/item.types';
import { KeywordRuleLike, resolveKeywords } from '../monitoring/keyword-resolver';
import { KEYWORD_FIELDS } from '../monitoring/monitor-mapping';
import { REGULATOR_CONFIG, RegulatorConfigSource } from '../monitoring/regulator-config.source';
import { AiUsageRecorder } from './ai-usage.recorder';
import { BriefingEmailBuilder, effectiveBranding } from './briefing-email.builder';
import { BriefingSender } from './briefing-sender';
import { decide, isReviewMode, PlatformStatus, routeRecipients } from './decisions';
import { ProcessingService, toItem } from './processing.service';

/** A failed delivery is retried until it has been attempted this many times (decision D9). */
export const MAX_ATTEMPTS = 5;
/** At most this many publications are considered per subscription per run. */
const MAX_PENDING = 200;

export interface PlannedDelivery {
  subscriptionId: string;
  tenantId: string;
  tenantName: string;
  entityName: string | null;
  reviewMode: boolean;
  titles: string[];
  to: string[];
  cc: string[];
  excluded: number;
  deliveryId: string | null;
}

export interface SendSummary {
  sent: number;
  failed: number;
  skipped: number;
}

/** Tailor every briefing (not only non-English ones) when TAILOR_BRIEFINGS=true. */
const tailorAll = () => (process.env.TAILOR_BRIEFINGS ?? 'false').toLowerCase() === 'true';

/**
 * Stage B of the tenant-aware pipeline (Phase 5): per bank.
 *
 * plan(): for every active subscription of the regulator, take the publications it
 * has not decided yet (first seen after it subscribed), apply the bank's own keyword
 * rules (D2), and write one `subscription_publications` row per publication plus one
 * pending `deliveries` row for the ones it will receive.
 *
 * send(): sends pending deliveries and retries failed ones (D9). A sent delivery is
 * never sent again; recipients are read at send time and snapshotted on the row.
 */
@Injectable()
export class DeliveryService {
  private readonly log = new Logger('Delivery');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REGULATOR_CONFIG) private readonly configs: RegulatorConfigSource,
    private readonly classifier: ClassifierService,
    private readonly processing: ProcessingService,
    private readonly ai: AiService,
    private readonly usage: AiUsageRecorder,
    private readonly builder: BriefingEmailBuilder,
    private readonly sender: BriefingSender,
  ) {}

  /**
   * Decide and create deliveries. In shadow mode the decisions are recorded with no
   * delivery (the legacy pipeline is the one sending), so nothing is sent twice when
   * the regulator later switches to the database pipeline.
   */
  async plan(key: string, reg: RegulatorConfig, opts: { runBulk: boolean; shadow: boolean }): Promise<PlannedDelivery[]> {
    const subs = await this.db.subscription.findMany({
      where: { regulatorKey: key, active: true, tenant: { status: 'active' } },
      include: {
        recipients: true,
        tenant: { select: { id: true, name: true, businessContext: true, defaultAudience: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    if (!subs.length) return [];

    const monitor = await this.db.regulatorMonitor.findUnique({ where: { regulatorKey: key }, select: { useGlobalKeywords: true } });
    const rules = (await this.db.keywordRule.findMany({
      where: {
        active: true,
        OR: [
          { scope: 'global' },
          { scope: 'regulator', regulatorKey: key },
          { scope: 'tenant', tenantId: { in: subs.map((s) => s.tenantId) }, OR: [{ regulatorKey: null }, { regulatorKey: key }] },
        ],
      },
      orderBy: { createdAt: 'asc' },
    })) as KeywordRuleLike[];

    const out: PlannedDelivery[] = [];
    for (const sub of subs) {
      const pending = await this.db.publication.findMany({
        where: {
          regulatorKey: key,
          status: { not: 'baseline' },
          firstSeenAt: { gte: sub.activeFrom },
          decisions: { none: { subscriptionId: sub.id } },
        },
        orderBy: { firstSeenAt: 'asc' },
        take: MAX_PENDING,
      });
      if (!pending.length) continue;

      const tenantRules = rules.filter((r) => r.scope === 'tenant' && r.tenantId === sub.tenantId);
      const tenantReg = tenantRules.length
        ? withKeywords(reg, resolveKeywords(rules, { regulatorKey: key, tenantId: sub.tenantId, useGlobalKeywords: monitor?.useGlobalKeywords ?? true }))
        : null;

      const included: typeof pending = [];
      const rows: Array<{ publicationId: string; decision: 'tenant_excluded' | 'not_relevant'; reason: string }> = [];
      for (const p of pending) {
        const verdict: KeywordVerdict | null = tenantReg ? this.classifier.explain(p.title, tenantReg) : null;
        const d = decide(p.status as PlatformStatus, verdict);
        if (d.include) included.push(p);
        else rows.push({ publicationId: p.id, decision: d.decision, reason: d.reason });
      }

      // Rescued items (D2) may have no shared analysis yet: analyse once, for every bank.
      for (const p of included) {
        if (!p.analysis && !opts.shadow) {
          p.analysis = (await this.processing.analyse(key, reg, p)) as unknown as Prisma.JsonValue;
        }
      }

      const reviewMode = isReviewMode(opts.runBulk, included.length, reg.bulkThreshold ?? appConfig().bulkThreshold);
      const route = routeRecipients(sub.recipients, reviewMode);
      const plan: PlannedDelivery = {
        subscriptionId: sub.id,
        tenantId: sub.tenantId,
        tenantName: sub.tenant.name,
        entityName: sub.entityName,
        reviewMode,
        titles: included.map((p) => p.title),
        to: route.to,
        cc: route.cc,
        excluded: rows.length,
        deliveryId: null,
      };

      if (opts.shadow) {
        await this.db.subscriptionPublication.createMany({
          data: [
            ...rows,
            ...included.map((p) => ({ publicationId: p.id, decision: reviewMode ? ('review' as const) : ('sent' as const), reason: 'shadow: sent by the legacy pipeline' })),
          ].map((r) => ({ ...r, subscriptionId: sub.id })),
          skipDuplicates: true,
        });
        out.push(plan);
        continue;
      }

      // Per-bank rewrite (Phase 6): non-English briefings, or every briefing when TAILOR_BRIEFINGS=true.
      const tailored = new Map<string, Analysis>();
      if (included.length && (sub.briefingLanguage.toLowerCase() !== 'en' || tailorAll())) {
        const onUsage = this.usage.for({ tenantId: sub.tenantId, regulatorKey: key });
        for (const p of included) {
          if (!p.analysis) continue;
          tailored.set(
            p.id,
            await this.ai.tailor(p.analysis as unknown as Analysis, reg, {
              bankName: sub.tenant.name,
              entityName: sub.entityName,
              audience: sub.audience ?? sub.tenant.defaultAudience,
              businessContext: sub.tenant.businessContext,
              language: sub.briefingLanguage,
            }, onUsage),
          );
        }
      }

      await this.db.$transaction(async (tx) => {
        let deliveryId: string | null = null;
        if (included.length) {
          const branding = await this.brandingFor(sub.tenantId, sub.tenant.name, tx);
          const items = included.map((p) => ({ ...toItem(p), ai: (p.analysis as unknown as Analysis) ?? undefined }));
          const delivery = await tx.delivery.create({
            data: {
              subscriptionId: sub.id,
              tenantId: sub.tenantId,
              status: 'pending',
              reviewMode,
              subject: this.builder.subject(items, reg, branding, { entityName: sub.entityName }, reviewMode),
              toRecipients: [],
              ccRecipients: [],
            },
          });
          deliveryId = delivery.id;
        }
        await tx.subscriptionPublication.createMany({
          data: [
            ...rows.map((r) => ({ ...r, subscriptionId: sub.id })),
            ...included.map((p) => ({
              subscriptionId: sub.id,
              publicationId: p.id,
              decision: reviewMode ? ('review' as const) : ('sent' as const),
              reason: p.status === 'relevant' ? null : `rescued from ${p.status}`,
              deliveryId,
              tailoredAnalysis: tailored.has(p.id) ? (tailored.get(p.id) as unknown as Prisma.InputJsonValue) : undefined,
            })),
          ],
          skipDuplicates: true,
        });
        plan.deliveryId = deliveryId;
      });
      out.push(plan);
    }
    return out;
  }

  /**
   * Sends pending deliveries and retries failed ones below MAX_ATTEMPTS.
   * `force` (an admin retry) also resends a failed delivery that ran out of attempts.
   */
  async send(where: { regulatorKey?: string; deliveryIds?: string[]; force?: boolean } = {}): Promise<SendSummary> {
    const summary: SendSummary = { sent: 0, failed: 0, skipped: 0 };
    const candidates = await this.db.delivery.findMany({
      where: {
        ...(where.deliveryIds ? { id: { in: where.deliveryIds } } : {}),
        ...(where.regulatorKey ? { subscription: { regulatorKey: where.regulatorKey } } : {}),
        OR: [{ status: 'pending' }, { status: 'failed', ...(where.force ? {} : { attempts: { lt: MAX_ATTEMPTS } }) }],
      },
      orderBy: { createdAt: 'asc' },
    });
    for (const d of candidates) {
      const outcome = await this.sendOne(d.id, d.attempts, d.status);
      summary[outcome]++;
    }
    return summary;
  }

  private async sendOne(id: string, attempts: number, status: 'pending' | 'sent' | 'failed'): Promise<'sent' | 'failed' | 'skipped'> {
    // Claim this attempt: another process that read the same row loses the race.
    const claim = await this.db.delivery.updateMany({ where: { id, attempts, status }, data: { attempts: { increment: 1 } } });
    if (claim.count !== 1) return 'skipped';

    const fail = async (error: string) => {
      await this.db.delivery.update({ where: { id }, data: { status: 'failed', error: error.slice(0, 1000) } });
      this.log.error(`Delivery ${id} failed (attempt ${attempts + 1}/${MAX_ATTEMPTS}): ${error}`);
      return 'failed' as const;
    };

    try {
      const d = await this.db.delivery.findUniqueOrThrow({
        where: { id },
        include: {
          subscription: { include: { recipients: true, tenant: { select: { name: true } } } },
          items: { include: { publication: true }, orderBy: { publication: { firstSeenAt: 'asc' } } },
        },
      });
      if (!d.subscription) return await fail('subscription removed');
      const reg = await this.configs.get(d.subscription.regulatorKey);
      if (!reg) return await fail(`regulator ${d.subscription.regulatorKey} is not configured`);
      const route = routeRecipients(d.subscription.recipients, d.reviewMode);
      if (!route.to.length) return await fail('no valid recipients configured');

      const items: MonitorItem[] = d.items.map((sp) => ({
        ...toItem(sp.publication),
        ai: ((sp.tailoredAnalysis ?? sp.publication.analysis) as unknown as Analysis) ?? undefined,
      }));
      if (!items.length) return await fail('delivery has no publications');
      const branding = await this.brandingFor(d.tenantId, d.subscription.tenant.name, this.db);
      const html = this.builder.html(items, reg, branding, { entityName: d.subscription.entityName }, d.reviewMode);

      // Sent under the platform's name (BREVO_SENDER_NAME), not the bank's; the bank's branding stays in the email body.
      const actual = await this.sender.send({ to: route.to, cc: route.cc, subject: d.subject, html, deliveryId: id });
      await this.db.delivery.update({
        where: { id },
        data: { status: 'sent', sentAt: new Date(), error: null, toRecipients: actual.to, ccRecipients: actual.cc },
      });
      this.log.log(`Delivery ${id} sent to ${actual.to.length} + ${actual.cc.length} cc via ${this.sender.channelName}.`);
      return 'sent';
    } catch (e) {
      return fail((e as Error)?.message ?? String(e));
    }
  }

  private async brandingFor(tenantId: string, tenantName: string, db: Db | Prisma.TransactionClient) {
    const row = await db.tenantBranding.findUnique({ where: { tenantId } });
    return effectiveBranding(tenantName, row);
  }
}

/** The regulator config with its four keyword lists replaced by `kw` (the bank's effective lists). */
function withKeywords(reg: RegulatorConfig, kw: ReturnType<typeof resolveKeywords>): RegulatorConfig {
  const out: RegulatorConfig = { ...reg };
  for (const [kind, field] of Object.entries(KEYWORD_FIELDS) as [keyof typeof KEYWORD_FIELDS, (typeof KEYWORD_FIELDS)[keyof typeof KEYWORD_FIELDS]][]) {
    out[field] = kw[kind];
  }
  return out;
}
