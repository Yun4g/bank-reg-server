import { SUBSIDIARY_MAILBOXES } from '../config/app.config';
import { RegulatorConfig } from '../config/regulator.types';
import { REGULATORS } from '../config/regulators.config';
import { maskRecipients } from '../common/mask';

export interface RegulatorSummary {
  key: string;
  country: string;
  regulator: string;
  subsidiary: string;
  shortName: string;
  language: string;
  /** Where items come from: JSON data feed, RSS feed(s), or scraped HTML listing page(s). */
  sourceType: 'json' | 'rss' | 'listing';
  sources: string[];
  /** Listing pages used when every RSS feed fails. */
  fallbackSources: string[];
  flags: {
    silentFirstRun: boolean;
    readScanned: boolean;
    noPageFallback: boolean;
    combineFeeds: boolean;
    yearLookback: number | null;
    customCertificate: boolean;
    requiresSupervisoryKeyword: boolean;
  };
  keywordCounts: { instrument: number; noise: number; hardExclude: number; required: number };
  flagColors: string[];
  /** The subsidiary mailbox, masked (j***@domain.com). */
  mailboxMasked: string[];
}

function listingPages(reg: RegulatorConfig): string[] {
  if (reg.listingPages?.length) return reg.listingPages.map((p) => p.listingPage ?? '').filter(Boolean);
  return reg.listingPage ? [reg.listingPage] : [];
}

/** A read-only view of one regulator's configuration, with no secrets. */
export function summarize(key: string): RegulatorSummary {
  const reg = REGULATORS[key];
  let sourceType: RegulatorSummary['sourceType'];
  let sources: string[];
  let fallbackSources: string[] = [];
  if (reg.jsonSources?.length) {
    sourceType = 'json';
    sources = reg.jsonSources.map((s) => s.url);
  } else if (reg.feeds.length) {
    sourceType = 'rss';
    sources = [...reg.feeds];
    fallbackSources = listingPages(reg);
  } else {
    sourceType = 'listing';
    sources = listingPages(reg);
  }

  return {
    key,
    country: reg.country,
    regulator: reg.regulator,
    subsidiary: reg.subsidiary,
    shortName: reg.shortName,
    language: reg.language,
    sourceType,
    sources,
    fallbackSources,
    flags: {
      silentFirstRun: !!reg.silentFirstRun,
      readScanned: !!reg.readScanned,
      noPageFallback: !!reg.noPageFallback,
      combineFeeds: !!reg.combineFeeds,
      yearLookback: reg.yearLookback ?? null,
      customCertificate: !!reg.caBundle,
      requiresSupervisoryKeyword: !!reg.requireKeywords?.length,
    },
    keywordCounts: {
      instrument: reg.instrumentKeywords?.length ?? 0,
      noise: reg.noiseKeywords?.length ?? 0,
      hardExclude: reg.hardExcludeKeywords?.length ?? 0,
      required: reg.requireKeywords?.length ?? 0,
    },
    flagColors: reg.flagColors,
    mailboxMasked: maskRecipients(SUBSIDIARY_MAILBOXES[key] ?? ''),
  };
}
