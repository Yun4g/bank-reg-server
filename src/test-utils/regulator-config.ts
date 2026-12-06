import { Keyword, RegulatorConfig } from '../config/regulator.types';
import { KEYWORD_FIELDS } from '../monitoring/monitor-mapping';

/** Compare configs by meaning: unset == false/empty, keyword order irrelevant, defaults filled in. */
export function normalise(cfg: RegulatorConfig): Record<string, unknown> {
  const out: Record<string, unknown> = { daysLookback: 90, bulkThreshold: 5 };
  for (const [k, v] of Object.entries(cfg)) {
    if (v === undefined || v === false) continue;
    if ((Object.values(KEYWORD_FIELDS) as string[]).includes(k)) {
      const list = (v as Keyword[]).map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).sort();
      if (list.length) out[k] = list;
      continue;
    }
    out[k] = v;
  }
  return out;
}

