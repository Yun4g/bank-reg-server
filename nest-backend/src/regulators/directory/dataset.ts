import * as fs from 'fs';
import * as path from 'path';
import { z } from 'zod';
import { CATEGORIES } from './directory.types';
import { normaliseName } from './names';

/**
 * The regulator directory dataset in data/regulators/. Identity only: the
 * strict schemas reject scraper settings (feeds, patterns, keywords...).
 * See docs/REGULATOR_DIRECTORY.md for how the dataset is built and refreshed.
 */

export const DATA_DIR = path.resolve(__dirname, '..', '..', '..', 'data', 'regulators');

const iso2 = z.string().regex(/^[A-Z]{2}$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const origin = z.string().regex(/^https?:\/\/[^/]+$/, 'website must be an origin like https://www.example.org');

export const countrySchema = z.strictObject({ iso2, iso3: z.string().regex(/^[A-Z]{3}$/), name: z.string().min(2) });

export const sourceSchema = z.strictObject({
  sourceName: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  sourceUrl: z.string().url().nullable(),
  listedAs: z.array(z.string()),
  listedWebsite: z.string().nullable(),
  verifiedAt: date.nullable(),
  note: z.string().nullable(),
});

export const regulatorRecordSchema = z.strictObject({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/),
  name: z.string().min(2),
  nameEnglish: z.string().min(2).nullable(),
  shortName: z.string().min(1).nullable(),
  aliases: z.array(z.string()),
  countryIso2: iso2.nullable(),
  subJurisdiction: z.string().nullable(),
  jurisdictionType: z.enum(['national', 'regional', 'international']),
  jurisdictions: z.array(iso2).min(1),
  category: z.enum(CATEGORIES),
  functions: z.array(z.enum(CATEGORIES)).min(1),
  description: z.string().nullable(),
  website: origin.nullable(),
  publicationLanguage: z.string().regex(/^[a-z]{2}$/).nullable(),
  status: z.enum(['draft', 'active', 'inactive']),
  monitoringStatus: z.enum(['not_configured', 'configured', 'testing', 'ready', 'failed']),
  verificationStatus: z.enum(['unverified', 'verified', 'needs_review']),
  lastVerifiedAt: date.nullable(),
  reviewNote: z.string().nullable(),
  sources: z.array(sourceSchema).min(1),
});

export type CountryRecord = z.infer<typeof countrySchema>;
export type RegulatorRecord = z.infer<typeof regulatorRecordSchema>;

export interface Dataset {
  version: string;
  countries: CountryRecord[];
  regulators: RegulatorRecord[];
}

function read(file: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf-8'));
}

export function loadDataset(): Dataset {
  const c = z.object({ countries: z.array(z.unknown()) }).parse(read('countries.json'));
  const r = z.object({ datasetVersion: z.string(), regulators: z.array(z.unknown()) }).parse(read('regulators.json'));
  const problems: string[] = [];
  const parse = <T>(items: unknown[], schema: z.ZodType<T>, label: (x: unknown, i: number) => string): T[] =>
    items.flatMap((item, i) => {
      const res = schema.safeParse(item);
      if (res.success) return [res.data];
      res.error.issues.forEach((issue) => problems.push(`${label(item, i)}: ${issue.path.join('.') || '(record)'}: ${issue.message}`));
      return [];
    });
  const keyOf = (x: unknown, i: number) => (x && typeof x === 'object' && 'key' in x ? `regulator '${String((x as { key: unknown }).key)}'` : `regulator #${i}`);
  const dataset = {
    version: r.datasetVersion,
    countries: parse(c.countries, countrySchema, (_x, i) => `country #${i}`),
    regulators: parse(r.regulators, regulatorRecordSchema, keyOf),
  };
  if (problems.length) throw new Error(`Regulator dataset is invalid:\n  - ${problems.slice(0, 50).join('\n  - ')}`);
  return dataset;
}

/**
 * Cross-record checks: unique keys and countries, no regulator twice in the
 * same jurisdiction, consistent jurisdictions and roles, and every production
 * monitoring key present and marked ready (and nothing else marked ready).
 */
export function validateDataset(d: Dataset, monitoredKeys: string[]): string[] {
  const errors: string[] = [];
  const dupes = <T>(items: T[], key: (x: T) => string, what: string) => {
    const seen = new Map<string, number>();
    items.forEach((x) => seen.set(key(x), (seen.get(key(x)) ?? 0) + 1));
    for (const [k, n] of seen) if (n > 1) errors.push(`Duplicate ${what}: '${k}' (${n} records)`);
  };
  dupes(d.countries, (c) => c.iso2, 'country iso2');
  dupes(d.countries, (c) => c.iso3, 'country iso3');
  dupes(d.countries, (c) => c.name.toLowerCase(), 'country name');
  dupes(d.regulators, (r) => r.key, 'regulator key');
  dupes(
    d.regulators,
    (r) => `${normaliseName(r.name)} @ ${r.countryIso2 ?? r.jurisdictions.join('+')}${r.subJurisdiction ? ` / ${r.subJurisdiction}` : ''}`,
    'regulator name in the same jurisdiction',
  );
  const countries = new Set(d.countries.map((c) => c.iso2));
  const monitored = new Set(monitoredKeys);
  for (const r of d.regulators) {
    const at = `regulator '${r.key}'`;
    if (r.countryIso2 && !countries.has(r.countryIso2)) errors.push(`${at}: unknown country ${r.countryIso2}`);
    r.jurisdictions.filter((j) => !countries.has(j)).forEach((j) => errors.push(`${at}: unknown jurisdiction ${j}`));
    if (r.jurisdictionType === 'national' && (!r.countryIso2 || r.jurisdictions.length !== 1 || r.jurisdictions[0] !== r.countryIso2)) {
      errors.push(`${at}: a national regulator covers exactly its own country`);
    }
    if (r.jurisdictionType === 'regional' && r.jurisdictions.length < 2) errors.push(`${at}: a regional body covers two or more countries`);
    if (!r.functions.includes(r.category)) errors.push(`${at}: functions must include the category`);
    if (r.verificationStatus === 'verified' && !r.lastVerifiedAt) errors.push(`${at}: verified needs lastVerifiedAt`);
    if (r.verificationStatus === 'needs_review' && !r.reviewNote) errors.push(`${at}: needs_review needs a reviewNote`);
    if (r.monitoringStatus === 'ready' && !monitored.has(r.key)) errors.push(`${at}: marked ready but has no monitoring configuration`);
  }
  for (const key of monitored) {
    const r = d.regulators.find((x) => x.key === key);
    if (!r) errors.push(`Monitored regulator '${key}' is missing from the dataset`);
    else if (r.monitoringStatus !== 'ready' || r.status !== 'active') errors.push(`Monitored regulator '${key}' must be active and ready`);
  }
  return errors;
}
