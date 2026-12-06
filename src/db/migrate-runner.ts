import { execFileSync } from 'child_process';
import * as path from 'path';
import { createDb, Db } from './database';


const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const BASELINE = '0_init';

function prisma(args: string[], url: string): void {
  const cli = require.resolve('prisma/build/index.js');
  execFileSync(process.execPath, [cli, ...args, '--config', path.join(PROJECT_ROOT, 'prisma.config.ts')], {
    cwd: PROJECT_ROOT,
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
}

async function tableExists(db: Db, name: string): Promise<boolean> {

  const [row] = await db.$queryRaw<Array<{ exists: boolean }>>`select to_regclass(${name}) is not null as exists`;
  return row.exists;
}

async function appliedMigrations(db: Db): Promise<string[]> {
  if (!(await tableExists(db, '_prisma_migrations'))) return [];
  const rows = await db.$queryRaw<Array<{ migration_name: string }>>`
    select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null`;
  return rows.map((r) => r.migration_name);
}

const RETRY_DELAYS_MS = [2_000, 5_000, 10_000];


function isUnreachable(e: unknown): boolean {
  const text = `${(e as Error)?.message ?? ''} ${JSON.stringify((e as { meta?: unknown })?.meta ?? '')}`;
  return /P1001|Can't reach database server|DatabaseNotReachable/.test(text);
}

/**
 * Applies pending migrations, retrying when the database cannot be reached.
 * Hosted Postgres (Supabase pooler) occasionally drops a connection attempt;
 * without this, one blip crashes startup. Migrations are idempotent, so retrying is safe.
 */
export async function migrateToLatest(url: string): Promise<string[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await migrateOnce(url);
    } catch (e) {
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !isUnreachable(e)) throw e;
      console.warn(`[migrate] database unreachable (attempt ${attempt + 1}), retrying in ${delay / 1000}s...`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

async function migrateOnce(url: string): Promise<string[]> {
  const db = createDb(url);
  try {
    const before = await appliedMigrations(db);
 
    if (!before.length && (await tableExists(db, 'kysely_migration')) && (await tableExists(db, 'tenants'))) {
      prisma(['migrate', 'resolve', '--applied', BASELINE], url);
    }

    try {
      prisma(['migrate', 'deploy'], url);
    } catch (e) {
      const err = e as { stdout?: Buffer; stderr?: Buffer };
      const out = `${err.stdout?.toString() ?? ''}${err.stderr?.toString() ?? ''}`.trim();
      throw new Error(`prisma migrate deploy failed${out ? `:\n${out}` : ''}`, { cause: e });
    }
    const after = await appliedMigrations(db);
    return after.filter((m) => !before.includes(m)).sort();
  } finally {
    await db.$disconnect();
  }
}
