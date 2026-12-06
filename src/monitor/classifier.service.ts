import { Injectable, Logger } from '@nestjs/common';
import { Keyword, RegulatorConfig } from '../config/regulator.types';
import { MonitorItem } from './item.types';
import { AiService, BriefingContext } from './ai.service';

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True if the keyword occurs in the (already lower-cased) title. */
export function keywordMatches(lowerTitle: string, k: Keyword): boolean {
  if (typeof k === 'string') return lowerTitle.includes(k);
  const word = k.keyword.toLowerCase();
  if (k.match === 'contains') return lowerTitle.includes(word);
  // Whole word: not preceded or followed by a letter or digit (Unicode-aware).
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(word)}(?![\\p{L}\\p{N}])`, 'u').test(lowerTitle);
}

const containsAny = (title: string, keywords: Keyword[] | undefined) => {
  const t = title.toLowerCase();
  return (keywords ?? []).some((k) => keywordMatches(t, k));
};

/** The deterministic part of a decision; 'ambiguous' goes to the AI. */
export interface KeywordVerdict {
  decision: 'keep' | 'drop' | 'ambiguous';
  /** Which rule decided: 'require', 'hard_exclude', 'instrument', 'noise', or 'none'. */
  rule: 'require' | 'hard_exclude' | 'instrument' | 'noise' | 'none';
}

/**
 * Decides whether an item goes to the team (port of classify_item).
 *
 * Deterministic rules first, AI only for genuinely ambiguous titles. Order matters:
 *   1. Required keywords (UK only): no supervisory keyword -> drop.
 *   2. Hard exclusions: procurement, scholarships, etc. -> drop.
 *   3. Explicit instrument ("circular", "directive", ...) -> KEEP, no AI call.
 *   4. Noise (gold coin prices, auction results, ...) -> drop.
 *   5. Anything left -> ask Claude (fails safe to keep).
 *
 * The instrument check sits ahead of the noise check so a labelled directive
 * can never be silently discarded by a broad noise keyword. Steps 1 and 2 are
 * the two deliberate exceptions; both are kept narrow and every drop is logged.
 */
@Injectable()
export class ClassifierService {
  private readonly log = new Logger('Classifier');

  constructor(private readonly ai: AiService) {}

  passesRequiredKeywords(title: string, reg: RegulatorConfig): boolean {
    if (!reg.requireKeywords?.length) return true;
    return containsAny(title, reg.requireKeywords);
  }

  isHardExcluded(title: string, reg: RegulatorConfig): boolean {
    return containsAny(title, reg.hardExcludeKeywords);
  }

  isNoise(title: string, reg: RegulatorConfig): boolean {
    return containsAny(title, reg.noiseKeywords);
  }

  isObviousInstrument(title: string, reg: RegulatorConfig): boolean {
    return containsAny(title, reg.instrumentKeywords);
  }

  /** Steps 1 to 4 only: no AI call, no logging. Used by classify() and the dry run. */
  explain(title: string, reg: RegulatorConfig): KeywordVerdict {
    if (!this.passesRequiredKeywords(title, reg)) return { decision: 'drop', rule: 'require' };
    if (this.isHardExcluded(title, reg)) return { decision: 'drop', rule: 'hard_exclude' };
    if (this.isObviousInstrument(title, reg)) return { decision: 'keep', rule: 'instrument' };
    if (this.isNoise(title, reg)) return { decision: 'drop', rule: 'noise' };
    return { decision: 'ambiguous', rule: 'none' };
  }

  async classify(item: MonitorItem, reg: RegulatorConfig, ctx?: BriefingContext): Promise<boolean> {
    const t = item.title;
    const v = this.explain(t, reg);
    switch (v.rule) {
      case 'require':
        this.log.log(`  SKIP (no supervisory keyword): ${t.slice(0, 70)}`);
        return false;
      case 'hard_exclude':
        this.log.log(`  HARD EXCLUDE (not a banking instrument): ${t.slice(0, 70)}`);
        return false;
      case 'instrument':
        this.log.log(`  RELEVANT (explicit instrument, deterministic): ${t.slice(0, 60)}`);
        return true;
      case 'noise':
        this.log.log(`  SKIP (routine publication): ${t.slice(0, 65)}`);
        return false;
      default:
        return this.ai.isRelevant(item, reg, ctx);
    }
  }
}
