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
