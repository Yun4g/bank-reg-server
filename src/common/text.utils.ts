/**
 * Small helpers that reproduce the Python standard-library behaviour the
 * original monitor relied on (re, html.unescape, urljoin, quote, strptime).
 *
 * Keeping them faithful matters for one practical reason: item IDs are built
 * from links, and the seen_<country>.json state files written by the Python
 * version must still match after the switch, or every old item would look new.
 */
import { decode } from 'he';

/** Compile a Python-style pattern with re.S | re.I (or other flags). */
export function rx(pattern: string, flags = 'si'): RegExp {
  return new RegExp(pattern, flags);
}

/** re.findall: every match, as its capture groups (or the whole match if none). */
export function findAll(pattern: string, text: string, flags = 'si'): string[][] {
  const re = new RegExp(pattern, flags.includes('g') ? flags : flags + 'g');
  const out: string[][] = [];
  for (const m of text.matchAll(re)) {
    out.push(m.length > 1 ? m.slice(1).map((g) => g ?? '') : [m[0]]);
  }
  return out;
}

/** re.search, returning the match or null. */
export function search(pattern: string, text: string, flags = 'si'): RegExpExecArray | null {
  return new RegExp(pattern, flags.replace('g', '')).exec(text);
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** html.unescape */
export function unescapeHtml(s: string): string {
  return decode(s ?? '');
}

/** Escape text for safe insertion into the email HTML. */
export function escapeHtml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Strip tags, unescape entities, collapse whitespace. */
export function cleanHtml(text: string): string {
  if (!text) return '';
  let t = text.replace(/<[^>]+>/g, ' ');
  t = unescapeHtml(t);
  return t.replace(/\s+/g, ' ').trim();
}

export function collapseWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Python str.strip(chars) */
export function stripChars(s: string, chars: string): string {
  const set = new Set(chars.split(''));
  let a = 0;
  let b = s.length;
  while (a < b && set.has(s[a])) a++;
  while (b > a && set.has(s[b - 1])) b--;
  return s.slice(a, b);
}

/** Python link.rstrip("/") */
export function stripTrailingSlash(s: string): string {
  return s.replace(/\/+$/, '');
}

/** Python str.title() */
export function titleCase(s: string): string {
  return s.replace(/\p{L}+/gu, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
}

/** urllib.parse.quote(s) with the default safe="/" */
export function pyQuote(s: string): string {
  return encodeURIComponent(s)
    .replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%2F/g, '/');
}

/**
 * urllib.parse.urljoin. Unlike `new URL()`, it does not percent-encode or
 * otherwise normalise the result, so IDs match those the Python version stored.
 */
export function urljoin(base: string, href: string): string {
  if (!base) return href;
  if (!href) return base;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return href;

  const m = /^([a-z][a-z0-9+.-]*:)?(\/\/[^/?#]*)?([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(base);
  const scheme = m?.[1] ?? '';
  const authority = m?.[2] ?? '';
  const basePath = m?.[3] ?? '';
  const baseQuery = m?.[4] ?? '';

  if (href.startsWith('//')) return scheme + href;
  if (href.startsWith('#')) return scheme + authority + basePath + baseQuery + href;
  if (href.startsWith('?')) return scheme + authority + basePath + href;

  const cut = href.search(/[?#]/);
  const hrefPath = cut === -1 ? href : href.slice(0, cut);
  const tail = cut === -1 ? '' : href.slice(cut);

  let merged: string;
  if (hrefPath.startsWith('/')) {
    merged = hrefPath;
  } else {
    const dir = basePath.slice(0, basePath.lastIndexOf('/') + 1) || '/';
    merged = dir + hrefPath;
  }

  // RFC 3986 remove_dot_segments
  const input = merged.split('/');
  const output: string[] = [];
  input.forEach((seg, i) => {
    const last = i === input.length - 1;
    if (seg === '.') {
      if (last) output.push('');
      return;
    }
    if (seg === '..') {
      if (output.length > 1) output.pop();
      if (last) output.push('');
      return;
    }
    output.push(seg);
  });

  return scheme + authority + output.join('/') + tail;
}

export function isPdfUrl(url: string): boolean {
  if (!url) return false;
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.pdf');
  } catch {
    return url.split(/[?#]/)[0].toLowerCase().endsWith('.pdf');
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

// ─────────────────────────────────────────────
//  Dates
//  Python used naive datetimes. Here a naive wall-clock time is stored as a
//  Date whose UTC fields hold that wall-clock value.
// ─────────────────────────────────────────────

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** datetime(y, m, d, ...) with the same ValueError behaviour (returns null). */
export function naiveDate(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): Date | null {
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return dt;
}

export function monthFromAbbrev(abbrev: string): number | undefined {
  return MONTHS[abbrev.slice(0, 3).toLowerCase()];
}

/** strftime("%d/%m/%Y") */
export function formatDateStr(d: Date | null): string {
  if (!d) return '';
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${d.getUTCFullYear()}`;
}

/** datetime.now().strftime("%d %B %Y"), e.g. "30 November 2026" */
export function longToday(): string {
  const now = new Date();
  return `${String(now.getDate()).padStart(2, '0')} ${MONTH_NAMES[now.getMonth()]} ${now.getFullYear()}`;
}

/** "Now" in the same naive representation the parsed dates use. */
export function naiveNow(): Date {
  const n = new Date();
  return new Date(
    Date.UTC(n.getFullYear(), n.getMonth(), n.getDate(), n.getHours(), n.getMinutes(), n.getSeconds()),
  );
}

/** (now - date).days */
export function ageInDays(date: Date): number {
  return Math.floor((naiveNow().getTime() - date.getTime()) / 86_400_000);
}

/** email.utils.parsedate_to_datetime(...).replace(tzinfo=None) */
export function parseRssDate(value: string): Date | null {
  if (!value) return null;
  const m = /(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(
    value.trim(),
  );
  if (!m) return null;
  const mo = monthFromAbbrev(m[2]);
  if (!mo) return null;
  let y = Number(m[3]);
  if (y < 100) y += y > 49 ? 1900 : 2000;
  return naiveDate(y, mo, Number(m[1]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0));
}

/** parse_any_date: the formats seen in regulator JSON feeds. */
export function parseAnyDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === '' || value === false) return null;
  let v = String(value).trim();
  const wrapped = /datetime="([^"]+)"/.exec(v); // Drupal wraps dates in <time>
  if (wrapped) v = wrapped[1];

  // SARB: "Oct 1, 2026, 2:00:00 AM"
  const sarb = /^([A-Za-z]{3}) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}):(\d{2}) (AM|PM)$/i.exec(v);
  if (sarb) {
    const mo = monthFromAbbrev(sarb[1]);
    let h = Number(sarb[4]);
    if (h < 1 || h > 12 || !mo) return null;
    const pm = sarb[7].toUpperCase() === 'PM';
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
    return naiveDate(Number(sarb[3]), mo, Number(sarb[2]), h, Number(sarb[5]), Number(sarb[6]));
  }

  // ISO 8601 (BNR "2026-08-26T22:00:00.000Z", Drupal "2026-08-26T22:00:00+00:00",
  // plain "2026-08-26"). Like fromisoformat().replace(tzinfo=None), the
  // wall-clock value is kept and the offset dropped.
  const iso =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(v);
  if (iso) {
    return naiveDate(
      Number(iso[1]), Number(iso[2]), Number(iso[3]),
      Number(iso[4] ?? 0), Number(iso[5] ?? 0), Number(iso[6] ?? 0),
    );
  }
  return null;
}

/**
 * A year written into a title, e.g. "Banking Circular No. 1 of 2026".
 * null means "no year": callers must treat that as keep, never as drop.
 */
export function yearFromTitle(title: string): number | null {
  const m = /\bof\s+(\d{4})\b/i.exec(title);
  return m ? Number(m[1]) : null;
}

/** Pull one tag's contents out of an RSS <item>, handling CDATA. */
export function extractTag(block: string, tag: string): string {
  let m = new RegExp(`<${tag}\\b[^>]*>\\s*<!\\[CDATA\\[(.*?)\\]\\]>\\s*</${tag}>`, 'si').exec(block);
  if (m) return m[1].trim();
  m = new RegExp(`<${tag}\\b[^>]*>(.*?)</${tag}>`, 'si').exec(block);
  return m ? m[1].trim() : '';
}

/** Strip a ```json fence the model sometimes adds, then JSON.parse. */
export function parseModelJson<T>(raw: string): T {
  let text = raw.trim();
  if (text.startsWith('```')) {
    text = text.split('```')[1] ?? '';
    if (text.startsWith('json')) text = text.slice(4);
    text = text.trim();
  }
  return JSON.parse(text) as T;
}

export function errMsg(e: unknown, max = 120): string {
  const err = e as { name?: string; message?: string };
  return `${err?.name ?? 'Error'}: ${String(err?.message ?? e).slice(0, max)}`;
}
