import { CATEGORY_LABEL, DirectoryEntry } from './directory.types';
import { fold, initials, queryTokens } from './names';



export interface Searchable {
  entry: DirectoryEntry;
  aliases: string[];
  countryIso3: string[];
}

export function subscribable(status: string, monitoringStatus: string): boolean {
  return status === 'active' && monitoringStatus === 'ready';
}

function haystack(s: Searchable): string {
  const e = s.entry;
  const names = [e.name, e.nameEnglish, e.shortName, ...s.aliases].filter((x): x is string => !!x);
  const parts = [
    ...names,
    ...names.map(initials),
    ...e.jurisdictions.flatMap((j) => [j.name, j.iso2]),
    ...s.countryIso3,
    e.subJurisdiction ?? '',
    ...e.functions.map((f) => CATEGORY_LABEL[f]),
  ];
  return ` ${parts.map(fold).join(' | ')} `;
}

function score(s: Searchable, q: string): number {
  const fq = fold(q);
  const e = s.entry;
  const names = [e.name, e.nameEnglish, ...s.aliases].filter((x): x is string => !!x);
  if (e.shortName && fold(e.shortName) === fq) return 100;
  if (names.some((n) => initials(n) === fq.replace(/ /g, ''))) return 90;
  if (names.some((n) => fold(n) === fq)) return 80;
  if (names.some((n) => fold(n).startsWith(fq))) return 60;
  if (names.some((n) => fold(n).includes(fq))) return 40;
  if (e.jurisdictions.some((j) => fold(j.name) === fq || j.iso2.toLowerCase() === fq)) return 30;
  return 10;
}

export function searchEntries(items: Searchable[], q: string | undefined): Searchable[] {
  const tokens = q ? queryTokens(q) : [];
  const matched = tokens.length
    ? items.filter((s) => {
        const h = haystack(s);
        return tokens.every((t) => (t.length <= 3 ? h.includes(` ${t}`) : h.includes(t)));
      })
    : items;
  return matched
    .map((s) => ({ s, rank: q ? score(s, q) : 0 }))
    .sort((a, b) => b.rank - a.rank || a.s.entry.name.localeCompare(b.s.entry.name))
    .map((x) => x.s);
}
