
export type DryRunStage =
  | 'already_seen'
  | 'aged_out'
  | 'year_filtered'
  | 'require'
  | 'hard_exclude'
  | 'instrument'
  | 'noise'
  | 'ai'
  | 'ai_not_run';

export interface DryRunItem {
  title: string;
  link: string;
  date: string | null;
  decision: 'send' | 'skip' | 'undecided';
  stage: DryRunStage;
  detail: string;
}


export interface DryRunReport {
  regulator: string;
  checkedAt: string;
  durationMs: number;
  ok: boolean;
  error: string | null;
  retrieved: number;
  firstRun: boolean;
  silentFirstRun: boolean;
  counts: {
    alreadySeen: number;
    agedOut: number;
    yearFiltered: number;
    send: number;
    skip: number;
    undecided: number;
    aiCalls: number;
  };
  wouldGoToReview: boolean;
  items: DryRunItem[];
}
