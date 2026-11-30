import { Injectable, Logger } from '@nestjs/common';
import { RegulatorConfig } from '../config/regulator.types';
import { MonitorItem } from './item.types';
import { AiService } from './ai.service';

const containsAny = (title: string, keywords: string[] | undefined) => {
  const t = title.toLowerCase();
  return (keywords ?? []).some((k) => t.includes(k));
};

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

  /** For high-volume regulators, a title must contain a supervisory keyword at all. */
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

  async classify(item: MonitorItem, reg: RegulatorConfig): Promise<boolean> {
    const t = item.title;
    if (!this.passesRequiredKeywords(t, reg)) {
      this.log.log(`  SKIP (no supervisory keyword): ${t.slice(0, 70)}`);
      return false;
    }
    if (this.isHardExcluded(t, reg)) {
      this.log.log(`  HARD EXCLUDE (not a banking instrument): ${t.slice(0, 70)}`);
      return false;
    }
    if (this.isObviousInstrument(t, reg)) {
      this.log.log(`  RELEVANT (explicit instrument, deterministic): ${t.slice(0, 60)}`);
      return true;
    }
    if (this.isNoise(t, reg)) {
      this.log.log(`  SKIP (routine publication): ${t.slice(0, 65)}`);
      return false;
    }
    return this.ai.isRelevant(item, reg);
  }
}
