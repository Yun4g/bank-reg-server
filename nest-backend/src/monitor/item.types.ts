import type Anthropic from '@anthropic-ai/sdk';

/** One publication found on a regulator's site. */
export interface MonitorItem {
  /** Stable identity used in the seen list: the link without a trailing slash. */
  id: string;
  title: string;
  link: string;
  /** Naive (wall-clock) date stored as a UTC Date, or null when the source has none. */
  date: Date | null;
  /** dd/mm/yyyy or "" */
  dateStr: string;
  categories: string[];
  /** Filled in after analysis. */
  ai?: Analysis;
}

export interface ExtractedContent {
  text: string;
  source: 'none' | 'pdf' | 'scan' | 'page';
  images: Anthropic.ImageBlockParam[];
}

export interface Analysis {
  summary: string;
  learning_points: string[];
  call_to_action: string[];
  title_english?: string;
  no_content?: boolean;
}

/** Who an email went to. */
export interface EmailRouting {
  to: string;
  cc: string;
}

/** What a run did, returned by the HTTP API and logged by the CLI. */
export interface RunResult {
  /** Same id as the run's entry in the run history. */
  runId: string;
  regulator: string;
  status:
    | 'unknown-regulator'
    | 'no-items'
    | 'silent-first-run'
    | 'nothing-new'
    | 'nothing-relevant'
    | 'sent'
    | 'review-sent';
  retrieved: number;
  alreadySeen: number;
  newItems: number;
  agedOut: number;
  yearFiltered: number;
  classified: number;
  relevant: number;
  sentTitles: string[];
  /** Set only when an email was sent. */
  routing: EmailRouting | null;
  testMode: boolean;
}
