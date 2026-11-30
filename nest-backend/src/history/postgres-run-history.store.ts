import { Selectable } from 'kysely';
import { Db } from '../db/database';
import { RunsTable } from '../db/schema';
import { MAX_RUNS, RunHistoryStore, RunListQuery, RunRecord } from './run-record';

const iso = (d: Date | string) => (d instanceof Date ? d : new Date(d)).toISOString();

function toRecord(row: Selectable<RunsTable>): RunRecord {
  return {
    id: row.id,
    regulator: row.regulator,
    startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at),
    status: row.status,
    outcome: row.outcome,
    counts: {
      retrieved: row.retrieved,
      alreadySeen: row.already_seen,
      newItems: row.new_items,
      agedOut: row.aged_out,
      yearFiltered: row.year_filtered,
      classified: row.classified,
      relevant: row.relevant,
    },
    titlesSent: Array.isArray(row.titles_sent) ? row.titles_sent : [],
    routing: row.routing_to === null ? null : { to: row.routing_to, cc: row.routing_cc ?? '' },
    testMode: row.test_mode,
    triggeredBy: row.triggered_by,
    error: row.error,
  };
}

/** Run history in the `runs` table, trimmed to the latest MAX_RUNS rows. */
export class PostgresRunHistoryStore implements RunHistoryStore {
  readonly kind = 'postgres' as const;

  constructor(private readonly db: Db) {}

  async append(r: RunRecord): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('runs')
        .values({
          id: r.id,
          regulator: r.regulator,
          started_at: r.startedAt,
          finished_at: r.finishedAt,
          status: r.status,
          outcome: r.outcome,
          retrieved: r.counts.retrieved,
          already_seen: r.counts.alreadySeen,
          new_items: r.counts.newItems,
          aged_out: r.counts.agedOut,
          year_filtered: r.counts.yearFiltered,
          classified: r.counts.classified,
          relevant: r.counts.relevant,
          titles_sent: JSON.stringify(r.titlesSent),
          routing_to: r.routing?.to ?? null,
          routing_cc: r.routing?.cc ?? null,
          test_mode: r.testMode,
          triggered_by: r.triggeredBy,
          error: r.error,
        })
        .execute();
      await trx
        .deleteFrom('runs')
        .where('id', 'in', (qb) =>
          qb.selectFrom('runs').select('id').orderBy('started_at', 'desc').orderBy('id').offset(MAX_RUNS).limit(1_000_000),
        )
        .execute();
    });
  }

  async list(query: RunListQuery): Promise<RunRecord[]> {
    let q = this.db.selectFrom('runs').selectAll().orderBy('started_at', 'desc').limit(query.limit);
    if (query.regulators) {
      if (!query.regulators.length) return [];
      q = q.where('regulator', 'in', query.regulators);
    }
    return (await q.execute()).map(toRecord);
  }

  async get(id: string): Promise<RunRecord | null> {
    const row = await this.db.selectFrom('runs').selectAll().where('id', '=', id).executeTakeFirst();
    return row ? toRecord(row) : null;
  }
}
