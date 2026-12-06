import { KeywordVerdict } from '../monitor/classifier.service';

export type PlatformStatus =
  | 'baseline'
  | 'aged_out'
  | 'year_filtered'
  | 'not_required'
  | 'hard_excluded'
  | 'noise'
  | 'irrelevant'
  | 'relevant';

export type Decision =
  | { include: true; reason: string | null }
  | { include: false; decision: 'tenant_excluded' | 'not_relevant'; reason: string };

/**
 * What one subscription does with one publication (Phase 5, decision D2).
 *
 * `tenantVerdict` is the keyword verdict with the bank's own rules layered on top of the
 * platform's, or null when the bank has no rules (then the platform status decides alone).
 *
 *   relevant          -> sent, unless the bank's rules drop it          (tenant_excluded)
 *   noise, irrelevant -> rescued when a bank instrument keyword matches (sent)
 *   anything else     -> never sent: hard_excluded, not_required, aged_out and
 *                        year_filtered are platform safety rules a bank cannot undo
 */
export function decide(status: PlatformStatus, tenantVerdict: KeywordVerdict | null): Decision {
  if (status === 'relevant') {
    if (tenantVerdict?.decision === 'drop') {
      return { include: false, decision: 'tenant_excluded', reason: `tenant ${tenantVerdict.rule}` };
    }
    return { include: true, reason: null };
  }
  if ((status === 'noise' || status === 'irrelevant') && tenantVerdict?.decision === 'keep') {
    return { include: true, reason: `rescued by tenant ${tenantVerdict.rule}` };
  }
  return { include: false, decision: 'not_relevant', reason: `platform ${status}` };
}

/** The keyword verdict's rule -> the publication status it produces. */
export function statusFromVerdict(v: KeywordVerdict): Exclude<PlatformStatus, 'baseline' | 'aged_out' | 'year_filtered' | 'irrelevant'> | null {
  switch (v.rule) {
    case 'require':
      return 'not_required';
    case 'hard_exclude':
      return 'hard_excluded';
    case 'instrument':
      return 'relevant';
    case 'noise':
      return 'noise';
    default:
      return null;
  }
}

export interface RecipientLike {
  email: string;
  type: 'to' | 'cc' | 'review';
  invalidAt: Date | null;
}

/**
 * Final to/cc for one delivery (decision D4). Invalid (bounced) addresses are skipped.
 * Review mode goes to the subscription's 'review' recipients; with none, to its
 * normal to/cc list (the email then carries the review banner).
 */
export function routeRecipients(recipients: RecipientLike[], reviewMode: boolean): { to: string[]; cc: string[] } {
  const valid = recipients.filter((r) => !r.invalidAt);
  const of = (t: RecipientLike['type']) => [...new Set(valid.filter((r) => r.type === t).map((r) => r.email.toLowerCase()))];
  const review = of('review');
  if (reviewMode && review.length) return { to: review, cc: [] };
  const to = of('to');
  return { to, cc: of('cc').filter((e) => !to.includes(e)) };
}

/** Bulk safeguard (decision D3): per regulator per run, or a subscription's own batch over the threshold. */
export function isReviewMode(runBulk: boolean, includedCount: number, bulkThreshold: number): boolean {
  return runBulk || includedCount > bulkThreshold;
}
