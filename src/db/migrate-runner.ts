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
  // Resolved through the connection's search_path (public by default), so an
  // isolated schema such as a test schema is checked correctly too.
  const [row] = await db.$queryRaw<Array<{ exists: boolean }>>`select to_regclass(${name}) is not null as exists`;
  return row.exists;
}

async function appliedMigrations(db: Db): Promise<string[]> {
  if (!(await tableExists(db, '_prisma_migrations'))) return [];
  const rows = await db.$queryRaw<Array<{ migration_name: string }>>`
    select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null`;
  return rows.map((r) => r.migration_name);
}

export async function migrateToLatest(url: string): Promise<string[]> {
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
