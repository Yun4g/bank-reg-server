import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Viewer } from '../auth/auth.types';
import { REGULATORS } from '../config/regulators.config';
import { Db } from '../db/database';
import { importDataset } from '../db/import-regulators';
import { importMonitors } from '../db/import-monitors';
import { MonitorService } from '../monitor/monitor.service';
import { loadDataset } from '../regulators/directory/dataset';
import { AdminDirectoryController } from '../regulators/directory/directory.controller';
import { DirectoryService } from '../regulators/directory/directory.service';
import { describeIfDb, openTestDb, wipe } from '../test-utils/db';
import { KeywordRulesService } from './keyword-rules.service';
import { configToMonitor } from './monitor-mapping';
import { normalise } from '../test-utils/regulator-config';
import { MonitorsAdminService } from './monitors-admin.service';
import { DbRegulatorConfigSource } from './regulator-config.source';
import { saveMonitorSchema } from './monitor-config.schema';

jest.setTimeout(10 * 60_000);

const ADMIN = 'ops@platform.test';
const admin = { email: ADMIN, isPlatformAdmin: true, tenant: null } as unknown as Viewer;

describeIfDb('Monitoring configuration in the database (needs TEST_DATABASE_URL)', () => {
  let db: Db;
  let source: DbRegulatorConfigSource;
  let rules: KeywordRulesService;
  let monitors: MonitorsAdminService;
  let directoryAdmin: AdminDirectoryController;
  const keys = Object.keys(REGULATORS).sort();

  beforeAll(async () => {
    db = await openTestDb();
    await wipe(db);
    await importDataset(db, loadDataset());
    source = new DbRegulatorConfigSource(db);
    rules = new KeywordRulesService(db);
    monitors = new MonitorsAdminService(db, source, {} as MonitorService, rules);
    directoryAdmin = new AdminDirectoryController(new DirectoryService(db), db);
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  beforeEach(async () => {
    await db.$executeRaw`truncate regulator_monitors, keyword_rules, tenant_regulators, tenants, audit_log cascade`;
    await db.regulator.updateMany({ where: { key: { notIn: keys } }, data: { monitoringStatus: 'not_configured' } });
    await importMonitors(db);
  });

  it('imports every production regulator, and a second import changes nothing', async () => {
    expect(await source.keys()).toEqual(keys);
    const expectedRules = keys.reduce((n, k) => n + configToMonitor(k, REGULATORS[k]).keywords.length, 0);
    expect(await db.keywordRule.count()).toBe(expectedRules);

    const again = await importMonitors(db);
    expect(again).toMatchObject({ created: [], updated: [], keptAdminEdits: [], rulesCreated: 0, rulesDeleted: 0 });
    expect(again.unchanged).toEqual(keys);
  });

  it.each(Object.keys(REGULATORS))('serves %s from the database exactly as the code file defines it', async (key) => {
    expect(normalise((await source.get(key))!)).toEqual(normalise(REGULATORS[key]));
  });

  it('never overwrites an admin\'s edits on re-import', async () => {
    await rules.create({ scope: 'regulator', regulatorKey: 'ghana', kind: 'noise', effect: 'add', keyword: 'cedi note', match: 'contains' }, ADMIN);
    const before = await db.keywordRule.count({ where: { regulatorKey: 'ghana' } });
    expect((await db.regulatorMonitor.findUniqueOrThrow({ where: { regulatorKey: 'ghana' } })).updatedBy).toBe(ADMIN);

    const r = await importMonitors(db);
    expect(r.keptAdminEdits).toEqual(['ghana']);
    expect(await db.keywordRule.count({ where: { regulatorKey: 'ghana' } })).toBe(before);
    expect((await source.get('ghana'))!.noiseKeywords).toContain('cedi note');
  });

  it('configures a new regulator, enforces the status lifecycle, and removes it', async () => {
    // Nigeria is in the directory but not monitored.
    await expect(monitors.get('nigeria')).rejects.toBeInstanceOf(NotFoundException);
    await expect(directoryAdmin.update(admin, 'nigeria', { monitoringStatus: 'testing' })).rejects.toBeInstanceOf(UnprocessableEntityException);

    const input = saveMonitorSchema.parse({
      source: {
        display: { country: 'Nigeria', regulator: 'Central Bank of Nigeria', shortName: 'CBN' },
        language: 'English',
        baseUrl: 'https://www.cbn.gov.ng',
        listingPage: 'https://www.cbn.gov.ng/Documents/circulars.html',
      },
      settings: { scheduleCron: '0 7 * * *' },
    });
    const saved = await monitors.save('nigeria', input, ADMIN);
    expect(saved).toMatchObject({ regulator: { monitoringStatus: 'configured' }, settings: { useGlobalKeywords: true }, updatedBy: ADMIN });
    expect((await source.get('nigeria'))!.regulator).toBe('Central Bank of Nigeria');

    await directoryAdmin.update(admin, 'nigeria', { monitoringStatus: 'testing' });
    await directoryAdmin.update(admin, 'nigeria', { monitoringStatus: 'ready' });
    await expect(directoryAdmin.update(admin, 'nigeria', { monitoringStatus: 'not_configured' })).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );

    // Not while a bank is subscribed.
    const t = await db.tenant.create({ data: { slug: 'bank-a', name: 'Bank A' } });
    await db.subscription.create({ data: { tenantId: t.id, regulatorKey: 'nigeria' } });
    await expect(monitors.remove('nigeria', ADMIN)).rejects.toBeInstanceOf(ConflictException);
    await db.subscription.deleteMany({ where: { regulatorKey: 'nigeria' } });

    await monitors.remove('nigeria', ADMIN);
    expect((await db.regulator.findUniqueOrThrow({ where: { key: 'nigeria' } })).monitoringStatus).toBe('not_configured');
    expect(await source.get('nigeria')).toBeNull();
  });

  it('applies global keywords only to regulators that opt in', async () => {
    await rules.create({ scope: 'global', kind: 'noise', effect: 'add', keyword: 'speech', match: 'contains' }, ADMIN);
    await expect(
      rules.create({ scope: 'global', kind: 'noise', effect: 'add', keyword: 'speech', match: 'contains' }, ADMIN),
    ).rejects.toBeInstanceOf(ConflictException);

    expect((await source.get('ghana'))!.noiseKeywords).not.toContain('speech'); // imported: opted out
    await db.regulatorMonitor.update({ where: { regulatorKey: 'ghana' }, data: { useGlobalKeywords: true } });
    expect((await source.get('ghana'))!.noiseKeywords).toContain('speech');
  });

  it('keeps each bank\'s keyword rules to itself', async () => {
    const a = await db.tenant.create({ data: { slug: 'bank-a', name: 'Bank A' } });
    const b = await db.tenant.create({ data: { slug: 'bank-b', name: 'Bank B' } });
    await db.subscription.create({ data: { tenantId: a.id, regulatorKey: 'ghana' } });

    await expect(
      rules.createForTenant(b.id, 'b@b.test', { kind: 'noise', effect: 'add', keyword: 'x', match: 'contains', regulatorKey: 'ghana' }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    const mine = await rules.createForTenant(a.id, 'a@a.test', { kind: 'noise', effect: 'suppress', keyword: 'gold coin', match: 'contains' });

    expect(await rules.listForTenant(b.id)).toEqual([]);
    await expect(rules.removeForTenant(b.id, 'b@b.test', mine.id)).rejects.toBeInstanceOf(NotFoundException);

    // Bank A's suppression shows in its own effective list, not in the regulator's.
    expect((await rules.effective('ghana', a.id)).noise).not.toContain('gold coin');
    expect((await rules.effective('ghana')).noise).toContain('gold coin');
    expect((await source.get('ghana'))!.noiseKeywords).toContain('gold coin');
  });
});
