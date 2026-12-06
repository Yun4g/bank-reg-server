import { ALERT_COOLDOWN_MS, RETRY_BACKOFF_MS, SchedulerService, schedulerEnabled } from './scheduler.service';

type Run = { status: string; retrieved: number; error: string | null; outcome: string; startedAt: Date };

function make(runs: Run[], pipelineRun: jest.Mock = jest.fn().mockResolvedValue({ status: 'nothing-new' })) {
  const audit: unknown[] = [];
  const mails: Array<{ to: string[]; subject: string }> = [];
  const db = {
    run: { findMany: jest.fn().mockResolvedValue(runs) },
    auditLog: { create: jest.fn(async (x: unknown) => void audit.push(x)) },
  };
  const email = { sendMessage: jest.fn(async (m: { to: string[]; subject: string }) => void mails.push(m)) };
  const svc = new SchedulerService(db as never, { run: pipelineRun } as never, { send: jest.fn() } as never, {} as never, email as never);
  return { svc, audit, mails, pipelineRun };
}
const run = (status: string, retrieved = 10): Run => ({ status, retrieved, error: status === 'failed' ? 'HTTP 503' : null, outcome: status, startedAt: new Date() });

describe('SchedulerService (Phase 9)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.PLATFORM_ADMIN_EMAILS = 'ops@platform.test';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('is off unless SCHEDULER_ENABLED=true', () => {
    expect(schedulerEnabled({})).toBe(false);
    expect(schedulerEnabled({ SCHEDULER_ENABLED: 'true' })).toBe(true);
  });

  it('alerts platform admins after three failed runs in a row, once per cooldown', async () => {
    const { svc, mails, audit } = make([run('failed'), run('failed'), run('failed')]);
    const now = Date.now();
    expect(await svc.checkHealth('ghana', now)).toMatch('3 runs in a row failed');
    await svc.checkHealth('ghana', now + 1000);
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toEqual(['ops@platform.test']);
    expect(audit).toHaveLength(1);
    await svc.checkHealth('ghana', now + ALERT_COOLDOWN_MS + 1);
    expect(mails).toHaveLength(2);
  });

  it('alerts after five runs in a row that retrieved nothing', async () => {
    const { svc, mails } = make(Array.from({ length: 5 }, () => run('success', 0)));
    expect(await svc.checkHealth('nigeria')).toMatch('retrieved no items');
    expect(mails).toHaveLength(1);
  });

  it('stays quiet when the latest run is healthy', async () => {
    const { svc, mails } = make([run('success'), run('failed'), run('failed')]);
    expect(await svc.checkHealth('ghana')).toBeNull();
    expect(mails).toHaveLength(0);
  });

  it('retries a failed run with back-off, then gives up', async () => {
    const pipelineRun = jest.fn().mockRejectedValue(new Error('ECONNRESET'));
    const { svc } = make([], pipelineRun);
    const waits: number[] = [];
    await svc.tick('ghana', async (ms) => void waits.push(ms));
    expect(pipelineRun).toHaveBeenCalledTimes(RETRY_BACKOFF_MS.length + 1);
    expect(waits).toEqual(RETRY_BACKOFF_MS);
  });

  it('does not retry when the previous run still holds the lock', async () => {
    const pipelineRun = jest.fn().mockRejectedValue(new Error("A run for 'ghana' is already in progress"));
    const { svc } = make([], pipelineRun);
    const waits: number[] = [];
    await svc.tick('ghana', async (ms) => void waits.push(ms));
    expect(pipelineRun).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([]);
  });

  it('succeeds on a retry', async () => {
    const pipelineRun = jest.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue({ status: 'sent' });
    const { svc } = make([run('success')], pipelineRun);
    await svc.tick('ghana', async () => undefined);
    expect(pipelineRun).toHaveBeenCalledTimes(2);
  });
});
