import 'dotenv/config';
import { PLATFORM_MONITORS } from '../config/platform-monitors';
import { monitorSourceSchema } from '../monitoring/monitor-config.schema';
import { configToMonitor } from '../monitoring/monitor-mapping';
import { createDb, Db } from './database';
import { importMonitors } from './import-monitors';

/** Default schedule for platform monitors: weekdays 07:00 and 15:00 Lagos time. */
const DEFAULT_CRON = '0 7,15 * * 1-5';
const DEFAULT_TZ = 'Africa/Lagos';

/**
 * Phase 7: seeds the platform monitors (Nigeria first) into regulator_monitors.
 * Each one is put on the database pipeline and its regulator marked 'testing',
 * never 'ready': banks cannot subscribe until a platform admin has checked real
 * runs and sets monitoring_status to 'ready'. Re-running is safe; monitors an admin
 * has edited are left alone (same rule as monitors:import).
 *
 *   npm run monitors:seed-platform -- --dry-run
 */
export async function seedPlatformMonitors(db: Db, opts: { dryRun?: boolean } = {}) {
  for (const [key, cfg] of Object.entries(PLATFORM_MONITORS)) {
    monitorSourceSchema.parse(configToMonitor(key, cfg).source);
  }
  const stats = await importMonitors(db, { dryRun: opts.dryRun, regulators: PLATFORM_MONITORS, cronFor: () => DEFAULT_CRON });
  if (opts.dryRun) return stats;
  for (const key of [...stats.created, ...stats.updated]) {
    await db.$transaction([
      db.regulatorMonitor.update({
        where: { regulatorKey: key },
        data: { pipelineMode: 'database', scheduleTimezone: DEFAULT_TZ, legacyStateFile: null },
      }),
      db.regulator.updateMany({
        where: { key, monitoringStatus: { in: ['not_configured', 'configured', 'failed'] } },
        data: { monitoringStatus: 'testing' },
      }),
    ]);
  }
  return stats;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const dryRun = process.argv.includes('--dry-run');
  const db = createDb(url);
  try {
    const s = await seedPlatformMonitors(db, { dryRun });
    console.log(JSON.stringify(s, null, 2));
    console.log(dryRun ? 'Dry run: nothing written.' : 'Done. Monitors are in testing; mark ready after checking real runs.');
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
