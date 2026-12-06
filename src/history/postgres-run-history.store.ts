import { Db } from '../db/database';
import { RunStatus } from '../db/schema';
import { Run } from '../generated/prisma/client';
import { MAX_RUNS, RunHistoryStore, RunListQuery, RunRecord } from './run-record';

function toRecord(row: Run): RunRecord {
  return {
    id: row.id,
    regulator: row.regulator,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt.toISOString(),
    status: row.status as RunStatus,
    outcome: row.outcome,
    counts: {
      retrieved: row.retrieved,
      alreadySeen: row.alreadySeen,
      newItems: row.newItems,
      agedOut: row.agedOut,
      yearFiltered: row.yearFiltered,
      classified: row.classified,
      relevant: row.relevant,
    },
    titlesSent: Array.isArray(row.titlesSent) ? row.titlesSent.filter((t): t is string => typeof t === 'string') : [],
    routing: row.routingTo === null ? null : { to: row.routingTo, cc: row.routingCc ?? '' },
    testMode: row.testMode,
    triggeredBy: row.triggeredBy,
    error: row.error,
    deliveriesCount: row.deliveriesCount,
    trigger: row.trigger,
    triggeredByTenantId: row.triggeredByTenantId,
  };
}

/** Run history in the `runs` table, trimmed to the latest MAX_RUNS rows. */
export class PostgresRunHistoryStore implements RunHistoryStore {
  readonly kind = 'postgres' as const;

  constructor(private readonly db: Db) {}

  async append(r: RunRecord): Promise<void> {
    await this.db.$transaction(async (tx) => {
      await tx.run.create({
        data: {
          id: r.id,
          regulator: r.regulator,
          startedAt: new Date(r.startedAt),
          finishedAt: new Date(r.finishedAt),
          status: r.status,
          outcome: r.outcome,
          retrieved: r.counts.retrieved,
          alreadySeen: r.counts.alreadySeen,
          newItems: r.counts.newItems,
          agedOut: r.counts.agedOut,
          yearFiltered: r.counts.yearFiltered,
          classified: r.counts.classified,
          relevant: r.counts.relevant,
          titlesSent: r.titlesSent,
          routingTo: r.routing?.to ?? null,
          routingCc: r.routing?.cc ?? null,
          testMode: r.testMode,
          triggeredBy: r.triggeredBy,
          error: r.error,
          deliveriesCount: r.deliveriesCount ?? 0,
          ...(r.trigger ? { trigger: r.trigger } : {}),
          triggeredByTenantId: r.triggeredByTenantId ?? null,
        },
      });
      const stale = await tx.run.findMany({
        select: { id: true },
        orderBy: [{ startedAt: 'desc' }, { id: 'asc' }],
        skip: MAX_RUNS,
      });
      if (stale.length) await tx.run.deleteMany({ where: { id: { in: stale.map((s) => s.id) } } });
    });
  }

  async list(query: RunListQuery): Promise<RunRecord[]> {
    if (query.regulators && !query.regulators.length) return [];
    const rows = await this.db.run.findMany({
      where: query.regulators ? { regulator: { in: query.regulators } } : undefined,
      orderBy: { startedAt: 'desc' },
      take: query.limit,
    });
    return rows.map(toRecord);
  }

  async get(id: string): Promise<RunRecord | null> {
    const row = await this.db.run.findUnique({ where: { id } });
    return row ? toRecord(row) : null;
  }
}
