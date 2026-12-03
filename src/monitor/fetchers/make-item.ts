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

/** Append items whose id has not been seen yet in this run (de-dup by link). */
export function mergeUnique(target: MonitorItem[], seenIds: Set<string>, items: MonitorItem[]) {
  for (const item of items) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    target.push(item);
  }
}
