import { sql } from 'kysely';
import { createDb, Db, migrateToLatest } from '../db/database';
import { RunRecord } from '../history/run-record';

/**
 * Integration specs run against a real PostgreSQL database named by
 * TEST_DATABASE_URL. When it is not set they are skipped (not failed).
 * The database is wiped, so never point this at real data.
 */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? '';
export const describeIfDb = TEST_DATABASE_URL ? describe : describe.skip;

export async function openTestDb(): Promise<Db> {
  const db = createDb(TEST_DATABASE_URL);
  await migrateToLatest(db);
  return db;
}

export async function wipe(db: Db): Promise<void> {
  await sql`truncate audit_log, runs, tenant_regulators, tenant_users, tenant_directories, tenants cascade`.execute(db);
}

let counter = 0;
/** A valid run record; startedAt increases with each call unless given. */
export function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  counter++;
  const started = new Date(Date.UTC(2026, 0, 1) + counter * 60_000);
  const hex = counter.toString(16).padStart(12, '0');
  return {
    id: `00000000-0000-4000-8000-${hex}`,
    regulator: 'ghana',
    startedAt: started.toISOString(),
    finishedAt: new Date(started.getTime() + 5_000).toISOString(),
    status: 'success',
    outcome: 'nothing-new',
    counts: { retrieved: 10, alreadySeen: 10, newItems: 0, agedOut: 0, yearFiltered: 0, classified: 0, relevant: 0 },
    titlesSent: [],
    routing: null,
    testMode: false,
    triggeredBy: 'scheduler',
    error: null,
    ...overrides,
  };
}
