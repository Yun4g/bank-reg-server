import { ConflictException, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';
import { AppModule } from './app.module';
import { resetAppConfig } from './config/app.config';
import { RUN_HISTORY, RunHistoryStore } from './history/run-record';
import { RunResult } from './monitor/item.types';
import { MonitorService } from './monitor/monitor.service';
import { makeRun } from './test-utils/db';

const TOKEN = 'endpoint-test-token-0123456789abcdef';

/** A stand-in for the pipeline: records calls, never touches the network. */
class FakeMonitor {
  running = new Set<string>();
  calls: Array<{ key: string; triggeredBy?: string; runId?: string }> = [];
  release: () => void = () => undefined;

  isRunning(key: string) {
    return this.running.has(key);
  }

  async run(key: string, opts: { triggeredBy?: string; runId?: string } = {}): Promise<RunResult> {
    if (this.running.has(key)) throw new ConflictException(`A run for '${key}' is already in progress`);
    this.calls.push({ key, ...opts });
    this.running.add(key);
    await new Promise<void>((r) => (this.release = r));
    this.running.delete(key);
    return {
      runId: opts.runId ?? 'sync-run',
      regulator: key,
      status: 'nothing-new',
      retrieved: 3, alreadySeen: 3, newItems: 0, agedOut: 0, yearFiltered: 0, classified: 0, relevant: 0,
      sentTitles: [], routing: null, testMode: false,
    };
  }
}

describe('HTTP API', () => {
  let app: INestApplication;
  let dir: string;
  let monitor: FakeMonitor;
  let history: RunHistoryStore;
  const env = { ...process.env };

  const api = () => request(app.getHttpServer());
  const get = (url: string) => api().get(url).set('x-api-token', TOKEN);

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-'));
    process.env.STATE_DIR = dir;
    process.env.MONITOR_API_TOKEN = TOKEN;
    delete process.env.DATABASE_URL;
    resetAppConfig();
    fs.writeFileSync(path.join(dir, 'seen_ghana.json'), JSON.stringify(['a', 'b', 'c']));

    monitor = new FakeMonitor();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MonitorService)
      .useValue(monitor)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    history = app.get<RunHistoryStore>(RUN_HISTORY);
  });

  afterAll(async () => {
    await app.close();
    process.env = env;
    resetAppConfig();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('token rule', () => {
    it('leaves /health open', () => api().get('/health').expect(200));
    it.each(['/regulators', '/regulators/ghana', '/regulators/ghana/status', '/runs', '/runs/00000000-0000-4000-8000-000000000001'])(
      'protects GET %s',
      (url) => api().get(url).expect(401),
    );
    it('protects POST /monitor/:regulator/run', () => api().post('/monitor/ghana/run').expect(401));
  });

  describe('GET /regulators', () => {
    it('lists all 16 with a config summary and masked mailboxes', async () => {
      const res = await get('/regulators').expect(200);
      const body = res.body as Array<{ key: string; mailboxMasked: string[]; sourceType: string }>;
      expect(body).toHaveLength(16);
      const ghana = body.find((r) => r.key === 'ghana');
      expect(ghana).toMatchObject({ sourceType: 'rss', mailboxMasked: ['g***@accessbankplc.com'] });
      expect(JSON.stringify(body)).not.toContain('ghanainternalaudit@');
    });

    it('404s an unknown regulator', () => get('/regulators/atlantis').expect(404));
  });

  describe('GET /regulators/:key/status', () => {
    it('reports the last run, the seen count and whether a run is in progress', async () => {
      const run = makeRun({ regulator: 'ghana' });
      await history.append(run);
      const res = await get('/regulators/GHANA/status').expect(200);
      expect(res.body).toEqual({
        regulator: 'ghana',
        inProgress: false,
        lastRun: run,
        seenCount: 3,
        testMode: false,
      });
    });

    it('reports never-run regulators', async () => {
      const res = await get('/regulators/zambia/status').expect(200);
      expect(res.body).toMatchObject({ lastRun: null, seenCount: 0, inProgress: false });
    });

    it('404s an unknown regulator', () => get('/regulators/atlantis/status').expect(404));
  });

  describe('GET /runs', () => {
    beforeAll(async () => {
      for (let i = 0; i < 4; i++) await history.append(makeRun({ regulator: 'kenya' }));
    });

    it('returns history newest first', async () => {
      const res = await get('/runs').expect(200);
      const runs = res.body as Array<{ startedAt: string }>;
      expect(runs.length).toBeGreaterThanOrEqual(5);
      const times = runs.map((r) => r.startedAt);
      expect([...times].sort().reverse()).toEqual(times);
    });

    it('filters by regulator and limit', async () => {
      const res = await get('/runs?regulator=kenya&limit=2').expect(200);
      expect(res.body).toHaveLength(2);
      expect((res.body as Array<{ regulator: string }>).every((r) => r.regulator === 'kenya')).toBe(true);
    });

    it('scopes to a list of regulators', async () => {
      const res = await get('/runs?regulators=ghana,zambia').expect(200);
      expect((res.body as Array<{ regulator: string }>).every((r) => r.regulator === 'ghana')).toBe(true);
    });

    it.each(['limit=0', 'limit=201', 'limit=abc', 'limit=2.5'])('400s on %s', (q) => get(`/runs?${q}`).expect(400));
    it('404s an unknown regulator', () => get('/runs?regulator=atlantis').expect(404));
    it('404s an unknown regulator in a list', () => get('/runs?regulators=ghana,atlantis').expect(404));
  });

  describe('GET /runs/:id', () => {
    it('returns one run', async () => {
      const run = makeRun({ regulator: 'uk', titlesSent: ['PS1/26'] });
      await history.append(run);
      await get(`/runs/${run.id}`).expect(200, run);
    });
    it('404s a missing run', () => get('/runs/00000000-0000-4000-8000-0000000fffff').expect(404));
    it('400s a malformed id', () => get('/runs/not-a-guid').expect(400));
  });

  describe('POST /monitor/:regulator/run', () => {
    const post = (url: string) => api().post(url).set('x-api-token', TOKEN);

    it('starts a background run (202) and records who asked', async () => {
      const res = await post('/monitor/ghana/run?wait=false').set('x-triggered-by', 'Ada@Example.com').expect(202);
      expect(res.body).toMatchObject({ regulator: 'ghana', status: 'started' });
      expect(monitor.calls.at(-1)).toEqual({ key: 'ghana', triggeredBy: 'ada@example.com', runId: res.body.runId });

      // While it runs, a second request gets 409 and status shows it in progress.
      await post('/monitor/ghana/run?wait=false').expect(409);
      await post('/monitor/ghana/run').expect(409);
      const status = await get('/regulators/ghana/status').expect(200);
      expect(status.body.inProgress).toBe(true);

      monitor.release();
      await new Promise((r) => setImmediate(r));
      expect(monitor.isRunning('ghana')).toBe(false);
    });

    it('waits for the run by default (200)', async () => {
      const pending = post('/monitor/kenya/run').then((r) => r);
      await new Promise((r) => setTimeout(r, 50));
      monitor.release();
      const res = await pending;
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ regulator: 'kenya', status: 'nothing-new' });
      expect(monitor.calls.at(-1)?.triggeredBy).toBe('api');
    });

    it('404s an unknown regulator', () => post('/monitor/atlantis/run').expect(404));
    it('400s an invalid wait value', () => post('/monitor/ghana/run?wait=maybe').expect(400));
    it('400s an invalid x-triggered-by', () =>
      post('/monitor/ghana/run?wait=false').set('x-triggered-by', 'not an email').expect(400));
  });
});
