import { createDb, Db } from '../db/database';
import { migrateToLatest } from '../db/migrate-runner';
import { RunRecord } from '../history/run-record';

/**
 * Integration specs run against a real PostgreSQL database named by
 * TEST_DATABASE_URL. When it is not set they are skipped (not failed).
 * The database is wiped, so never point this at real data.
 */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? '';
export const describeIfDb = TEST_DATABASE_URL ? describe : describe.skip;

/**
 * The tests truncate tables, so they must never reach the real database.
 * Refuses when TEST_DATABASE_URL names the same server and database as
 * DATABASE_URL, whatever its query parameters: a `schema` or `search_path`
 * option is NOT isolation, because the Prisma driver adapter ignores it and
 * connects to the default schema.
 */
export function assertSeparateTestDatabase(testUrl: string, appUrl: string | undefined): void {
  if (!appUrl) return;
  const id = (u: string) => {
    const x = new URL(u);
    return `${x.hostname.toLowerCase()}:${x.port || '5432'}${x.pathname}`;
  };
  if (id(testUrl) === id(appUrl)) {
    throw new Error(
      'TEST_DATABASE_URL points at the same database as DATABASE_URL. The integration tests wipe the database, ' +
        'so they need a separate, disposable database (a schema or search_path option is not enough).',
    );
  }
}

export async function openTestDb(): Promise<Db> {
  assertSeparateTestDatabase(TEST_DATABASE_URL, process.env.DATABASE_URL);
  await migrateToLatest(TEST_DATABASE_URL);
  return createDb(TEST_DATABASE_URL);
}

export async function wipe(db: Db): Promise<void> {
  await db.$executeRaw`truncate audit_log, runs, consumed_tokens, regulator_requests, subscription_publications, deliveries, publications, subscription_recipients, keyword_rules, tenant_branding, tenant_regulators, tenant_users, tenants, regulator_sources, regulator_jurisdictions, regulator_monitors, regulators, countries cascade`;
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

/** The `rm_session=<jwt>` pair from a response's Set-Cookie header, for the next request's Cookie header. */
export function sessionCookieOf(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? (raw as string[]) : typeof raw === 'string' ? [raw] : [];
  const found = list.find((c) => c.startsWith('rm_session='));
  if (!found) throw new Error('No rm_session cookie in the response');
  return found.split(';')[0];
}
