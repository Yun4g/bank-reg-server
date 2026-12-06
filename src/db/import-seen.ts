import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { appConfig } from '../config/app.config';
import { createDb, Db } from './database';

export interface SeenImportStats {
  regulators: Array<{ key: string; file: string; ids: number; inserted: number }>;
  missingFiles: string[];
}

/**
 * Cut-over step M1 (Phase 5): every id in each regulator's seen_<key>.json becomes a
 * `baseline` publication, so the first database-pipeline run does not treat the
 * regulator's history as new. Idempotent: existing (regulator, id) pairs are skipped.
 *
 *   npm run seen:import -- --dry-run
 *   npm run seen:import            (reads STATE_DIR, default '.')
 *
 * Use the newest copies of the files: for regulators run by GitHub Actions, download
 * the latest "seen-<key>-..." cache first (see docs/phases/CUTOVER_RUNBOOK.md).
 */
export async function importSeen(db: Db, opts: { dir?: string; dryRun?: boolean } = {}): Promise<SeenImportStats> {
  const dir = path.resolve(opts.dir ?? appConfig().stateDir);
  const stats: SeenImportStats = { regulators: [], missingFiles: [] };
  const monitors = await db.regulatorMonitor.findMany({
    where: { legacyStateFile: { not: null } },
    select: { regulatorKey: true, legacyStateFile: true },
    orderBy: { regulatorKey: 'asc' },
  });
  for (const m of monitors) {
    const file = path.join(dir, m.legacyStateFile!);
    if (!fs.existsSync(file)) {
      stats.missingFiles.push(file);
      continue;
    }
    const ids = [...new Set((JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown[]).filter((x): x is string => typeof x === 'string'))];
    let inserted = 0;
    if (!opts.dryRun) {
      for (let n = 0; n < ids.length; n += 1000) {
        const r = await db.publication.createMany({
          data: ids.slice(n, n + 1000).map((id) => ({
            regulatorKey: m.regulatorKey,
            externalId: id,
            title: '(imported from the legacy seen list)',
            link: id,
            status: 'baseline' as const,
            statusReason: `imported from ${m.legacyStateFile}`,
          })),
          skipDuplicates: true,
        });
        inserted += r.count;
      }
    }
    stats.regulators.push({ key: m.regulatorKey, file: m.legacyStateFile!, ids: ids.length, inserted });
  }
  return stats;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const dryRun = process.argv.includes('--dry-run');
  const dirArg = process.argv.find((a) => a.startsWith('--dir='));
  const db = createDb(url);
  try {
    const stats = await importSeen(db, { dryRun, dir: dirArg?.slice(6) });
    for (const r of stats.regulators) console.log(`${r.key.padEnd(14)} ${String(r.ids).padStart(6)} ids in ${r.file}${dryRun ? '' : `, ${r.inserted} inserted`}`);
    for (const f of stats.missingFiles) console.warn(`missing: ${f}`);
    console.log(dryRun ? 'Dry run: nothing written.' : 'Done.');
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
