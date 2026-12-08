import { resetAppConfig } from '../config/app.config';
import { REGULATORS } from '../config/regulators.config';
import { Db } from '../db/database';
import { importMonitors } from '../db/import-monitors';
import { importDataset } from '../db/import-regulators';
import { PostgresRunHistoryStore } from '../history/postgres-run-history.store';
import { AiService, UsageListener } from '../monitor/ai.service';
import { ClassifierService } from '../monitor/classifier.service';
import { ContentService } from '../monitor/content.service';
import { EmailBuilderService } from '../monitor/email-builder.service';
import { ItemFetcherService } from '../monitor/fetchers/item-fetcher.service';
import { MonitorItem, RunResult } from '../monitor/item.types';
import { MonitorService } from '../monitor/monitor.service';
import { DbRegulatorConfigSource } from '../monitoring/regulator-config.source';
import { loadDataset } from '../regulators/directory/dataset';
import { describeIfDb, openTestDb, wipe } from '../test-utils/db';
import { AiUsageRecorder } from './ai-usage.recorder';
import { BriefingEmailBuilder } from './briefing-email.builder';
import { BriefingChannel, BriefingSender, OutgoingBriefing } from './briefing-sender';
import { DeliveriesQueryService } from './deliveries.service';
import { DeliveryService, MAX_ATTEMPTS } from './delivery.service';
import { PipelineService } from './pipeline.service';
import { ProcessingService } from './processing.service';
import { RunLockService } from './run-lock.service';

jest.setTimeout(5 * 60_000);

const KEY = 'ghana';
const item = (id: string, title: string): MonitorItem => ({
  id: `https://www.bog.gov.gh/notice/${id}`,
  title,
  link: `https://www.bog.gov.gh/notice/${id}`,
  date: new Date(),
  dateStr: '',
  categories: [],
});

/**
 * The Phase 5 "done when" criteria against a real database (needs TEST_DATABASE_URL):
 * two banks on one regulator with different rules and recipients each receive only
 * their own briefings; a re-run sends nothing; a late subscriber gets no back
 * catalogue; a failed send is retried and never sent twice.
 */
