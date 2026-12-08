import { collapseWs, formatDateStr, stripTrailingSlash } from '../../common/text.utils';
import { MonitorItem } from '../item.types';

/** Build an item the same way every Python fetcher built its dict. */
export function makeItem(
  link: string,
  title: string,
  date: Date | null,
  categories: string[] = [],
): MonitorItem {
  return {
    id: stripTrailingSlash(link),
    title: collapseWs(title),
    link,
    date,
    dateStr: formatDateStr(date),
    categories,
  };
}

/**
 * A feed link as a public absolute URL. Relative links (NAICOM's WordPress feed) resolve
 * against the regulator's site, and links a misconfigured CMS points at localhost (SEC
 * Nigeria's feeds) are moved onto it. Any other absolute link is returned unchanged,
 * byte for byte, because the link is the item id: re-normalising it would make every
 * previously seen item look new.
 */
export function absoluteLink(link: string, baseUrl: string): string {
  if (!link) return link;
  try {
    const isAbsolute = /^https?:\/\//i.test(link);
    const u = new URL(link, baseUrl);
    const local = /^(localhost|127\.0\.0\.1)$/i.test(u.hostname);
    if (isAbsolute && !local) return link;
    return local ? new URL(u.pathname + u.search + u.hash, baseUrl).toString() : u.toString();
  } catch {
    return link;
  }
}

/** Append items whose id has not been seen yet in this run (de-dup by link). */
export function mergeUnique(target: MonitorItem[], seenIds: Set<string>, items: MonitorItem[]) {
  for (const item of items) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    target.push(item);
  }
}
