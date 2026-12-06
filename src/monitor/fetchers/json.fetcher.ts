import { Injectable, Logger } from '@nestjs/common';
import { HEADERS } from '../../config/app.config';
import { JsonSource, RegulatorConfig } from '../../config/regulator.types';
import { HttpClientService } from '../../common/http-client.service';
import { cleanHtml, errMsg, naiveDate, parseAnyDate, pyQuote, stripChars, urljoin } from '../../common/text.utils';
import { MonitorItem } from '../item.types';
import { makeItem } from './make-item';

type Rec = Record<string, unknown>;

/** Python's `str(v or "")` */
const str = (v: unknown): string => {
  if (!v) return '';
  if (Array.isArray(v)) return v.map(String).join('|');
  return String(v);
};

/** "02/12/2026" read as day/month/year or month/day/year; null when it is not a valid date. */
export const slashDate = (v: unknown, fmt?: 'dmy' | 'mdy'): Date | null => {
  const m = fmt ? /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(v ?? '').trim()) : null;
  if (!m) return null;
  const [day, month] = fmt === 'dmy' ? [Number(m[1]), Number(m[2])] : [Number(m[2]), Number(m[1])];
  return naiveDate(Number(m[3]), month, day);
};

/** str.format_map with missing fields filled by "" (the _Blank class). */
const fillTemplate = (tpl: string, values: Record<string, string>): string =>
  tpl.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? '');

/**
 * Reads the JSON data feed a regulator's own website is built from
 * (port of fetch_from_json). South Africa, Rwanda, Zambia and Angola send an
 * empty page and build the content in the browser; reading the feed directly
 * gives clean titles, links and dates with no browser needed.
 */
@Injectable()
export class JsonFetcher {
  private readonly log = new Logger('JsonFetcher');

  constructor(private readonly http: HttpClientService) {}

  async fetch(reg: RegulatorConfig, src: JsonSource): Promise<MonitorItem[]> {
    this.log.log(`  Trying JSON feed: ${src.url.slice(0, 95)}`);
    let data: unknown;
    try {
      const res = src.postBody
        ? // Search services that take the query in a POST body (Angola).
          await this.http.postJson(src.url, src.postBody, {
            reg,
            timeoutMs: 40_000,
            headers: {
              ...HEADERS,
              Accept: 'application/json',
              Origin: reg.baseUrl,
              Referer: reg.baseUrl + '/',
            },
          })
        : await this.http.get(src.url, {
            reg,
            timeoutMs: 40_000,
            headers: { ...HEADERS, Accept: 'application/json' },
          });
      if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
      data = JSON.parse(res.text);
    } catch (e) {
      this.log.log(`    JSON feed failed: ${errMsg(e)}`);
      return [];
    }

    if (src.jsonapi) {
      // Drupal JSON:API (Zambia): fields in data[].attributes, the document a
      // separate file record in included[], joined through the relationship.
      const doc = data as { data?: Rec[]; included?: Rec[] };
      const files = new Map<string, string>();
      for (const f of doc.included ?? []) {
        if (f && typeof f === 'object') {
          const uri = ((f.attributes as Rec | undefined)?.uri ?? {}) as Rec;
          files.set(String(f.id), String(uri.url ?? ''));
        }
      }
      data = (doc.data ?? []).map((rec) => {
        const attrs: Rec = { ...((rec.attributes as Rec) ?? {}) };
        const rels = (rec.relationships as Rec | undefined) ?? {};
        let rel = ((rels[src.fileRelationship ?? ''] as Rec | undefined) ?? {}).data as unknown;
        if (Array.isArray(rel)) rel = rel[0] ?? null;
        attrs._file_url =
          rel && typeof rel === 'object' ? files.get(String((rel as Rec).id)) ?? '' : '';
        return attrs;
      });
    }

    const records = src.listKey ? ((data as Rec)?.[src.listKey] ?? []) : data;
    if (!Array.isArray(records)) {
      this.log.log('    JSON feed returned no list');
      return [];
    }

    const excl = (src.excludeCategories ?? []).map((x) => x.toLowerCase());
    const items: MonitorItem[] = [];
    for (const rec of records as Rec[]) {
      let title: string;
      if (src.titleTemplate) {
        // Built from several fields, e.g. "{Title}: {Assunto}".
        const vals = Object.fromEntries(
          Object.entries(rec).map(([k, v]) => [k, cleanHtml(str(v)).trim()]),
        );
        title = stripChars(fillTemplate(src.titleTemplate, vals).trim(), ' :');
      } else {
        title = cleanHtml(str(rec[src.title ?? ''])).trim();
      }

      let link: string;
      if (src.linkTemplate) {
        // Each field made safe for a web address.
        const vals = Object.fromEntries(Object.entries(rec).map(([k, v]) => [k, pyQuote(str(v))]));
        link = fillTemplate(src.linkTemplate, vals);
        if (src.linkTemplate.includes('{') && link.endsWith('=')) link = '';
      } else {
        link = str(rec[src.link ?? '']).trim();
      }
      if (!title || !link) continue;
      link = urljoin(src.linkBase ?? reg.baseUrl, link);

      const catsRaw = str(rec[src.categories ?? '']);
      if (excl.length && excl.some((x) => catsRaw.toLowerCase().includes(x))) continue;

      const date = parseAnyDate(rec[src.date ?? '']) ?? slashDate(rec[src.date ?? ''], src.dateFormat);
      const cats = catsRaw
        .split(/[|>]/)
        .map((c) => c.trim())
        .filter(Boolean);
      items.push(makeItem(link, title, date, cats));
    }
    this.log.log(`    JSON feed yielded ${items.length} items`);
    return items;
  }
}
