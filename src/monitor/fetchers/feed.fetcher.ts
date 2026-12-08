import { Injectable, Logger } from '@nestjs/common';
import { RSS_HEADERS } from '../../config/app.config';
import { RegulatorConfig } from '../../config/regulator.types';
import { HttpClientService } from '../../common/http-client.service';
import { errMsg, extractTag, findAll, parseRssDate, unescapeHtml } from '../../common/text.utils';
import { MonitorItem } from '../item.types';
import { absoluteLink, makeItem } from './make-item';

/** RSS feeds (port of fetch_from_feed). */
@Injectable()
export class FeedFetcher {
  private readonly log = new Logger('FeedFetcher');

  constructor(private readonly http: HttpClientService) {}

  /** Try one RSS feed. Returns [] on any failure so the caller can fall back. */
  async fetch(url: string, reg: RegulatorConfig): Promise<MonitorItem[]> {
    let text: string;
    try {
      this.log.log(`  Trying feed: ${url}`);
      const res = await this.http.get(url, { headers: RSS_HEADERS, timeoutMs: 30_000, reg });
      if (res.status !== 200) {
        this.log.log(`    HTTP ${res.status}, skipping`);
        return [];
      }
      const lower = res.text.toLowerCase();
      if (!lower.includes('<rss') && !lower.includes('<feed')) {
        this.log.log('    Not an RSS feed, skipping');
        return [];
      }
      text = res.text;
    } catch (e) {
      // SSL and connection errors land here. Logged plainly, then we fall back.
      this.log.log(`${errMsg(e)}`);
      return [];
    }

    const items: MonitorItem[] = [];
    for (const [block] of findAll(String.raw`<item\b[^>]*>(.*?)</item>`, text)) {
      const title = unescapeHtml(extractTag(block, 'title'));
      const link = absoluteLink(unescapeHtml(extractTag(block, 'link')).trim(), reg.baseUrl);
      if (!title || !link) continue;
      const date = parseRssDate(extractTag(block, 'pubDate'));
      const cats = findAll(
        String.raw`<category[^>]*>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</category>`,
        block,
      )
        .map(([c]) => c.trim())
        .filter(Boolean);
      items.push(makeItem(link, title, date, cats));
    }
    this.log.log(`    Feed yielded ${items.length} items`);
    return items;
  }
}
