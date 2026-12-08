import { Injectable, Logger } from '@nestjs/common';
import { HEADERS } from '../../config/app.config';
import { RegulatorConfig } from '../../config/regulator.types';
import { HttpClientService } from '../../common/http-client.service';
import {
  cleanHtml,
  errMsg,
  escapeRegex,
  findAll,
  monthFromAbbrev,
  naiveDate,
  search,
  stripChars,
  stripTrailingSlash,
  titleCase,
  unescapeHtml,
  urljoin,
} from '../../common/text.utils';
import { MonitorItem } from '../item.types';
import { makeItem } from './make-item';

/**
 * A date shown on a listing. Numeric dates are day first unless the regulator says
 * otherwise (11-08-2026; NFIU writes 12/17/2024). Month names are also understood,
 * either way round: "2 October 2026" or "October 2, 2026" (NDIC).
 */
export function parseBlockDate(text: string, order: 'dmy' | 'mdy' = 'dmy'): Date | null {
  const n = /(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2})/.exec(text);
  if (n) {
    const [a, b] = [Number(n[1]), Number(n[2])];
    return order === 'mdy' ? naiveDate(Number(n[3]), a, b) : naiveDate(Number(n[3]), b, a);
  }
  const months = '(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?';
  const dayFirst = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${months}\\s*,?\\s+(20\\d{2})\\b`, 'i').exec(text);
  if (dayFirst) {
    const mo = monthFromAbbrev(dayFirst[2]);
    return mo ? naiveDate(Number(dayFirst[3]), mo, Number(dayFirst[1])) : null;
  }
  const monthFirst = new RegExp(`\\b${months}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*,?\\s+(20\\d{2})\\b`, 'i').exec(text);
  if (monthFirst) {
    const mo = monthFromAbbrev(monthFirst[1]);
    return mo ? naiveDate(Number(monthFirst[3]), mo, Number(monthFirst[2])) : null;
  }
  return null;
}

/**
 * Scrapes a regulator's HTML listing page (port of fetch_from_listing).
 *
 * Four modes, chosen by which config keys are present, checked in this order:
 *   block  - each item is a self-contained element (Mozambique, DRC)
 *   table  - one item per <tr> with date, title and PDF cells (Botswana, Tanzania)
 *   anchor - PDF links whose text is the title (Kenya, Sierra Leone, ...)
 *   plain  - links matched by a pattern, title taken from the URL slug (Ghana)
 */
@Injectable()
export class ListingFetcher {
  private readonly log = new Logger('ListingFetcher');

  constructor(private readonly http: HttpClientService) {}

  async fetch(reg: RegulatorConfig): Promise<MonitorItem[]> {
    const url = reg.listingPage;
    if (!url) return [];
    let page: string;
    try {
      this.log.log(`  Trying listing page: ${url}`);
      const res = await this.http.get(url, { headers: HEADERS, timeoutMs: 30_000, reg });
      if (res.status !== 200) {
        this.log.log(`    HTTP ${res.status}`);
        return [];
      }
      page = res.text;
    } catch (e) {
      this.log.log(`    ${errMsg(e)}`);
      return [];
    }

    let items: MonitorItem[];
    if (reg.listingBlockPattern) items = this.blockMode(page, reg);
    else if (reg.listingTableMode) items = this.tableMode(page, reg);
    else if (reg.listingAnchorPattern) items = this.anchorMode(page, reg);
    else items = this.plainMode(page, reg);

    this.log.log(`    Listing yielded ${items.length} items`);
    return items;
  }

  /**
   * Block mode. The config supplies a regex splitting the page into blocks,
   * plus regexes for the title, an optional subject and an optional date.
   */
  private blockMode(page: string, reg: RegulatorConfig): MonitorItem[] {
    const items: MonitorItem[] = [];
    const seenLinks = new Set<string>();

    for (const groups of findAll(reg.listingBlockPattern!, page)) {
      // One group (the block) or two (href then block). BCC wraps each item
      // in an anchor, so the link lives in the opening tag.
      let href: string;
      let block: string;
      if (groups.length >= 2) {
        [href, block] = groups;
      } else {
        block = groups[0];
        href = search(String.raw`href=["']([^"']+)["']`, block, 'i')?.[1] ?? '';
      }
      if (!href) continue;
      const link = urljoin(reg.baseUrl, unescapeHtml(href.trim()));
      if (seenLinks.has(link)) continue;
      seenLinks.add(link);

      const tm = search(reg.listingBlockTitlePattern ?? '(?!x)x', block);
      let title = tm ? cleanHtml(tm[1]) : '';
      if (!title) continue;

      // A bare reference ("INSTRUCTION N°63") tells a reader nothing, so the
      // subject line is appended where configured.
      if (reg.listingBlockSubjectPattern) {
        const sm = search(reg.listingBlockSubjectPattern, block);
        if (sm) {
          const subject = cleanHtml(sm[1]);
          if (subject && !title.toLowerCase().includes(subject.toLowerCase())) {
            title = `${title}: ${subject}`;
          }
        }
      }

      const dm = search(reg.listingBlockDatePattern ?? '(?!x)x', block);
      const date = dm ? parseBlockDate(cleanHtml(dm[1]), reg.listingBlockDateFormat ?? 'dmy') : null;

      items.push(makeItem(link, title, date));
    }
    return items;
  }

  /**
   * Table mode. Only the FIRST PDF link per row is taken, so a translated
   * copy in a later column (Botswana's Setswana version) is not a duplicate.
   */
  private tableMode(page: string, reg: RegulatorConfig): MonitorItem[] {
    const items: MonitorItem[] = [];
    const seenLinks = new Set<string>();

    for (const [row] of findAll(String.raw`<tr\b[^>]*>(.*?)</tr>`, page)) {
      const hrefs = findAll(String.raw`<a\b[^>]*href=["']([^"']+)["']`, row, 'i').map(([h]) => h);
      const doc = hrefs.find((h) => h.toLowerCase().includes('.pdf')) ?? '';
      if (!doc) continue;
      const link = urljoin(reg.baseUrl, unescapeHtml(doc.trim()));
      if (seenLinks.has(link)) continue;
      seenLinks.add(link);

      // Publication date, three sources in order of reliability.
      let date: Date | null = null;

      // 1. An ISO <time> element (Botswana).
      const iso = search(String.raw`<time[^>]*datetime=["'](\d{4}-\d{2}-\d{2})`, row, 'i');
      if (iso) {
        const [y, m, d] = iso[1].split('-').map(Number);
        date = naiveDate(y, m, d);
      }

      // 2. YYYYMMDD prefix on the filename (Tanzania). Unambiguous, unlike the
      //    displayed dates which mix month-first and day-first.
      if (!date && reg.dateFromFilename) {
        const fm = search(String.raw`/(\d{4})(\d{2})(\d{2})\d*\.pdf`, doc, 'i');
        if (fm) date = naiveDate(Number(fm[1]), Number(fm[2]), Number(fm[3]));
      }

      // 3. A plain-text date in a cell, e.g. 04 May 2026.
      if (!date) {
        const tm2 = search(
          String.raw`\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(20\d{2})\b`,
          cleanHtml(row),
          'i',
        );
        if (tm2) {
          const mo = monthFromAbbrev(tm2[2]);
          if (mo) date = naiveDate(Number(tm2[3]), mo, Number(tm2[1]));
        }
      }

      // Title: the configured cell, then the link text, then the longest cell,
      // then the filename.
      let title = '';
      if (reg.listingTitleCellMarker) {
        const tm = search(
          String.raw`<td[^>]*${escapeRegex(reg.listingTitleCellMarker)}[^>]*>(.*?)</td>`,
          row,
        );
        if (tm) title = cleanHtml(tm[1]);
      }
      if (!title && reg.titleFromAnchor) {
        const am = search(String.raw`<a\b[^>]*href=["'][^"']+\.pdf[^"']*["'][^>]*>(.*?)</a>`, row);
        if (am) title = cleanHtml(am[1]);
        if (!title) {
          const at = search(
            String.raw`<a\b[^>]*title=["']([^"']+)["'][^>]*href=["'][^"']+\.pdf`,
            row,
            'i',
          );
          if (at) title = cleanHtml(at[1]);
        }
      }
      if (!title) {
        const cells = findAll(String.raw`<td\b[^>]*>(.*?)</td>`, row)
          .map(([c]) => cleanHtml(c))
          .filter((c) => c && !['download', 'file', 'pdf'].includes(c.toLowerCase()));
        title = cells.reduce((best, c) => (c.length > best.length ? c : best), '');
      }
      if (!title) {
        const name = unescapeHtml(doc.split('/').pop() ?? '');
        title = name.replace(/\.pdf$/i, '').replace(/%20/g, ' ').trim();
      }
      if (!title) continue;

      // "Directives on Foreign Exchange Operations - Circulars" -> drop the suffix.
      for (const suffix of reg.titleStripSuffixes ?? []) {
        title = title.replace(new RegExp(String.raw`\s*[-–]\s*${escapeRegex(suffix)}\s*$`, 'i'), '');
      }

      items.push(makeItem(link, title, date));
    }
    return items;
  }

  /** Anchor mode. The pattern captures two groups: href, then link text. */
  private anchorMode(page: string, reg: RegulatorConfig): MonitorItem[] {
    const items: MonitorItem[] = [];
    const seenLinks = new Set<string>();

    for (const [href, text = ''] of findAll(reg.listingAnchorPattern!, page)) {
      const link = urljoin(reg.baseUrl, unescapeHtml(href.trim()));
      if (seenLinks.has(link)) continue;
      seenLinks.add(link);

      let title = cleanHtml(text);
      // Generic link text tells the reader nothing, so use the filename.
      if (['read more', 'click here', 'here', 'download', 'view', 'more'].includes(
        stripChars(title.toLowerCase(), ' .:'),
      )) {
        title = '';
      }
      if (!title) {
        // Filename, minus a leading numeric file ID and the extension.
        let name = unescapeHtml(href.split('/').pop() ?? '');
        name = name.replace(/^\d+_/, '');
        title = name.replace(/\.pdf$/i, '').trim();
      }
      // Drop a trailing file size, e.g. "PSD-3 Determination | 765 kB".
      title = title.replace(/\s*\|\s*[\d.,]+\s*[kKmMgG]B.*$/, '').trim();
      // Bank of Namibia documents are all named ".aspx": nothing to call them by.
      if (!title || /^\.(aspx|pdf|html?)$/i.test(title)) continue;

      items.push(makeItem(link, title, null)); // no date published anywhere on the page
    }
    return items;
  }

  /** Plain mode: matched links, title built from the URL slug. */
  private plainMode(page: string, reg: RegulatorConfig): MonitorItem[] {
    if (!reg.listingLinkPattern) return [];
    const links = [...new Set(findAll(reg.listingLinkPattern, page, '').map(([l]) => l))].filter(
      (l) => !stripTrailingSlash(l).endsWith('/notice'),
    );
    return links.map((raw) => {
      const link = raw.trim();
      const slug = stripTrailingSlash(link).split('/').pop() ?? '';
      const title = titleCase(slug.replace(/-/g, ' ').trim());
      // Listing dates are unreliable to attribute, so none is recorded.
      return makeItem(link, title, null);
    });
  }
}
