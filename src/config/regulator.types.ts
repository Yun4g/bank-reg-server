/**
 * Shape of one regulator entry. Every field maps one-to-one onto a key in the
 * REGULATORS dict of the original group_monitor.py (snake_case -> camelCase).
 */

/** Settings that a single listing page may override (see `listingPages`). */
export interface ListingSettings {
  listingPage?: string;
  /** Plain mode: regex whose group 1 is a link; the title comes from the URL slug. */
  listingLinkPattern?: string;
  /** Anchor mode: regex with two groups, href then link text. */
  listingAnchorPattern?: string;
  /** Table mode: one item per <tr>, first PDF link in the row. */
  listingTableMode?: boolean;
  listingTitleCellMarker?: string;
  titleFromAnchor?: boolean;
  dateFromFilename?: boolean;
  titleStripSuffixes?: string[];
  /** Block mode: regex splitting the page into one block per item. */
  listingBlockPattern?: string;
  listingBlockTitlePattern?: string;
  listingBlockDatePattern?: string;
  listingBlockSubjectPattern?: string;
}

/** A JSON data feed, the same one the regulator's own website reads. */
export interface JsonSource {
  url: string;
  /** Where the list sits in the response (omit if the response IS the list). */
  listKey?: string;
  title?: string;
  link?: string;
  date?: string;
  categories?: string;
  excludeCategories?: string[];
  linkBase?: string;
  /** If set, the feed is queried with POST and this JSON body. */
  postBody?: unknown;
  /** Build the title from several fields, e.g. "{Title}: {Assunto}". */
  titleTemplate?: string;
  /** Build the link from fields, each URL-quoted. */
  linkTemplate?: string;
  /** Drupal JSON:API response (records in data[].attributes, files in included[]). */
  jsonapi?: boolean;
  fileRelationship?: string;
}

export interface RegulatorConfig extends ListingSettings {
  country: string;
  subsidiary: string;
  regulator: string;
  shortName: string;
  baseUrl: string;
  /** RSS feeds tried in order (or all merged when combineFeeds is true). */
  feeds: string[];
  combineFeeds?: boolean;
  /** Several listing pages, each may override listing settings. */
  listingPages?: ListingSettings[];
  jsonSources?: JsonSource[];

  language: string;
  stateFile: string;
  flagColors: string[];
  subsidiaryBranding?: boolean;
  /** Extra intermediate certificate (PEM) appended to the trusted roots. */
  caBundle?: string;

  silentFirstRun?: boolean;
  yearLookback?: number;
  readScanned?: boolean;
  noPageFallback?: boolean;
  pdfInScriptPattern?: string;
  maxPdfChars?: number;
  scannedMaxPages?: number;

  requireKeywords?: string[];
  hardExcludeKeywords?: string[];
  noiseKeywords?: string[];
  instrumentKeywords?: string[];

  regulatorRole?: string;
  footerNote?: string;
}
