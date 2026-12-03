import type Anthropic from '@anthropic-ai/sdk';


export interface MonitorItem {
  id: string;
  title: string;
  link: string;
  date: Date | null;
  dateStr: string;
  categories: string[];

  ai?: Analysis;
}

export interface ExtractedContent {
  text: string;
  source: 'none' | 'pdf' | 'scan' | 'page';
  images: Anthropic.ImageBlockParam[];
}

export interface Analysis {
  summary: string;
  learning_points: string[];
  call_to_action: string[];
  title_english?: string;
  no_content?: boolean;
}


export interface EmailRouting {
  to: string;
  cc: string;
}


export interface RunResult {
  runId: string;
  regulator: string;
  status:
    | 'unknown-regulator'
    | 'no-items'
    | 'silent-first-run'
    | 'nothing-new'
    | 'nothing-relevant'
    | 'sent'
    | 'review-sent';
  retrieved: number;
  alreadySeen: number;
  newItems: number;
  agedOut: number;
  yearFiltered: number;
  classified: number;
  relevant: number;
  sentTitles: string[];
  routing: EmailRouting | null;
  testMode: boolean;
}
