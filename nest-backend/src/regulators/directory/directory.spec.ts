import { REGULATORS } from '../../config/regulators.config';
import { Dataset, loadDataset, RegulatorRecord, validateDataset } from './dataset';
import { Searchable, searchEntries, subscribable } from './directory-search';
import { CATEGORY_LABEL, DirectoryEntry } from './directory.types';
import { initials, normaliseName, queryTokens, similarNames } from './names';

function entry(over: Partial<DirectoryEntry> & { key: string; name: string }, aliases: string[] = [], iso3: string[] = []): Searchable {
  const e: DirectoryEntry = {
    nameEnglish: null,
    shortName: null,
    country: null,
    subJurisdiction: null,
    jurisdictionType: 'national',
    jurisdictions: [],
    category: 'central_bank',
    categoryLabel: CATEGORY_LABEL.central_bank,
    functions: ['central_bank'],
    website: null,
    monitoringStatus: 'not_configured',
    subscribable: false,
    ...over,
  };
  return { entry: e, aliases, countryIso3: iso3 };
}

const JP = { iso2: 'JP', name: 'Japan' };
const NG = { iso2: 'NG', name: 'Nigeria' };
const fixtures: Searchable[] = [
  entry({ key: 'japan-fsa', name: 'Financial Services Agency', country: JP, jurisdictions: [JP], category: 'banking_supervisor', functions: ['banking_supervisor', 'securities_regulator'] }, [], ['JPN']),
  entry({ key: 'japan-boj', name: 'Bank of Japan', country: JP, jurisdictions: [JP] }, ['The Bank of Japan'], ['JPN']),
  entry({ key: 'nigeria', name: 'Central Bank of Nigeria', shortName: 'CBN', country: NG, jurisdictions: [NG], functions: ['central_bank', 'banking_supervisor'] }, [], ['NGA']),
  entry({ key: 'nigeria-sec', name: 'Securities and Exchange Commission', country: NG, jurisdictions: [NG], category: 'securities_regulator', functions: ['securities_regulator'] }, [], ['NGA']),
  entry({ key: 'nigeria-naicom', name: 'National Insurance Commission', country: NG, jurisdictions: [NG], category: 'insurance_regulator', functions: ['insurance_regulator'] }, [], ['NGA']),
];
const keys = (q: string) => searchEntries(fixtures, q).map((s) => s.entry.key);

describe('names', () => {
  it('normalises accents, case, brackets and stop words', () => {
    expect(normaliseName('Banco de Moçambique')).toBe('banco mocambique');
    expect(normaliseName('Federal Financial Supervisory Authority (BaFin)')).toBe('federal financial supervisory authority');
  });

  it('derives initials for search', () => {
    expect(initials('Financial Services Agency')).toBe('fsa');
    expect(initials('Bank of Japan')).toBe('bj');
  });

  it('recognises the same body under slightly different names, and not different bodies', () => {
    expect(similarNames('Securities and Exchange Commission', 'The Securities & Exchange Commission')).toBe(true);
    expect(similarNames('Nederlands Bank', 'De Nederlandsche Bank')).toBe(false);
    expect(similarNames('Central Bank of Nigeria', 'Securities and Exchange Commission')).toBe(false);
  });

  it('drops simple plurals from queries', () => {
    expect(queryTokens('Insurance regulators')).toEqual(['insurance', 'regulator']);
  });
});

