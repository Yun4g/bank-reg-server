import { ConflictException } from '@nestjs/common';
import { RunHistoryStore, RunRecord } from '../history/run-record';
import { AiService } from './ai.service';
import { ClassifierService } from './classifier.service';
import { ContentService } from './content.service';
import { ItemFetcherService } from './fetchers/item-fetcher.service';
import { MonitorItem } from './item.types';
import { MailerService } from './mailer.service';
import { MonitorService } from './monitor.service';
import { StateService } from './state.service';
import { FileRegulatorConfigSource } from '../monitoring/regulator-config.source';
import { REGULATORS } from '../config/regulators.config';
import { describe, expect, it, jest } from '@jest/globals';
/** Only the history recording around the pipeline is tested here. */
function build(opts: { items?: MonitorItem[]; fetchError?: Error; history?: Partial<RunHistoryStore> }) {
  const appended: RunRecord[] = [];
  const history: RunHistoryStore = {
    kind: 'file',
    append: async (r) => {
      appended.push(r);
    },
    list: async () => [],
    get: async () => null,
    ...opts.history,
  };
  const state = { load: () => new Set<string>(['x']), save: jest.fn() } as unknown as StateService;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  const fetcher = {
    fetchItems: async () => {
      await gate;
      if (opts.fetchError) throw opts.fetchError;
      return opts.items ?? [];
    },
  } as unknown as ItemFetcherService;
  const service = new MonitorService(
    state,
    fetcher,
    {} as ClassifierService,
    {} as ContentService,
    {} as AiService,
    {} as MailerService,
    history,
    new FileRegulatorConfigSource(),
  );
  return { service, appended, release };
}

describe('MonitorService run history', () => {
  it('records a CLI run as "scheduler" with the mapped status', async () => {
    const { service, appended, release } = build({ items: [] });
    release();
    const result = await service.run('ghana', { triggeredBy: 'scheduler' });

    expect(result.status).toBe('no-items');
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({
      id: result.runId,
      regulator: 'ghana',
      status: 'failed',
      outcome: 'no-items',
      triggeredBy: 'scheduler',
      routing: null,
      error: null,
    });
    expect(Date.parse(appended[0].finishedAt)).toBeGreaterThanOrEqual(Date.parse(appended[0].startedAt));
  });

  it('uses a supplied run id and defaults the trigger to "api"', async () => {
    const { service, appended, release } = build({ items: [] });
    release();
    await service.run('kenya', { runId: '11111111-1111-4111-8111-111111111111' });
    expect(appended[0]).toMatchObject({ id: '11111111-1111-4111-8111-111111111111', triggeredBy: 'api' });
  });

  it('records a thrown run as failed and still re-throws', async () => {
    const { service, appended, release } = build({ fetchError: new Error('boom') });
    release();
    await expect(service.run('ghana', { triggeredBy: 'ada@example.com' })).rejects.toThrow('boom');
    expect(appended[0]).toMatchObject({ status: 'failed', outcome: 'error', error: 'boom' });
  });

  it('never fails the run when the history cannot be written', async () => {
    const { service, release } = build({
      items: [],
      history: {
        append: async () => {
          throw new Error('disk full');
        },
      },
    });
    release();
    await expect(service.run('ghana')).resolves.toMatchObject({ status: 'no-items' });
  });

  it('does not record an unknown regulator', async () => {
    const { service, appended, release } = build({});
    release();
    await expect(service.run('atlantis')).resolves.toMatchObject({ status: 'unknown-regulator' });
    expect(appended).toHaveLength(0);
  });

  it('refuses an overlapping run and reports it as in progress', async () => {
    const { service, release } = build({ items: [] });
    const first = service.run('ghana');
    expect(service.isRunning('ghana')).toBe(true);
    await expect(service.run('ghana')).rejects.toBeInstanceOf(ConflictException);
    release();
    await first;
    expect(service.isRunning('ghana')).toBe(false);
  });
});

