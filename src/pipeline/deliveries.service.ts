import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DB, Db } from '../db/database';
import { Prisma } from '../generated/prisma/client';
import { Analysis } from '../monitor/item.types';
import { MAX_ATTEMPTS } from './delivery.service';

export interface DeliveryView {
  id: string;
  regulatorKey: string | null;
  entityName: string | null;
  status: 'pending' | 'sent' | 'failed';
  reviewMode: boolean;
  subject: string;
  to: string[];
  cc: string[];
  attempts: number;
  error: string | null;
  sentAt: string | null;
  createdAt: string;
  publicationCount: number;
}

export interface DeliveryDetailView extends DeliveryView {
  publications: PublicationView[];
}

export interface PublicationView {
  id: string;
  regulatorKey: string;
  title: string;
  titleEnglish: string | null;
  link: string;
  publishedAt: string | null;
  firstSeenAt: string;
  decision: string;
  analysis: Analysis | null;
}

const deliveryInclude = {
  subscription: { select: { regulatorKey: true, entityName: true } },
  _count: { select: { items: true } },
} satisfies Prisma.DeliveryInclude;

type DeliveryRow = Prisma.DeliveryGetPayload<{ include: typeof deliveryInclude }>;

function toView(d: DeliveryRow): DeliveryView {
  return {
    id: d.id,
    regulatorKey: d.subscription?.regulatorKey ?? null,
    entityName: d.subscription?.entityName ?? null,
    status: d.status,
    reviewMode: d.reviewMode,
    subject: d.subject,
    to: d.toRecipients,
    cc: d.ccRecipients,
    attempts: d.attempts,
    error: d.error,
    sentAt: d.sentAt?.toISOString() ?? null,
    createdAt: d.createdAt.toISOString(),
    publicationCount: d._count.items,
  };
}

/**
 * Read side of deliveries and the briefing archive (Phase 5.9 / Phase 8).
 * Every tenant query is filtered by the tenant id from the session; a record of
 * another bank is answered with 404, exactly like a missing one.
 */
