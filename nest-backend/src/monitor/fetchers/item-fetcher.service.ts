import { Injectable, Logger } from '@nestjs/common';
import { RegulatorConfig } from '../../config/regulator.types';
import { MonitorItem } from '../item.types';
import { FeedFetcher } from './feed.fetcher';
import { JsonFetcher } from './json.fetcher';
import { ListingFetcher } from './listing.fetcher';
import { mergeUnique } from './make-item';

/**
 * Chooses the source(s) for a regulator (port of fetch_items):
 *   1. jsonSources    -> read every JSON feed and merge.
 *   2. combineFeeds   -> read every RSS feed and merge (UK: BoE + FCA).
 *      otherwise      -> try each RSS feed in order, first non-empty wins.
 *   3. listingPages   -> scrape every page and merge (each may override settings).
 *   4. listingPage    -> scrape the single page.
 * Merges are de-duplicated by item id.
 */
@Injectable()
export class ItemFetcherService {
  private readonly log = new Logger('ItemFetcher');

  constructor(
    private readonly feeds: FeedFetcher,
    private readonly listings: ListingFetcher,
    private readonly json: JsonFetcher,
  ) {}

  async fetchItems(reg: RegulatorConfig): Promise<MonitorItem[]> {
    if (reg.jsonSources?.length) {
      const combined: MonitorItem[] = [];
      const ids = new Set<string>();
      for (const src of reg.jsonSources) {
        mergeUnique(combined, ids, await this.json.fetch(reg, src));
      }
      this.log.log(
        `  Combined across ${reg.jsonSources.length} JSON feed(s): ${combined.length} unique items`,
      );
      return combined;
    }

    if (reg.combineFeeds) {
      const combined: MonitorItem[] = [];
      const ids = new Set<string>();
      for (const url of reg.feeds ?? []) {
        mergeUnique(combined, ids, await this.feeds.fetch(url, reg));
      }
      if (combined.length) {
        this.log.log(`  Combined across ${reg.feeds.length} feed(s): ${combined.length} unique items`);
        return combined;
      }
      this.log.log('  No feed yielded items, falling back to listing page(s)');
    } else {
      for (const url of reg.feeds ?? []) {
        const items = await this.feeds.fetch(url, reg);
        if (items.length) return items;
      }
    }

    if (reg.listingPages?.length) {
      const combined: MonitorItem[] = [];
      const ids = new Set<string>();
      for (const pageCfg of reg.listingPages) {
        // Each entry may override listing settings for that page only.
        mergeUnique(combined, ids, await this.listings.fetch({ ...reg, ...pageCfg }));
      }
      this.log.log(`  Combined across ${reg.listingPages.length} page(s): ${combined.length} unique items`);
      return combined;
    }

    this.log.log('  No feed worked, falling back to listing page');
    return this.listings.fetch(reg);
  }
}