describe('MonitorService dry run', () => {
  const day = 24 * 3600 * 1000;
  const item = (id: string, title: string, ageDays: number | null = 1): MonitorItem => ({
    id,
    title,
    link: `https://reg.example/${id}`,
    date: ageDays === null ? null : new Date(Date.now() - ageDays * day),
    dateStr: ageDays === null ? '' : '2026-12-01',
    categories: [],
  });
  const reg = {
    ...REGULATORS.ghana,
    stateFile: 'seen_test.json',
    yearLookback: 1,
    instrumentKeywords: ['directive'],
    noiseKeywords: ['exchange rate'],
    hardExcludeKeywords: ['tender'],
  };

  function build(items: MonitorItem[], seen: string[] = ['old']) {
    const save = jest.fn();
    const send = jest.fn();
    const append = jest.fn<RunHistoryStore['append']>(async () => undefined);
    const isRelevant = jest.fn(async () => true);
    const service = new MonitorService(
      { load: () => new Set(seen), save } as unknown as StateService,
      { fetchItems: async () => items } as unknown as ItemFetcherService,
      new ClassifierService({ isRelevant } as unknown as AiService),
      {} as ContentService,
      { isRelevant } as unknown as AiService,
      { send } as unknown as MailerService,
      { kind: 'file', append, list: async () => [], get: async () => null },
      new FileRegulatorConfigSource(),
    );
    return { service, save, send, append, isRelevant };
  }

  const items = [
    item('old', 'Directive seen before'),
    item('aged', 'Directive from long ago', 400),
    item('year', 'Circular No. 3 of 2019', null),
    item('dir', 'Directive on capital buffers'),
    item('fx', 'Daily exchange rate'),
    item('tender', 'Tender for office directive printing'),
    item('vague', 'Statement on market conduct'),
  ];

  it('classifies like a live run but sends, saves and records nothing', async () => {
    const { service, save, send, append, isRelevant } = build(items);
    const r = await service.dryRun('ghana', reg, { useAi: false, aiLimit: 10 });

    expect(r).toMatchObject({ ok: true, retrieved: 7, firstRun: false, wouldGoToReview: false });
    expect(r.items.map((i) => [i.title.split(' ')[0], i.decision, i.stage])).toEqual([
      ['Directive', 'skip', 'already_seen'],
      ['Directive', 'skip', 'aged_out'],
      ['Circular', 'skip', 'year_filtered'],
      ['Directive', 'send', 'instrument'],
      ['Daily', 'skip', 'noise'],
      ['Tender', 'skip', 'hard_exclude'],
      ['Statement', 'undecided', 'ai_not_run'],
    ]);
    expect(r.counts).toMatchObject({ alreadySeen: 1, agedOut: 1, yearFiltered: 1, send: 1, skip: 5, undecided: 1, aiCalls: 0 });
    expect(save).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    expect(isRelevant).not.toHaveBeenCalled();
  });

  it('asks the AI only when told to, up to the limit', async () => {
    const vague = [item('a', 'Statement one'), item('b', 'Statement two'), item('c', 'Statement three')];
    const { service, isRelevant } = build(vague);
    const r = await service.dryRun('ghana', reg, { useAi: true, aiLimit: 2 });
    expect(isRelevant).toHaveBeenCalledTimes(2);
    expect(r.counts).toMatchObject({ aiCalls: 2, send: 2, undecided: 1 });
  });

  it('reports a configuration that finds nothing, and a silent first run', async () => {
    expect(await build([]).service.dryRun('ghana', reg, { useAi: false, aiLimit: 1 })).toMatchObject({ ok: false, retrieved: 0 });
    const first = await build(items, []).service.dryRun('ghana', { ...reg, silentFirstRun: true }, { useAi: false, aiLimit: 1 });
    expect(first).toMatchObject({ firstRun: true, silentFirstRun: true });
  });

  it('flags a batch that would go to review', async () => {
    const many = Array.from({ length: 7 }, (_, n) => item(`d${n}`, `Directive ${n}`));
    expect((await build(many).service.dryRun('ghana', reg, { useAi: false, aiLimit: 1 })).wouldGoToReview).toBe(true);
  });
});
