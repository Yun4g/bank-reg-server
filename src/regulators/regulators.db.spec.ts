import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { REGULATORS } from '../config/regulators.config';
import { Db } from '../db/database';
import { checks, importDataset } from '../db/import-regulators';
import { describeIfDb, openTestDb, wipe } from '../test-utils/db';
import { Dataset, loadDataset } from './directory/dataset';
import { DirectoryService } from './directory/directory.service';
import { searchQuerySchema } from './directory/directory.types';
import { RegulatorRequestsService } from './requests/requests.service';

// A remote database makes the first import take a while.
jest.setTimeout(10 * 60_000);

describeIfDb('Regulator directory, import and requests (needs TEST_DATABASE_URL)', () => {
  let db: Db;
  let directory: DirectoryService;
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

  it('lets tenants subscribe only to active, monitoring-ready regulators', async () => {
    const t = await tenant('bank-a');
    await expect(directory.subscribe(t.id, 'a@a.test', { regulatorKey: 'japan-fsa' })).rejects.toBeInstanceOf(UnprocessableEntityException);
    const subs = await directory.subscribe(t.id, 'a@a.test', { regulatorKey: 'ghana' });
    expect(subs.map((s) => s.regulatorKey)).toEqual(['ghana']);
    await expect(directory.subscribe(t.id, 'a@a.test', { regulatorKey: 'ghana' })).rejects.toBeInstanceOf(ConflictException);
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
    await expect(directory.subscribe(a.id, 'a@a.test', { regulatorKey: 'nigeria-tpc' })).rejects.toBeInstanceOf(UnprocessableEntityException);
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
