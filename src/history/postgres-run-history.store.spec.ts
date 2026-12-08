import { Db } from '../db/database';
import { describeIfDb, makeRun, openTestDb, wipe } from '../test-utils/db';
import { PostgresRunHistoryStore } from './postgres-run-history.store';
import { MAX_RUNS } from './run-record';

describeIfDb('PostgresRunHistoryStore (needs TEST_DATABASE_URL)', () => {
  let db: Db;
  let store: PostgresRunHistoryStore;

  beforeAll(async () => {
    db = await openTestDb();
    store = new PostgresRunHistoryStore(db);
  });
  beforeEach(() => wipe(db));
  afterAll(() => db.$disconnect());

  it('round-trips a full record', async () => {
    const run = makeRun({
      status: 'review',
      outcome: 'review-sent',
      titlesSent: ['Notice No. 1', 'Directive 2'],
      routing: { to: 'review@example.com', cc: '' },
      testMode: true,
      triggeredBy: 'ada@example.com',
      deliveriesCount: 0,
      trigger: 'schedule',
      triggeredByTenantId: null,
    });
    await store.append(run);
    expect(await store.get(run.id)).toEqual(run);
  });

  it('lists newest first, filtered by regulator', async () => {
    const a = makeRun({ regulator: 'ghana' });
    const b = makeRun({ regulator: 'kenya' });
    const c = makeRun({ regulator: 'ghana' });
    for (const r of [a, b, c]) await store.append(r);
    expect((await store.list({ limit: 50 })).map((r) => r.id)).toEqual([c.id, b.id, a.id]);
    expect((await store.list({ regulators: ['ghana'], limit: 50 })).map((r) => r.id)).toEqual([c.id, a.id]);
    expect(await store.list({ regulators: [], limit: 50 })).toEqual([]);
  });

  it(`keeps only the latest ${MAX_RUNS} runs`, async () => {
    const runs = Array.from({ length: MAX_RUNS + 3 }, () => makeRun());
    for (const r of runs) await store.append(r);
    const listed = await store.list({ limit: 1000 });
    expect(listed).toHaveLength(MAX_RUNS);
    expect(listed[0].id).toBe(runs[runs.length - 1].id);
    expect(await store.get(runs[2].id)).toBeNull();
    expect(await store.get(runs[3].id)).not.toBeNull();
  }, 15 * 60_000); // 503 sequential transactions: slow against a remote database
});