describeIfDb('Tenant-aware pipeline (needs TEST_DATABASE_URL)', () => {
  let db: Db;
  let pipeline: PipelineService;
  let deliveries: DeliveryService;
  let query: DeliveriesQueryService;
  let items: MonitorItem[] = [];
  const sent: OutgoingBriefing[] = [];
  let failNext = 0;
  const aiCalls = { relevance: 0, analysis: 0, tailoring: 0 };

  const used = (purpose: string, onUsage?: UsageListener) =>
    onUsage?.({ purpose: purpose as 'analysis', model: 'fake', inputTokens: 10, outputTokens: 5 });
  const ai = {
    isRelevant: async (_i: MonitorItem, _r: unknown, _c: unknown, onUsage?: UsageListener) => {
      aiCalls.relevance++;
      used('relevance', onUsage);
      return true;
    },
    analyse: async (i: MonitorItem, _c: unknown, _r: unknown, _x: unknown, onUsage?: UsageListener) => {
      aiCalls.analysis++;
      used('analysis', onUsage);
      return { summary: `About ${i.title}`, learning_points: ['p'], call_to_action: [] };
    },
    tailor: async (a: { summary: string }, _r: unknown, _c: unknown, onUsage?: UsageListener) => {
      aiCalls.tailoring++;
      used('tailoring', onUsage);
      return { ...a, summary: `FR: ${a.summary}` };
    },
  } as unknown as AiService;
  const channel: BriefingChannel = {
    name: 'brevo',
    send: async (m) => {
      if (failNext > 0) {
        failNext--;
        throw new Error('mailbox unavailable');
      }
      sent.push(m);
    },
  };
  const legacy = { run: async (): Promise<RunResult> => ({}) as RunResult } as unknown as MonitorService;

  const tenant = async (slug: string, recipients: Array<{ email: string; type: 'to' | 'cc' | 'review' }>, extra: { briefingLanguage?: string } = {}) => {
    const t = await db.tenant.create({ data: { slug, name: slug.toUpperCase() } });
    const sub = await db.subscription.create({
      data: { tenantId: t.id, regulatorKey: KEY, entityName: `${slug} Ghana Ltd`, activeFrom: new Date(Date.now() - 60_000), ...extra },
    });
    await db.subscriptionRecipient.createMany({ data: recipients.map((r) => ({ ...r, subscriptionId: sub.id })) });
    return { tenant: t, sub };
  };

  // CI runs with TEST_MODE=true, which redirects every send; these checks need real routing.
  const testModeBefore = process.env.TEST_MODE;

  beforeAll(async () => {
    process.env.TEST_MODE = 'false';
    resetAppConfig();
    db = await openTestDb();
    await wipe(db);
    await importDataset(db, loadDataset());
    await importMonitors(db, { regulators: { [KEY]: REGULATORS[KEY] }, cronFor: () => null });
    await db.regulatorMonitor.update({ where: { regulatorKey: KEY }, data: { pipelineMode: 'database' } });

    const configs = new DbRegulatorConfigSource(db);
    const fetcher = { fetchItems: async () => items } as unknown as ItemFetcherService;
    const content = { getContent: async () => ({ text: 'body', source: 'pdf', images: [] }) } as unknown as ContentService;
    const classifier = new ClassifierService(ai);
    const usage = new AiUsageRecorder(db);
    const processing = new ProcessingService(db, fetcher, classifier, content, ai, usage);
    deliveries = new DeliveryService(db, configs, classifier, processing, ai, usage, new BriefingEmailBuilder(new EmailBuilderService()), new BriefingSender(channel));
    pipeline = new PipelineService(db, configs, new PostgresRunHistoryStore(db), legacy, processing, deliveries, new RunLockService(db));
    query = new DeliveriesQueryService(db);
  });

  afterAll(async () => {
    if (testModeBefore === undefined) delete process.env.TEST_MODE;
    else process.env.TEST_MODE = testModeBefore;
    resetAppConfig();
    await db?.$disconnect();
  });

  it('records the first run as a baseline and sends nothing (D7)', async () => {
    items = [item('old-1', 'Old directive on capital'), item('old-2', 'Gold coin prices')];
    const r = await pipeline.run(KEY, { trigger: 'cli' });
    expect(r.status).toBe('silent-first-run');
    expect(await db.publication.count({ where: { regulatorKey: KEY, status: 'baseline' } })).toBe(2);
    expect(sent).toHaveLength(0);
  });

  it('delivers each bank only its own briefing, with its own rules and recipients', async () => {
    const a = await tenant('bank-a', [{ email: 'a@bank-a.test', type: 'to' }, { email: 'cc@bank-a.test', type: 'cc' }]);
    const b = await tenant('bank-b', [{ email: 'b@bank-b.test', type: 'to' }], { briefingLanguage: 'fr' });
    // Bank B excludes anything about "treasury"; bank A rescues "monetary policy" items the platform calls noise.
    await db.keywordRule.createMany({
      data: [
        { scope: 'tenant', tenantId: b.tenant.id, kind: 'hard_exclude', keyword: 'treasury', createdBy: 'test' },
        { scope: 'tenant', tenantId: a.tenant.id, kind: 'instrument', keyword: 'monetary policy', createdBy: 'test' },
        { scope: 'regulator', regulatorKey: KEY, kind: 'noise', keyword: 'monetary policy', createdBy: 'test' },
      ],
    });

    items = [...items, item('new-1', 'Directive on treasury operations'), item('new-2', 'Monetary policy committee communique'), item('new-3', 'Gold coin prices update')];
    const r = await pipeline.run(KEY, { trigger: 'schedule' });

    // A gets the directive and the item it rescued; B's rule excluded its only candidate.
    expect(r.deliveriesCount).toBe(1);
    expect(sent).toHaveLength(1);
    const forA = sent[0];
    const forB = sent.find((m) => m.to.includes('b@bank-b.test'));
    expect(forA.to).toEqual(['a@bank-a.test']);
    expect(forA.cc).toEqual(['cc@bank-a.test']);
    expect(forA.html).toContain('Directive on treasury operations');
    expect(forA.html).toContain('Monetary policy committee communique');
    expect(forA.html).not.toContain('Gold coin');

    const bDecisions = await db.subscriptionPublication.findMany({ where: { subscriptionId: b.sub.id }, include: { publication: true } });
    expect(bDecisions.find((d) => d.publication.title.startsWith('Directive'))?.decision).toBe('tenant_excluded');
    expect(forB).toBeUndefined();

    // The document was analysed once, however many banks subscribe.
    expect(aiCalls.analysis).toBe(2); // the relevant directive + A's rescued item
    expect(await query.listForTenant(b.tenant.id, { limit: 10 })).toHaveLength(0);
    expect(await query.listForTenant(a.tenant.id, { limit: 10 })).toHaveLength(1);
  });

  it('sends nothing on a re-run', async () => {
    const before = sent.length;
    const r = await pipeline.run(KEY, { trigger: 'schedule' });
    expect(r.status).toBe('nothing-new');
    expect(sent.length).toBe(before);
  });

  it('does not send the back catalogue to a bank that subscribes later', async () => {
    const c = await tenant('bank-c', [{ email: 'c@bank-c.test', type: 'to' }]);
    await db.subscription.update({ where: { id: c.sub.id }, data: { activeFrom: new Date() } });
    const before = sent.length;
    await pipeline.run(KEY, { trigger: 'schedule' });
    expect(sent.length).toBe(before);
    expect(await query.listForTenant(c.tenant.id, { limit: 10 })).toHaveLength(0);
  });

  it('retries a failed send, never sends a delivery twice, and one bank failing does not block another', async () => {
    items = [...items, item('new-4', 'Circular on AML reporting')];
    failNext = 1; // the first bank's send fails
    const r = await pipeline.run(KEY, { trigger: 'schedule' });
    expect(r.deliveriesCount).toBeGreaterThanOrEqual(2);
    const failed = await db.delivery.findMany({ where: { status: 'failed' } });
    expect(failed).toHaveLength(1);
    expect(failed[0].attempts).toBe(1);

    const summary = await deliveries.send({ regulatorKey: KEY });
    expect(summary).toEqual({ sent: 1, failed: 0, skipped: 0 });
    const again = await deliveries.send({ regulatorKey: KEY });
    expect(again).toEqual({ sent: 0, failed: 0, skipped: 0 });

    const ids = sent.map((m) => m.deliveryId);
    expect(new Set(ids).size).toBe(ids.length);
    // Bank B (French) now received a tailored briefing.
    const forB = sent.find((m) => m.to.includes('b@bank-b.test'))!;
    expect(forB.html).toContain('FR: About Circular on AML reporting');
  });

  it('stops retrying after MAX_ATTEMPTS: the delivery is on the dead-letter list', async () => {
    items = [...items, item('new-5', 'Guideline on outsourcing')];
    failNext = 99;
    await pipeline.run(KEY, { trigger: 'schedule' });
    for (let n = 0; n < MAX_ATTEMPTS + 2; n++) await deliveries.send({ regulatorKey: KEY });
    failNext = 0;
    const dead = await query.listForAdmin({ limit: 50, dead: true });
    expect(dead.length).toBeGreaterThan(0);
    expect(dead.every((d) => d.attempts === MAX_ATTEMPTS)).toBe(true);
  });

  it('records AI usage: shared work without a bank, tailoring against the bank', async () => {
    await new Promise((r) => setTimeout(r, 300)); // usage rows are written without blocking the run
    const shared = await db.aiUsage.count({ where: { tenantId: null, purpose: 'analysis' } });
    const tailoring = await db.aiUsage.findMany({ where: { purpose: 'tailoring' }, include: { tenant: true } });
    expect(shared).toBe(aiCalls.analysis);
    expect(tailoring.length).toBe(aiCalls.tailoring);
    expect(tailoring.every((u) => u.tenant?.slug === 'bank-b')).toBe(true);
  });

  it('refuses a second run while one holds the lock', async () => {
    const locks = new RunLockService(db);
    const release = await locks.acquire(KEY);
    expect(release).not.toBeNull();
    await expect(pipeline.run(KEY)).rejects.toThrow('already in progress');
    await release!();
  });
});
