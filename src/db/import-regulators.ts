import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { REGULATORS } from '../config/regulators.config';
import { Prisma } from '../generated/prisma/client';
import { DATA_DIR, Dataset, loadDataset, RegulatorRecord, validateDataset } from '../regulators/directory/dataset';
import { createDb, Db, Tx } from './database';

/**
 * Imports the regulator directory (data/regulators/*.json) into PostgreSQL.
 *
 *   npm run regulators:import              write
 *   npm run regulators:import -- --dry-run show what would change, write nothing
 *
 * Idempotent: keyed on ISO codes, regulator keys and (regulator, source). It
 * only adds and updates; it never deletes. Who wins on an existing regulator:
 *
 *   updatedBy 'migration'  a placeholder from the migration: fully replaced
 *   updatedBy 'import'     only the importer has written it: identity fields are
 *                          refreshed; status and monitoringStatus are left alone
 *                          (they are operational and changed by admins)
 *   updatedBy <email>      a person edited it: only empty fields are filled in
 *
 * Monitoring configuration is not touched: the production regulators keep
 * reading src/config/regulators.config.ts.
 */

type Outcome = 'created' | 'updated' | 'unchanged' | 'preserved';
const counter = (): Record<Outcome, number> => ({ created: 0, updated: 0, unchanged: 0, preserved: 0 });

export interface Stats {
  countries: Record<Outcome, number>;
  regulators: Record<Outcome, number>;
  jurisdictionsAdded: number;
  sources: Record<Outcome, number>;
  preserved: string[];
}

