import { z } from 'zod';
import type { RunStatus } from '../db/schema';
import type { RunResult } from '../monitor/item.types';


export const MAX_RUNS = 500;

export const runCountsSchema = z.object({
  retrieved: z.number().int(),
  alreadySeen: z.number().int(),
  newItems: z.number().int(),
  agedOut: z.number().int(),
  yearFiltered: z.number().int(),
  classified: z.number().int(),
  relevant: z.number().int(),
});

export const runRecordSchema = z.object({
  id: z.string().uuid(),
  regulator: z.string(),
  startedAt: z.string(),
  finishedAt: z.string(),
  status: z.enum(['success', 'failed', 'review']),

  outcome: z.string(),
  counts: runCountsSchema,
  titlesSent: z.array(z.string()),
  routing: z.object({ to: z.string(), cc: z.string() }).nullable(),
  testMode: z.boolean(),
  triggeredBy: z.string(),
  error: z.string().nullable(),
  /** Database pipeline: number of deliveries (emails) the run produced. */
  deliveriesCount: z.number().int().optional(),
  /** How the run started: the in-app scheduler, a person ("Run now"), or the CLI. */
  trigger: z.enum(['schedule', 'manual', 'cli']).optional(),
  /** The bank whose admin pressed "Run now". */
  triggeredByTenantId: z.string().uuid().nullable().optional(),
  /** Which pipeline ran it. */
  pipeline: z.enum(['legacy', 'shadow', 'database']).optional(),
});

export type RunRecord = z.infer<typeof runRecordSchema>;
export type RunCounts = z.infer<typeof runCountsSchema>;

export function statusFor(outcome: RunResult['status'] | 'error'): RunStatus {
  switch (outcome) {
    case 'review-sent':
      return 'review';
    case 'no-items':
    case 'error':
    case 'unknown-regulator':
      return 'failed';
    default:
      return 'success';
  }
}

export function countsFrom(result: Partial<RunResult>): RunCounts {
  return {
    retrieved: result.retrieved ?? 0,
    alreadySeen: result.alreadySeen ?? 0,
    newItems: result.newItems ?? 0,
    agedOut: result.agedOut ?? 0,
    yearFiltered: result.yearFiltered ?? 0,
    classified: result.classified ?? 0,
    relevant: result.relevant ?? 0,
  };
}

export interface RunListQuery {
  regulators?: string[];
  limit: number;
}

export interface RunHistoryStore {
  readonly kind: 'postgres' | 'file';
  append(record: RunRecord): Promise<void>;
  list(query: RunListQuery): Promise<RunRecord[]>;
  get(id: string): Promise<RunRecord | null>;
}

export const RUN_HISTORY = Symbol('RUN_HISTORY');
