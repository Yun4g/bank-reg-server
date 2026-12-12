import type Anthropic from '@anthropic-ai/sdk';


export interface MonitorItem {
  id: string;
  title: string;
  link: string;
  date: Date | null;
  dateStr: string;
  categories: string[];

  ai?: Analysis;
}

export interface ExtractedContent {
  text: string;
  source: 'none' | 'pdf' | 'scan' | 'page';
  images: Anthropic.ImageBlockParam[];
}

/** A date the document itself sets: a compliance, submission, comment or effective date. */
export interface Deadline {
  /** The date as the document states it, e.g. "31 March 2027" or "within 90 days of licensing". */
  date: string;
  /** YYYY-MM-DD when the document gives an exact calendar date; absent for relative dates. */
  iso?: string;
  /** What is due by then. */
  what: string;
}

export interface Analysis {
  summary: string;
  learning_points: string[];
  call_to_action: string[];
  /** Dates set by the document. Empty when it sets none; absent on analyses made before this field existed. */
  deadlines?: Deadline[];
  title_english?: string;
  no_content?: boolean;
}

/** Keeps only well-formed deadlines from model output, earliest exact date first. */
export function cleanDeadlines(raw: unknown): Deadline[] {
  if (!Array.isArray(raw)) return [];
  const out: Deadline[] = [];
  for (const d of raw) {
    if (!d || typeof d !== 'object') continue;
    const { date, iso, what } = d as Record<string, unknown>;
    if (typeof date !== 'string' || typeof what !== 'string' || !date.trim() || !what.trim()) continue;
    // An exact date only when the document's own wording names a day ("31 March 2027",
    // "2027-03-31"); "October 2026" or "Q1 2027" stays relative, so no false countdown.
    const namesDay = /\b\d{1,2}(st|nd|rd|th|er)?\b(?!\s*(days?|jours?|months?|mois|weeks?|semaines?))/i.test(date.replace(/\b\d{4}\b/g, ''));
    const exact =
      namesDay && typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso) && !Number.isNaN(Date.parse(iso)) ? iso : undefined;
    out.push({ date: date.trim(), what: what.trim(), ...(exact ? { iso: exact } : {}) });
  }
  return out.sort((a, b) => (a.iso && b.iso ? a.iso.localeCompare(b.iso) : a.iso ? -1 : b.iso ? 1 : 0)).slice(0, 8);
}


export interface EmailRouting {
  to: string;
  cc: string;
}


export interface RunResult {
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
  routing: EmailRouting | null;
  testMode: boolean;
}
