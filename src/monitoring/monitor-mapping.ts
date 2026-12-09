import { JsonSource, Keyword, ListingSettings, RegulatorConfig } from '../config/regulator.types';
import { EffectiveKeywords, KeywordKindName } from './keyword-resolver';
import { MonitorSettings, MonitorSource } from './monitor-config.schema';


export interface MonitorRow extends MonitorSettings {
  regulatorKey: string;
  source: unknown;
}


export interface KeywordSeed {
  kind: KeywordKindName;
  keyword: string;
  /** 'word' for short keywords that must not match inside other words ('act' vs 'impact'). */
  match: 'contains' | 'word';
}

const LISTING_KEYS: (keyof ListingSettings)[] = [
  'listingPage',
  'listingLinkPattern',
  'listingAnchorPattern',
  'listingTableMode',
  'listingTitleCellMarker',
  'titleFromAnchor',
  'dateFromFilename',
  'titleStripSuffixes',
  'listingBlockPattern',
  'listingBlockTitlePattern',
  'listingBlockDatePattern',
  'listingBlockDateFormat',
  'listingBlockSubjectPattern',
];


export const KEYWORD_FIELDS: Record<KeywordKindName, 'requireKeywords' | 'hardExcludeKeywords' | 'instrumentKeywords' | 'noiseKeywords'> = {
  require: 'requireKeywords',
  hard_exclude: 'hardExcludeKeywords',
  instrument: 'instrumentKeywords',
  noise: 'noiseKeywords',
};


function pick<T extends object, K extends keyof T>(obj: T, keys: K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}


export function configToMonitor(
  key: string,
  cfg: RegulatorConfig,
  scheduleCron: string | null = null,
): { source: MonitorSource; settings: MonitorSettings; keywords: KeywordSeed[] } {
  const source: MonitorSource = {
    display: {
       country: cfg.country,
        regulator: cfg.regulator, 
        shortName: cfg.shortName },
    language: cfg.language,
    baseUrl: cfg.baseUrl,
    feeds: [...cfg.feeds],
    ...pick(cfg, LISTING_KEYS),
    ...pick(cfg, ['combineFeeds', 'listingPages', 'jsonSources', 'caBundle', 'pdfInScriptPattern']),
    legacy: {
      subsidiary: cfg.subsidiary,
      ...(cfg.subsidiaryBranding !== undefined ? { subsidiaryBranding: cfg.subsidiaryBranding } : {}),
    },
  };
  const settings: MonitorSettings = {
    silentFirstRun: !!cfg.silentFirstRun,
    yearLookback: cfg.yearLookback ?? null,
    daysLookback: cfg.daysLookback ?? 90,
    readScanned: !!cfg.readScanned,
    noPageFallback: !!cfg.noPageFallback,
    maxPdfChars: cfg.maxPdfChars ?? null,
    scannedMaxPages: cfg.scannedMaxPages ?? null,
    bulkThreshold: cfg.bulkThreshold ?? 5,

    useGlobalKeywords: false,
    scheduleCron,
    scheduleTimezone: 'UTC',
    regulatorRole: cfg.regulatorRole ?? null,
    flagColors: [...cfg.flagColors],
    footerNote: cfg.footerNote ?? null,
    legacyStateFile: cfg.stateFile,
  };
  const keywords: KeywordSeed[] = [];
  for (const [kind, field] of Object.entries(KEYWORD_FIELDS) as [KeywordKindName, keyof RegulatorConfig][]) {
    for (const k of (cfg[field] as Keyword[] | undefined) ?? []) {
      keywords.push(typeof k === 'string' ? { kind, keyword: k, match: 'contains' } : { kind, keyword: k.keyword, match: k.match });
    }
  }
  return { source, settings, keywords };
}

export function monitorToConfig(row: MonitorRow, keywords: EffectiveKeywords): RegulatorConfig {
  const s = row.source as MonitorSource;
  const cfg: RegulatorConfig = {
    country: s.display.country,
    subsidiary: s.legacy?.subsidiary ?? '',
    regulator: s.display.regulator,
    shortName: s.display.shortName,
    baseUrl: s.baseUrl,
    feeds: [...(s.feeds ?? [])],
    ...pick(s, LISTING_KEYS),
    language: s.language,
    stateFile: row.legacyStateFile ?? `seen_${row.regulatorKey}.json`,
    flagColors: [...(row.flagColors ?? [])],
    silentFirstRun: row.silentFirstRun,
    readScanned: row.readScanned,
    noPageFallback: row.noPageFallback,
    daysLookback: row.daysLookback,
    bulkThreshold: row.bulkThreshold,
  };

  

  if (s.combineFeeds !== undefined) cfg.combineFeeds = s.combineFeeds;
  if (s.listingPages) cfg.listingPages = s.listingPages as ListingSettings[];
  if (s.jsonSources) cfg.jsonSources = s.jsonSources as JsonSource[];
  if (s.caBundle) cfg.caBundle = s.caBundle;
  if (s.pdfInScriptPattern !== undefined) cfg.pdfInScriptPattern = s.pdfInScriptPattern;
  if (s.legacy?.subsidiaryBranding !== undefined) cfg.subsidiaryBranding = s.legacy.subsidiaryBranding;
  if (row.yearLookback !== null) cfg.yearLookback = row.yearLookback;
  if (row.maxPdfChars !== null) cfg.maxPdfChars = row.maxPdfChars;
  if (row.scannedMaxPages !== null) cfg.scannedMaxPages = row.scannedMaxPages;
  if (row.regulatorRole !== null) cfg.regulatorRole = row.regulatorRole;
  if (row.footerNote !== null) cfg.footerNote = row.footerNote;
  for (const [kind, field] of Object.entries(KEYWORD_FIELDS) as [KeywordKindName, (typeof KEYWORD_FIELDS)[KeywordKindName]][]) {
    if (keywords[kind].length) cfg[field] = keywords[kind];
  }
  return cfg;
}
