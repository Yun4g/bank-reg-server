/**
 * Name matching shared by the importer, directory search and regulator
 * requests. Deterministic and dependency-free.
 */

const STOP_WORDS = new Set(['the', 'of', 'and', 'for', 'de', 'du', 'des', 'la', 'le', 'del', 'di', 'da', 'do', 'y', 'et', 'und', 'l', 'd']);

/** Lower case, accents removed, punctuation to spaces, single spaces. */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Comparable form of a regulator name: folded, bracketed text and stop words removed. */
export function normaliseName(name: string): string {
  return fold(name.replace(/\(.*?\)/g, ' '))
    .split(' ')
    .filter((w) => w && !STOP_WORDS.has(w))
    .join(' ');
}

/** Initials of the significant words: 'Financial Services Agency' -> 'fsa'. Search only, never shown. */
export function initials(name: string): string {
  return fold(name.replace(/\(.*?\)/g, ' '))
    .split(' ')
    .filter((w) => w && !STOP_WORDS.has(w))
    .map((w) => w[0])
    .join('');
}

function tokenSet(name: string): Set<string> {
  return new Set(normaliseName(name).split(' ').filter(Boolean));
}

/**
 * True when two names very likely denote the same body: same normalised form,
 * high word overlap, or one name's words (two or more) all inside the other.
 */
export function similarNames(a: string, b: string): boolean {
  const na = normaliseName(a);
  const nb = normaliseName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const A = tokenSet(a);
  const B = tokenSet(b);
  const shared = [...A].filter((t) => B.has(t)).length;
  const jaccard = shared / new Set([...A, ...B]).size;
  const [small, big] = A.size <= B.size ? [A, B] : [B, A];
  const contained = small.size >= 2 && [...small].every((t) => big.has(t));
  return jaccard >= 0.6 || contained;
}

/** Search tokens: folded words, simple plural removed ('regulators' -> 'regulator'). */
export function queryTokens(q: string): string[] {
  return fold(q)
    .split(' ')
    .filter((w) => w && !STOP_WORDS.has(w))
    .map((w) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}
