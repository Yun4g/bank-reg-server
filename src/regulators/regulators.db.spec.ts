import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { REGULATORS } from '../config/regulators.config';
import { Db } from '../db/database';
import { checks, importDataset } from '../db/import-regulators';
import { describeIfDb, openTestDb, wipe } from '../test-utils/db';
import { Dataset, loadDataset } from './directory/dataset';
import { DirectoryService } from './directory/directory.service';
import { searchQuerySchema } from './directory/directory.types';
import { RegulatorRequestsService } from './requests/requests.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { CreateSubscriptionDto, MAX_RECIPIENTS } from '../subscriptions/dto/subscription.dto';

/** A valid subscription input for a regulator. */
const sub = (regulatorKey: string): CreateSubscriptionDto => ({
  regulatorKey,
  briefingLanguage: 'en',
  audience: 'Group Compliance',
  recipients: [
    { email: 'compliance@bank.test', type: 'to' },
    { email: 'audit@bank.test', type: 'cc', label: 'Internal Audit' },
  ],
});

// A remote database makes the first import take a while.
jest.setTimeout(10 * 60_000);

describeIfDb('Regulator directory, import and requests (needs TEST_DATABASE_URL)', () => {
  let db: Db;
  let directory: DirectoryService;
  let subs: SubscriptionsService;
  let requests: RegulatorRequestsService;
  let dataset: Dataset;
  const search = (q: Record<string, unknown>) => directory.search(searchQuerySchema.parse(q));

  async function tenant(slug: string) {
    return db.tenant.create({ data: { slug, name: slug.toUpperCase() } });
  }

  beforeAll(async () => {
    dataset = loadDataset();
    db = await openTestDb();
    directory = new DirectoryService(db);
    subs = new SubscriptionsService(db);
    requests = new RegulatorRequestsService(db);
    await wipe(db);
    await importDataset(db, dataset);
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  // Light reset between tests: tenants, requests and anything a test added to the directory.
  beforeEach(async () => {
    await db.$executeRaw`truncate regulator_requests, tenant_regulators, tenant_users, tenants, audit_log cascade`;
    await db.regulator.deleteMany({ where: { key: { notIn: dataset.regulators.map((r) => r.key) } } });
  });

  it('imports every record, and a second import changes nothing (idempotent)', async () => {
    expect(await db.regulator.count()).toBe(dataset.regulators.length);
    expect(await db.country.count()).toBe(dataset.countries.length);
    const again = await importDataset(db, dataset);
    expect(again.regulators.created).toBe(0);
    expect(again.regulators.updated).toBe(0);
    expect(again.countries.created + again.countries.updated).toBe(0);
    expect(again.sources.created).toBe(0);
    expect(again.jurisdictionsAdded).toBe(0);
    expect(await db.regulator.count()).toBe(dataset.regulators.length);
    const c = await checks(db);
    expect(Object.values(c).every((rows) => rows.length === 0)).toBe(true);
  });

  it('keeps the existing regulators with their keys, active and monitoring-ready', async () => {
    for (const key of Object.keys(REGULATORS)) {
      const r = await db.regulator.findUnique({ where: { key } });
      expect({ key, status: r?.status, monitoring: r?.monitoringStatus }).toEqual({ key, status: 'active', monitoring: 'ready' });
    }
  });

  it('never overwrites a person\'s edits, or an operational status change', async () => {
    await db.regulator.update({ where: { key: 'ghana' }, data: { name: 'Bank of Ghana (edited)', updatedBy: 'ops@platform.test' } });
    await db.regulator.update({ where: { key: 'japan-fsa' }, data: { monitoringStatus: 'testing' } });
    const stats = await importDataset(db, dataset);
    expect(stats.preserved).toContain('ghana (edited by ops@platform.test)');
    expect((await db.regulator.findUnique({ where: { key: 'ghana' } }))?.name).toBe('Bank of Ghana (edited)');
    expect((await db.regulator.findUnique({ where: { key: 'japan-fsa' } }))?.monitoringStatus).toBe('testing');
    // Put things back for the other tests.
    await db.regulator.update({ where: { key: 'ghana' }, data: { name: 'Bank of Ghana', updatedBy: 'import' } });
    await db.regulator.update({ where: { key: 'japan-fsa' }, data: { monitoringStatus: 'not_configured' } });
  });

  it('holds several regulators per country and finds them by country, name and short name', async () => {
    const ng = await search({ country: 'Nigeria', pageSize: 50 });
    expect(ng.total).toBeGreaterThanOrEqual(3);
    expect(ng.items.map((i) => i.key)).toContain('nigeria');
    expect((await search({ country: 'NG', pageSize: 50 })).total).toBe(ng.total);
    expect((await search({ q: 'Japan', pageSize: 50 })).items.map((i) => i.key)).toEqual(expect.arrayContaining(['japan-fsa', 'japan-boj']));
    expect((await search({ q: 'Financial Services Agency', country: 'JP' })).items[0].key).toBe('japan-fsa');
    expect((await search({ q: 'FSA', country: 'JP' })).items[0].key).toBe('japan-fsa');
    expect((await search({ q: 'CBN' })).items[0].key).toBe('nigeria');
  });

  it('never exposes monitoring configuration or internal notes to tenants', async () => {
    const { items } = await search({ q: 'Ghana' });
    const keys = Object.keys(items[0]).sort();
    for (const internal of ['source', 'reviewNote', 'updatedBy', 'sources', 'feeds', 'listingPage', 'stateFile']) expect(keys).not.toContain(internal);
  });

  it('lets tenants subscribe only to active, monitoring-ready regulators, saving the recipients', async () => {
    const t = await tenant('bank-a');
    await expect(subs.subscribe(t.id, 'a@a.test', sub('japan-fsa'))).rejects.toBeInstanceOf(UnprocessableEntityException);
    await expect(subs.subscribe(t.id, 'a@a.test', sub('no-such-regulator'))).rejects.toBeInstanceOf(NotFoundException);
    // A refused subscription leaves nothing behind.
    expect(await db.subscriptionRecipient.count()).toBe(0);

    const list = await subs.subscribe(t.id, 'a@a.test', sub('ghana'));
    expect(list.map((s) => s.regulatorKey)).toEqual(['ghana']);
    expect(list[0]).toMatchObject({
      audience: 'Group Compliance',
      effectiveAudience: 'Group Compliance',
      briefingLanguage: 'en',
      active: true,
      receiving: true,
      issues: [],
    });
    expect(list[0].recipients.map((r) => [r.type, r.email, r.label])).toEqual([
      ['to', 'compliance@bank.test', null],
      ['cc', 'audit@bank.test', 'Internal Audit'],
    ]);

    await expect(subs.subscribe(t.id, 'a@a.test', sub('ghana'))).rejects.toBeInstanceOf(ConflictException);
    // The failed duplicate added no recipients.
    expect(await db.subscriptionRecipient.count()).toBe(2);
  });

  it('keeps each tenant\'s subscriptions private, and unsubscribing removes the recipients', async () => {
    const a = await tenant('bank-a');
    const b = await tenant('bank-b');
    await subs.subscribe(a.id, 'a@a.test', sub('ghana'));
    expect(await subs.listSubscriptions(b.id)).toEqual([]);
    await expect(subs.unsubscribe(b.id, 'b@b.test', 'ghana')).rejects.toBeInstanceOf(NotFoundException);

    expect(await subs.unsubscribe(a.id, 'a@a.test', 'ghana')).toEqual([]);
    expect(await db.subscriptionRecipient.count()).toBe(0);
  });

  it('edits a subscription, and pauses or resumes it', async () => {
    const t = await tenant('bank-a');
    await subs.subscribe(t.id, 'a@a.test', sub('ghana'));

    const edited = await subs.updateSubscription(t.id, 'a@a.test', 'ghana', {
      entityName: 'Access Bank (Ghana) Plc',
      briefingLanguage: 'fr',
      audience: null,
    });
    expect(edited).toMatchObject({ entityName: 'Access Bank (Ghana) Plc', briefingLanguage: 'fr', audience: null });

    const paused = await subs.updateSubscription(t.id, 'a@a.test', 'ghana', { active: false });
    expect(paused).toMatchObject({ active: false, receiving: false, issues: ['paused'] });
    expect(paused.recipients).toHaveLength(2); // kept while paused

    // While paused the last "to" may go; resuming then needs a "to" again.
    const to = paused.recipients.find((r) => r.type === 'to')!;
    await subs.removeRecipient(t.id, 'a@a.test', 'ghana', to.id);
    await expect(subs.updateSubscription(t.id, 'a@a.test', 'ghana', { active: true })).rejects.toBeInstanceOf(UnprocessableEntityException);
    await subs.addRecipient(t.id, 'a@a.test', 'ghana', { email: 'new@bank.test', type: 'to' });
    expect(await subs.updateSubscription(t.id, 'a@a.test', 'ghana', { active: true })).toMatchObject({ active: true, receiving: true });

    await expect(subs.updateSubscription(t.id, 'a@a.test', 'kenya', { active: false })).rejects.toBeInstanceOf(NotFoundException);
    expect(await db.auditLog.count({ where: { tenantId: t.id, action: 'subscription.updated' } })).toBe(3);
  });

  it('manages recipients, never leaving an active subscription without a "to"', async () => {
    const t = await tenant('bank-a');
    await subs.subscribe(t.id, 'a@a.test', sub('ghana'));
    const [to, cc] = await subs.listRecipients(t.id, 'ghana');
    expect([to.type, cc.type]).toEqual(['to', 'cc']);

    // The only "to" cannot be removed or demoted.
    await expect(subs.removeRecipient(t.id, 'a@a.test', 'ghana', to.id)).rejects.toBeInstanceOf(UnprocessableEntityException);
    await expect(subs.updateRecipient(t.id, 'a@a.test', 'ghana', to.id, { type: 'cc' })).rejects.toBeInstanceOf(UnprocessableEntityException);

    // Promote the cc, then the old "to" can go.
    await subs.updateRecipient(t.id, 'a@a.test', 'ghana', cc.id, { type: 'to', label: 'Audit lead' });
    const after = await subs.removeRecipient(t.id, 'a@a.test', 'ghana', to.id);
    expect(after.map((r) => [r.type, r.email, r.label])).toEqual([['to', 'audit@bank.test', 'Audit lead']]);

    // Duplicates are a 409 and add nothing.
    await expect(subs.addRecipient(t.id, 'a@a.test', 'ghana', { email: 'audit@bank.test', type: 'cc' })).rejects.toBeInstanceOf(ConflictException);
    expect(await subs.listRecipients(t.id, 'ghana')).toHaveLength(1);

    // Replace the whole list.
    const replaced = await subs.replaceRecipients(t.id, 'a@a.test', 'ghana', {
      recipients: [
        { email: 'x@bank.test', type: 'to' },
        { email: 'y@bank.test', type: 'cc' },
      ],
    });
    expect(replaced.map((r) => r.email)).toEqual(['x@bank.test', 'y@bank.test']);

    // At most MAX_RECIPIENTS: fill up to the limit, then one more is refused.
    const { id: subscriptionId } = await db.subscription.findUniqueOrThrow({
      where: { tenantId_regulatorKey: { tenantId: t.id, regulatorKey: 'ghana' } },
    });
    await db.subscriptionRecipient.createMany({
      data: Array.from({ length: MAX_RECIPIENTS - replaced.length }, (_, i) => ({
        subscriptionId,
        email: `p${i}@bank.test`,
        type: 'cc' as const,
      })),
    });
    await expect(subs.addRecipient(t.id, 'a@a.test', 'ghana', { email: 'one-too-many@bank.test', type: 'cc' })).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
  });

  it('never lets a tenant see or change another tenant\'s recipients', async () => {
    const a = await tenant('bank-a');
    const b = await tenant('bank-b');
    await subs.subscribe(a.id, 'a@a.test', sub('ghana'));
    await subs.subscribe(b.id, 'b@b.test', sub('ghana'));
    const [aTo] = await subs.listRecipients(a.id, 'ghana');

    // Bank B uses its own "ghana" key with bank A's recipient id: not found.
    await expect(subs.updateRecipient(b.id, 'b@b.test', 'ghana', aTo.id, { label: 'hijacked' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(subs.removeRecipient(b.id, 'b@b.test', 'ghana', aTo.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(subs.listRecipients(b.id, 'kenya')).rejects.toBeInstanceOf(NotFoundException);
    expect((await subs.listRecipients(a.id, 'ghana'))[0]).toMatchObject({ id: aTo.id, label: null });
  });

  it('keeps each tenant\'s requests private', async () => {
    const a = await tenant('bank-a');
    const b = await tenant('bank-b');
    const req = await requests.create(a.id, 'a@a.test', { countryIso2: 'NG', requestedName: 'Testland Pension Commission' });
    expect((await requests.listForTenant(a.id)).map((r) => r.id)).toEqual([req.id]);
    expect(await requests.listForTenant(b.id)).toEqual([]);
    await expect(requests.getForTenant(b.id, req.id)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses a duplicate request from the same tenant', async () => {
    const a = await tenant('bank-a');
    await requests.create(a.id, 'a@a.test', { countryIso2: 'NG', requestedName: 'Testland Pension Commission' });
    await expect(requests.create(a.id, 'b@a.test', { countryIso2: 'NG', requestedName: 'The Testland Pension Commission' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('points tenants to an available regulator instead of accepting a request', async () => {
    const a = await tenant('bank-a');
    await expect(requests.create(a.id, 'a@a.test', { countryIso2: 'GH', requestedName: 'Bank of Ghana' })).rejects.toBeInstanceOf(ConflictException);
  });

  it('creates an approved regulator once, and resolves every tenant\'s request for it', async () => {
    const a = await tenant('bank-a');
    const b = await tenant('bank-b');
    const ra = await requests.create(a.id, 'a@a.test', { countryIso2: 'NG', requestedName: 'Testland Pension Commission' });
    const rb = await requests.create(b.id, 'b@b.test', { countryIso2: 'NG', requestedName: 'Testland Pension Commission' });
    const before = await db.regulator.count();

    await requests.approve(ra.id, 'ops@platform.test', {
      regulator: { key: 'nigeria-tpc', name: 'Testland Pension Commission', category: 'pension_regulator', jurisdictionType: 'national', website: 'https://www.tpc.example' },
    });
    expect(await db.regulator.count()).toBe(before + 1);
    const created = await db.regulator.findUnique({ where: { key: 'nigeria-tpc' }, include: { jurisdictions: true, sources: true } });
    expect(created).toMatchObject({ status: 'active', monitoringStatus: 'not_configured', countryIso2: 'NG', updatedBy: 'ops@platform.test' });
    expect(created?.jurisdictions.map((j) => j.countryIso2)).toEqual(['NG']);
    expect((await requests.getForTenant(b.id, rb.id)).status).toBe('approved');
    expect((await requests.getForTenant(b.id, rb.id)).regulatorKey).toBe('nigeria-tpc');

    // A second approval for the same body must not create another record.
    const c = await tenant('bank-c');
    const rc = await requests.create(c.id, 'c@c.test', { countryIso2: 'NG', requestedName: 'National Pension Authority of Testland' });
    await expect(
      requests.approve(rc.id, 'ops@platform.test', { regulator: { key: 'nigeria-tpc-2', name: 'The Testland Pension Commission', category: 'pension_regulator', jurisdictionType: 'national' } }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      requests.approve(rc.id, 'ops@platform.test', { regulator: { key: 'nigeria-tpc', name: 'Other', category: 'pension_regulator', jurisdictionType: 'national' } }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(await db.regulator.count()).toBe(before + 1);
    await requests.approve(rc.id, 'ops@platform.test', { regulatorKey: 'nigeria-tpc' });
    expect((await requests.getForTenant(c.id, rc.id)).regulatorKey).toBe('nigeria-tpc');

    // The new regulator is listed but not monitoring-ready, so not subscribable yet.
    await expect(subs.subscribe(a.id, 'a@a.test', sub('nigeria-tpc'))).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('records rejections and "already exists" with the admin who decided, and closes the request', async () => {
    const a = await tenant('bank-a');
    const r1 = await requests.create(a.id, 'a@a.test', { countryIso2: 'NG', requestedName: 'Lagos Chamber of Commerce' });
    const rejected = await requests.reject(r1.id, 'ops@platform.test', 'A chamber of commerce is not a financial regulator.');
    expect(rejected).toMatchObject({ status: 'rejected', reviewedBy: 'ops@platform.test', adminNotes: 'A chamber of commerce is not a financial regulator.' });
    await expect(requests.approve(r1.id, 'ops@platform.test', { regulatorKey: 'nigeria' })).rejects.toBeInstanceOf(ConflictException);

    const r2 = await requests.create(a.id, 'a@a.test', { countryIso2: 'NG', requestedName: 'Nigerian Securities Regulator' });
    const sec = (await search({ q: 'Securities', country: 'NG' })).items[0];
    expect((await requests.markExisting(r2.id, 'ops@platform.test', sec.key)).status).toBe('already_exists');
  });
});