@Injectable()
export class DeliveriesQueryService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async listForTenant(tenantId: string, q: { limit: number; regulator?: string; status?: 'pending' | 'sent' | 'failed' }) {
    const rows = await this.db.delivery.findMany({
      where: {
        tenantId,
        ...(q.status ? { status: q.status } : {}),
        ...(q.regulator ? { subscription: { regulatorKey: q.regulator } } : {}),
      },
      include: deliveryInclude,
      orderBy: { createdAt: 'desc' },
      take: q.limit,
    });
    return rows.map(toView);
  }

  async getForTenant(tenantId: string, id: string): Promise<DeliveryDetailView> {
    const d = await this.db.delivery.findFirst({
      where: { id, tenantId },
      include: { ...deliveryInclude, items: { include: { publication: true }, orderBy: { publication: { firstSeenAt: 'asc' } } } },
    });
    if (!d) throw new NotFoundException(`No delivery with id ${id}`);
    return {
      ...toView(d),
      publications: d.items.map((sp) => ({
        id: sp.publication.id,
        regulatorKey: sp.publication.regulatorKey,
        title: sp.publication.title,
        titleEnglish: sp.publication.titleEnglish,
        link: sp.publication.link,
        publishedAt: sp.publication.publishedAt?.toISOString() ?? null,
        firstSeenAt: sp.publication.firstSeenAt.toISOString(),
        decision: sp.decision,
        analysis: ((sp.tailoredAnalysis ?? sp.publication.analysis) as unknown as Analysis) ?? null,
      })),
    };
  }

  /** The bank's briefing archive: every publication it was sent, newest first, with search. */
  async archive(tenantId: string, q: { limit: number; regulator?: string; search?: string }): Promise<PublicationView[]> {
    const rows = await this.db.subscriptionPublication.findMany({
      where: {
        decision: { in: ['sent', 'review'] },
        subscription: { tenantId, ...(q.regulator ? { regulatorKey: q.regulator } : {}) },
        delivery: { status: 'sent' },
        ...(q.search ? { publication: { title: { contains: q.search, mode: 'insensitive' } } } : {}),
      },
      include: { publication: true },
      orderBy: { publication: { firstSeenAt: 'desc' } },
      take: q.limit,
    });
    return rows.map((sp) => ({
      id: sp.publication.id,
      regulatorKey: sp.publication.regulatorKey,
      title: sp.publication.title,
      titleEnglish: sp.publication.titleEnglish,
      link: sp.publication.link,
      publishedAt: sp.publication.publishedAt?.toISOString() ?? null,
      firstSeenAt: sp.publication.firstSeenAt.toISOString(),
      decision: sp.decision,
      analysis: ((sp.tailoredAnalysis ?? sp.publication.analysis) as unknown as Analysis) ?? null,
    }));
  }

  /** Platform admins: any bank. `dead` = failed and out of automatic retries (the dead-letter list). */
  async listForAdmin(q: { limit: number; tenantId?: string; status?: 'pending' | 'sent' | 'failed'; dead?: boolean }) {
    const rows = await this.db.delivery.findMany({
      where: {
        ...(q.tenantId ? { tenantId: q.tenantId } : {}),
        ...(q.dead ? { status: 'failed', attempts: { gte: MAX_ATTEMPTS } } : q.status ? { status: q.status } : {}),
      },
      include: { ...deliveryInclude, tenant: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: q.limit,
    });
    return rows.map((d) => ({ ...toView(d), tenantId: d.tenantId, tenantName: d.tenant.name }));
  }

  /** AI tokens per bank over the last `days` (null tenant = shared work for all banks). */
  async aiUsage(days: number) {
    const since = new Date(Date.now() - days * 86_400_000);
    const groups = await this.db.aiUsage.groupBy({
      by: ['tenantId', 'purpose'],
      where: { createdAt: { gte: since } },
      _sum: { inputTokens: true, outputTokens: true },
      _count: { _all: true },
    });
    const tenants = await this.db.tenant.findMany({
      where: { id: { in: groups.map((g) => g.tenantId).filter((x): x is string => !!x) } },
      select: { id: true, name: true },
    });
    const name = new Map(tenants.map((t) => [t.id, t.name]));
    return {
      since: since.toISOString(),
      rows: groups.map((g) => ({
        tenantId: g.tenantId,
        tenantName: g.tenantId ? (name.get(g.tenantId) ?? null) : 'shared (all banks)',
        purpose: g.purpose,
        calls: g._count._all,
        inputTokens: g._sum.inputTokens ?? 0,
        outputTokens: g._sum.outputTokens ?? 0,
      })),
    };
  }

  /** Operational numbers for a dashboard or uptime check (Phase 12). */
  async metrics() {
    const day = new Date(Date.now() - 86_400_000);
    const [runs24h, failedRuns24h, pending, failed, dead, sent24h, modes] = await Promise.all([
      this.db.run.count({ where: { startedAt: { gte: day } } }),
      this.db.run.count({ where: { startedAt: { gte: day }, status: 'failed' } }),
      this.db.delivery.count({ where: { status: 'pending' } }),
      this.db.delivery.count({ where: { status: 'failed', attempts: { lt: MAX_ATTEMPTS } } }),
      this.db.delivery.count({ where: { status: 'failed', attempts: { gte: MAX_ATTEMPTS } } }),
      this.db.delivery.count({ where: { status: 'sent', sentAt: { gte: day } } }),
      this.db.regulatorMonitor.groupBy({ by: ['pipelineMode'], _count: { _all: true } }),
    ]);
    return {
      at: new Date().toISOString(),
      runs: { last24h: runs24h, failedLast24h: failedRuns24h },
      deliveries: { pending, failedRetrying: failed, deadLetter: dead, sentLast24h: sent24h },
      pipelineModes: Object.fromEntries(modes.map((m) => [m.pipelineMode, m._count._all])),
    };
  }
}