class DryRun extends Error {}
const day = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`) : null);

function identity(r: RegulatorRecord) {
  return {
    name: r.name,
    nameEnglish: r.nameEnglish,
    shortName: r.shortName,
    aliases: r.aliases,
    countryIso2: r.countryIso2,
    subJurisdiction: r.subJurisdiction,
    jurisdictionType: r.jurisdictionType,
    category: r.category,
    functions: r.functions,
    description: r.description,
    website: r.website,
    publicationLanguage: r.publicationLanguage,
    verificationStatus: r.verificationStatus,
    lastVerifiedAt: day(r.lastVerifiedAt),
    reviewNote: r.reviewNote,
  };
}
type Identity = ReturnType<typeof identity>;

function changed(current: Record<string, unknown>, next: Identity): (keyof Identity)[] {
  const same = (a: unknown, b: unknown) =>
    a instanceof Date || b instanceof Date ? (a as Date | null)?.getTime() === (b as Date | null)?.getTime() : JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  return (Object.keys(next) as (keyof Identity)[]).filter((k) => !same(current[k], next[k]));
}
const pick = (o: Identity, keys: (keyof Identity)[]) => Object.fromEntries(keys.map((k) => [k, o[k]]));

async function importCountries(tx: Tx, d: Dataset, s: Stats) {
  const existing = new Map((await tx.country.findMany()).map((c) => [c.iso2, c]));
  const fresh = d.countries.filter((c) => !existing.has(c.iso2));
  if (fresh.length) await tx.country.createMany({ data: fresh });
  s.countries.created += fresh.length;
  for (const c of d.countries) {
    const cur = existing.get(c.iso2);
    if (!cur) continue;
    if (cur.iso3 !== c.iso3 || cur.name !== c.name) {
      await tx.country.update({ where: { iso2: c.iso2 }, data: { iso3: c.iso3, name: c.name } });
      s.countries.updated++;
    } else s.countries.unchanged++;
  }
}

/** Same rules as before, in bulk: one read of the current rows, bulk inserts, targeted updates. */
async function importRegulators(tx: Tx, d: Dataset, s: Stats) {
  const keys = d.regulators.map((r) => r.key);
  const current = new Map((await tx.regulator.findMany({ where: { key: { in: keys } } })).map((r) => [r.key, r]));

  const fresh = d.regulators.filter((r) => !current.has(r.key));
  if (fresh.length) {
    await tx.regulator.createMany({
      data: fresh.map((r) => ({ key: r.key, ...identity(r), status: r.status, monitoringStatus: r.monitoringStatus, updatedBy: 'import' })),
    });
  }
  s.regulators.created += fresh.length;

  for (const r of d.regulators) {
    const cur = current.get(r.key);
    if (!cur) continue;
    const next = identity(r);
    if (cur.updatedBy === 'migration') {
      await tx.regulator.update({ where: { key: r.key }, data: { ...next, status: r.status, monitoringStatus: r.monitoringStatus, updatedBy: 'import' } });
      s.regulators.updated++;
    } else if (cur.updatedBy === 'import') {
      const diff = changed(cur as unknown as Record<string, unknown>, next);
      if (diff.length) {
        await tx.regulator.update({ where: { key: r.key }, data: pick(next, diff) });
        s.regulators.updated++;
      } else s.regulators.unchanged++;
    } else {
      // A person edited this record: only fill what is still empty.
      const empty = (Object.keys(next) as (keyof Identity)[]).filter((k) => {
        const v = (cur as unknown as Record<string, unknown>)[k];
        const n = next[k];
        return (v === null || (Array.isArray(v) && !v.length)) && n !== null && !(Array.isArray(n) && !n.length);
      });
      if (empty.length) await tx.regulator.update({ where: { key: r.key }, data: pick(next, empty) });
      s.regulators.preserved++;
      s.preserved.push(`${r.key} (edited by ${cur.updatedBy})`);
    }
  }

  const j = await tx.regulatorJurisdiction.createMany({
    data: d.regulators.flatMap((r) => r.jurisdictions.map((countryIso2) => ({ regulatorKey: r.key, countryIso2 }))),
    skipDuplicates: true,
  });
  s.jurisdictionsAdded += j.count;

  const sources = new Map(
    (await tx.regulatorSource.findMany({ where: { regulatorKey: { in: keys } } })).map((x) => [`${x.regulatorKey}|${x.sourceName}`, x]),
  );
  const newSources: Prisma.RegulatorSourceCreateManyInput[] = [];
  for (const r of d.regulators) {
    for (const src of r.sources) {
      const cur = sources.get(`${r.key}|${src.sourceName}`);
      const verifiedAt = day(src.verifiedAt);
      if (!cur) {
        newSources.push({ regulatorKey: r.key, sourceName: src.sourceName, sourceUrl: src.sourceUrl, listedAs: src.listedAs, listedWebsite: src.listedWebsite, verifiedAt, note: src.note });
        continue;
      }
      const update: Prisma.RegulatorSourceUpdateInput = {};
      if (JSON.stringify(cur.listedAs) !== JSON.stringify(src.listedAs)) update.listedAs = src.listedAs;
      if (cur.listedWebsite !== src.listedWebsite) update.listedWebsite = src.listedWebsite;
      if (cur.sourceUrl !== src.sourceUrl) update.sourceUrl = src.sourceUrl;
      if (cur.note !== src.note) update.note = src.note;
      if (verifiedAt && (!cur.verifiedAt || verifiedAt > cur.verifiedAt)) update.verifiedAt = verifiedAt;
      if (Object.keys(update).length) {
        await tx.regulatorSource.update({ where: { id: cur.id }, data: update });
        s.sources.updated++;
      } else s.sources.unchanged++;
    }
  }
  if (newSources.length) await tx.regulatorSource.createMany({ data: newSources });
  s.sources.created += newSources.length;
}

async function directoryChecks(db: Db) {
  const rows = (sql: Prisma.Sql) =>
    db.$queryRaw<Array<Record<string, unknown>>>(sql).then((r) => r.map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v]))));
  return {
    regulatorsSameNameAndJurisdiction: await rows(Prisma.sql`
      select lower(name) as name, coalesce(country_iso2, '-') as country, coalesce(sub_jurisdiction, '-') as sub, count(*) as n
      from regulators group by 1, 2, 3 having count(*) > 1`),
    duplicateSources: await rows(Prisma.sql`select regulator_key, source_name, count(*) as n from regulator_sources group by 1, 2 having count(*) > 1`),
    regulatorsWithoutSource: await rows(Prisma.sql`select key from regulators r where not exists (select 1 from regulator_sources s where s.regulator_key = r.key)`),
    regulatorsWithoutJurisdiction: await rows(Prisma.sql`select key from regulators r where not exists (select 1 from regulator_jurisdictions j where j.regulator_key = r.key)`),
    readyWithoutMonitoringConfig: await rows(Prisma.sql`select key from regulators where monitoring_status = 'ready'`).then((r) =>
      r.filter((x) => !Object.prototype.hasOwnProperty.call(REGULATORS, String(x.key)))),
  };
}

function countBy<T>(items: T[], key: (x: T) => string | string[]) {
  const out: Record<string, number> = {};
  for (const x of items) for (const k of ([] as string[]).concat(key(x))) out[k] = (out[k] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
}

/** Imports a dataset in one transaction. Exported for tests; the CLI is main() below. */
export async function importDataset(db: Db, dataset: Dataset, opts: { dryRun?: boolean } = {}): Promise<Stats> {
  const stats: Stats = { countries: counter(), regulators: counter(), jurisdictionsAdded: 0, sources: counter(), preserved: [] };
  try {
    await db.$transaction(
      async (tx) => {
        await importCountries(tx, dataset, stats);
        await importRegulators(tx, dataset, stats);
        if (opts.dryRun) throw new DryRun();
      },
      { timeout: 15 * 60_000, maxWait: 60_000 },
    );
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
  }
  return stats;
}

export async function checks(db: Db) {
  return directoryChecks(db);
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const unknown = process.argv.slice(2).filter((a) => a !== '--dry-run');
  if (unknown.length) throw new Error(`Unknown option(s): ${unknown.join(' ')}`);
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set.');

  const dataset = loadDataset();
  const errors = validateDataset(dataset, Object.keys(REGULATORS));
  if (errors.length) throw new Error(`Dataset failed validation:\n  - ${errors.join('\n  - ')}`);
  console.log(`Dataset ${dataset.version}: ${dataset.countries.length} countries, ${dataset.regulators.length} regulators.`);

  const db = createDb(url);
  try {
    const stats = await importDataset(db, dataset, { dryRun });

    const report = {
      generatedAt: new Date().toISOString(),
      dryRun,
      datasetVersion: dataset.version,
      changes: stats,
      dataset: {
        countries: dataset.countries.length,
        regulators: dataset.regulators.length,
        byCategory: countBy(dataset.regulators, (r) => r.category),
        byJurisdictionType: countBy(dataset.regulators, (r) => r.jurisdictionType),
        byStatus: countBy(dataset.regulators, (r) => r.status),
        byMonitoringStatus: countBy(dataset.regulators, (r) => r.monitoringStatus),
        byVerificationStatus: countBy(dataset.regulators, (r) => r.verificationStatus),
        websitesAnswered: dataset.regulators.filter((r) => r.sources.some((s) => s.sourceName === 'website-check' && s.verifiedAt)).length,
        noWebsite: dataset.regulators.filter((r) => !r.website).length,
        sources: countBy(dataset.regulators, (r) => r.sources.map((s) => s.sourceName)),
      },
      database: dryRun
        ? null
        : {
            countries: await db.country.count(),
            regulators: await db.regulator.count(),
            jurisdictions: await db.regulatorJurisdiction.count(),
            sources: await db.regulatorSource.count(),
            checks: await directoryChecks(db),
          },
    };
    console.log(JSON.stringify(report.changes, null, 2));
    if (report.database) {
      console.log(JSON.stringify({ ...report.database, checks: undefined }, null, 2));
      const failed = Object.entries(report.database.checks).filter(([, v]) => v.length);
      if (failed.length) {
        console.error(`Checks FAILED: ${failed.map(([k]) => k).join(', ')}`);
        process.exitCode = 1;
      } else console.log('All duplicate and consistency checks passed.');
      fs.writeFileSync(path.join(DATA_DIR, 'import-report.json'), JSON.stringify(report, null, 2) + '\n');
      console.log(`Report: ${path.join(DATA_DIR, 'import-report.json')}`);
    } else console.log('Dry run: nothing was written.');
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
