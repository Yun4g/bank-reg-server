import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { RegulatorConfig } from '../config/regulator.types';
import { REGULATORS } from '../config/regulators.config';
import { Prisma } from '../generated/prisma/client';
import { configToMonitor } from '../monitoring/monitor-mapping';
import { createDb, Db } from './database';


export const IMPORT_ACTOR = 'import';
const MACHINE_ACTORS = new Set([IMPORT_ACTOR, 'migration']);

export interface MonitorImportStats {
  created: string[];
  updated: string[];
  unchanged: string[];
  keptAdminEdits: string[];
  missingRegulator: string[];
  rulesCreated: number;
  rulesDeleted: number;
}

export function workflowCron(key: string, dir = path.resolve(process.cwd(), '.github/workflows')): string | null {
  const file = path.join(dir, `${key}_monitor.yml`);
  if (!fs.existsSync(file)) return null;
  // The schedule is still read when commented out: a regulator moved to the database
  // pipeline has its workflow's schedule disabled, but its run times stay the same.
  const m = /^\s*(?:#\s*)?-\s*cron:\s*["']([^"']+)["']/m.exec(fs.readFileSync(file, 'utf-8'));
  return m ? m[1].trim() : null;
}


const json = (v: unknown): string =>
  JSON.stringify(v, (_k, val: unknown) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : val,
  );

export async function importMonitors(
  db: Db,
  opts: { dryRun?: boolean; regulators?: Record<string, RegulatorConfig>; cronFor?: (key: string) => string | null } = {},
): Promise<MonitorImportStats> {
  const regulators = opts.regulators ?? REGULATORS;
  const cronFor = opts.cronFor ?? ((k: string) => workflowCron(k));
  const stats: MonitorImportStats = {
    created: [],
    updated: [],
    unchanged: [],
    keptAdminEdits: [],
    missingRegulator: [],
    rulesCreated: 0,
    rulesDeleted: 0,
  };

  for (const key of Object.keys(regulators).sort()) {
    const { source, settings, keywords } = configToMonitor(key, regulators[key], cronFor(key));

    const regulator = await db.regulator.findUnique({ where: { key }, select: { key: true } });
    if (!regulator) {
      stats.missingRegulator.push(key);
      continue;
    }
    const existing = await db.regulatorMonitor.findUnique({ where: { regulatorKey: key } });
    if (existing && !MACHINE_ACTORS.has(existing.updatedBy)) {
      stats.keptAdminEdits.push(key);
      continue;
    }

    const existingRules = await db.keywordRule.findMany({
      where: { scope: 'regulator', regulatorKey: key, createdBy: IMPORT_ACTOR },
    });
    
    const id = (kind: string, keyword: string, match: string) => `${kind}\u0000${keyword}\u0000${match}`;
    const wanted = new Set(keywords.map((k) => id(k.kind, k.keyword, k.match)));
    const have = new Set(existingRules.filter((r) => r.effect === 'add').map((r) => id(r.kind, r.keyword, r.match)));
    const toDelete = existingRules.filter((r) => r.effect !== 'add' || !wanted.has(id(r.kind, r.keyword, r.match)));
    const toCreate = keywords.filter((k) => !have.has(id(k.kind, k.keyword, k.match)));

    const data = { ...settings, source: source as Prisma.InputJsonValue, updatedBy: IMPORT_ACTOR };
    const monitorChanged =
      !existing ||
      json(existing.source) !== json(source) ||
      Object.entries(settings).some(([k, v]) => json((existing as Record<string, unknown>)[k]) !== json(v));

    if (!existing) stats.created.push(key);
    else if (monitorChanged || toDelete.length || toCreate.length) stats.updated.push(key);
    else stats.unchanged.push(key);
    stats.rulesCreated += toCreate.length;
    stats.rulesDeleted += toDelete.length;
    if (opts.dryRun || (!monitorChanged && !toDelete.length && !toCreate.length)) continue;

    await db.$transaction(async (tx) => {
      await tx.regulatorMonitor.upsert({
        where: { regulatorKey: key },
        create: { regulatorKey: key, ...data },
        update: data,
      });
      if (toDelete.length) await tx.keywordRule.deleteMany({ where: { id: { in: toDelete.map((r) => r.id) } } });
      if (toCreate.length) {
        await tx.keywordRule.createMany({
          data: toCreate.map((k) => ({
            scope: 'regulator' as const,
            regulatorKey: key,
            kind: k.kind,
            effect: 'add' as const,
            keyword: k.keyword,
            match: k.match,
            createdBy: IMPORT_ACTOR,
          })),
        });
      }
      await tx.auditLog.create({
        data: {
          actor: IMPORT_ACTOR,
          action: existing ? 'monitor.reimported' : 'monitor.imported',
          tenantId: null,
          details: { regulatorKey: key, rulesCreated: toCreate.length, rulesDeleted: toDelete.length },
        },
      });
    
    }, { timeout: 60_000, maxWait: 20_000 });
  }
  return stats;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const unknown = process.argv.slice(2).filter((a) => a !== '--dry-run');
  if (unknown.length) throw new Error(`Unknown option(s): ${unknown.join(' ')}`);
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set.');

  const db = createDb(url);
  try {
    const stats = await importMonitors(db, { dryRun });
    console.log(JSON.stringify(stats, null, 2));
    if (stats.missingRegulator.length) {
      console.error(`Not in the directory: ${stats.missingRegulator.join(', ')}. Run npm run regulators:import first.`);
      process.exitCode = 1;
    }
    console.log(dryRun ? 'Dry run: nothing was written.' : 'Done.');
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