describe('directory search', () => {
  it('finds by country name, ISO code and regulator name', () => {
    expect(keys('Japan').sort()).toEqual(['japan-boj', 'japan-fsa']);
    expect(keys('JPN').sort()).toEqual(['japan-boj', 'japan-fsa']);
    expect(keys('Financial Services Agency')).toEqual(['japan-fsa']);
    expect(keys('Nigeria')).toHaveLength(3);
  });

  it('finds by short name and by initials, ranking exact abbreviations first', () => {
    expect(keys('FSA')[0]).toBe('japan-fsa');
    expect(keys('CBN')[0]).toBe('nigeria');
  });

  it('matches category words and plurals', () => {
    expect(keys('Insurance regulators')).toEqual(['nigeria-naicom']);
    expect(keys('Central Bank').slice(0, 2).sort()).toEqual(['japan-boj', 'nigeria']);
  });

  it('requires every word to match', () => {
    expect(keys('Nigeria securities')).toEqual(['nigeria-sec']);
    expect(keys('Japan insurance')).toEqual([]);
  });

  it('only active, monitoring-ready regulators are subscribable', () => {
    expect(subscribable('active', 'ready')).toBe(true);
    expect(subscribable('active', 'not_configured')).toBe(false);
    expect(subscribable('active', 'testing')).toBe(false);
    expect(subscribable('draft', 'ready')).toBe(false);
  });
});

describe('regulator dataset (data/regulators)', () => {
  const dataset = loadDataset();

  it('passes every cross-record check', () => {
    expect(validateDataset(dataset, Object.keys(REGULATORS))).toEqual([]);
  });

  it('keeps every existing regulator key, active and monitoring-ready', () => {
    for (const key of Object.keys(REGULATORS)) {
      const r = dataset.regulators.find((x) => x.key === key);
      expect({ key, status: r?.status, monitoring: r?.monitoringStatus }).toEqual({ key, status: 'active', monitoring: 'ready' });
    }
  });

  it('marks no other regulator as monitoring-ready', () => {
    const ready = dataset.regulators.filter((r) => r.monitoringStatus === 'ready').map((r) => r.key).sort();
    expect(ready).toEqual(Object.keys(REGULATORS).sort());
  });

  it('holds several regulators for one country (Nigeria)', () => {
    const ng = dataset.regulators.filter((r) => r.jurisdictions.includes('NG'));
    expect(ng.length).toBeGreaterThanOrEqual(3);
    expect(ng.find((r) => r.key === 'nigeria')?.name).toBe('Central Bank of Nigeria');
  });

  it('gives every regulator at least one source and an explanation when review is needed', () => {
    for (const r of dataset.regulators) {
      expect(r.sources.length).toBeGreaterThan(0);
      if (r.verificationStatus === 'needs_review') expect(r.reviewNote).toBeTruthy();
    }
  });
});

describe('validateDataset', () => {
  const base: RegulatorRecord = {
    key: 'testland-fsa', name: 'Financial Supervisory Authority', nameEnglish: null, shortName: null, aliases: [],
    countryIso2: 'GH', subJurisdiction: null, jurisdictionType: 'national', jurisdictions: ['GH'],
    category: 'other_financial_supervisor', functions: ['other_financial_supervisor'], description: null,
    website: 'https://example.org', publicationLanguage: null, status: 'active', monitoringStatus: 'not_configured',
    verificationStatus: 'unverified', lastVerifiedAt: null, reviewNote: null,
    sources: [{ sourceName: 'manual', sourceUrl: null, listedAs: [], listedWebsite: null, verifiedAt: null, note: null }],
  };
  const ds = (regulators: RegulatorRecord[]): Dataset => ({ version: 't', countries: [{ iso2: 'GH', iso3: 'GHA', name: 'Ghana' }], regulators });

  it('rejects the same regulator twice in one jurisdiction', () => {
    expect(validateDataset(ds([base, { ...base, key: 'testland-fsa-2', name: 'The Financial Supervisory Authority' }]), []).join()).toMatch(/Duplicate regulator name/);
  });

  it('rejects a regulator marked ready without monitoring configuration', () => {
    expect(validateDataset(ds([{ ...base, monitoringStatus: 'ready' }]), []).join()).toMatch(/no monitoring configuration/);
  });

  it('requires production regulators to be present, active and ready', () => {
    expect(validateDataset(ds([base]), ['ghana']).join()).toMatch(/'ghana' is missing/);
  });
});
