import { Keyword } from '../config/regulator.types';

export const KEYWORD_KINDS = ['require', 'hard_exclude', 'instrument', 'noise'] as const;
export type KeywordKindName = (typeof KEYWORD_KINDS)[number];

export interface KeywordRuleLike {
  scope: 'global' | 'regulator' | 'tenant';
  regulatorKey: string | null;
  tenantId: string | null;
  kind: KeywordKindName;
  effect: 'add' | 'suppress';
  keyword: string;
  match: 'contains' | 'word';
  active: boolean;
}

export type EffectiveKeywords = Record<KeywordKindName, Keyword[]>;

export interface ResolveFor {
  regulatorKey: string;
  /** Include this bank's own rules (Phase 5: per-subscription classification). */
  tenantId?: string | null;
  /** regulator_monitors.use_global_keywords */
  useGlobalKeywords: boolean;
}

/**
 * Effective keyword lists for one regulator (and optionally one bank).
 *
 * Layers are applied in order, each adding then suppressing:
 *   1. global     (only when useGlobalKeywords)
 *   2. regulator  rules for this regulator
 *   3. tenant     the bank's rules: those for every regulator, then those for this one
 *
 * A suppress removes the keyword whatever layer added it, so a regulator can
 * switch off a global keyword and a bank can switch off a platform keyword.
 * Keywords are compared exactly (a trailing space is significant: 'act ').
 * Inactive rules are ignored.
 */
export function resolveKeywords(rules: KeywordRuleLike[], target: ResolveFor): EffectiveKeywords {
  const active = rules.filter((r) => r.active);
  const layers: KeywordRuleLike[][] = [
    target.useGlobalKeywords ? active.filter((r) => r.scope === 'global') : [],
    active.filter((r) => r.scope === 'regulator' && r.regulatorKey === target.regulatorKey),
    target.tenantId
      ? active.filter((r) => r.scope === 'tenant' && r.tenantId === target.tenantId && r.regulatorKey === null)
      : [],
    target.tenantId
      ? active.filter((r) => r.scope === 'tenant' && r.tenantId === target.tenantId && r.regulatorKey === target.regulatorKey)
      : [],
  ];

  const out = {} as EffectiveKeywords;
  for (const kind of KEYWORD_KINDS) {
    const lists = new Map<string, Keyword>();
    for (const layer of layers) {
      const ofKind = layer.filter((r) => r.kind === kind);
      for (const r of ofKind) if (r.effect === 'add') lists.set(r.keyword, toKeyword(r));
      for (const r of ofKind) if (r.effect === 'suppress') lists.delete(r.keyword);
    }
    out[kind] = [...lists.values()];
  }
  return out;
}

function toKeyword(r: KeywordRuleLike): Keyword {
  return r.match === 'contains' ? r.keyword : { keyword: r.keyword, match: r.match };
}
