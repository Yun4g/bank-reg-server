import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { SessionResult, Viewer } from '../auth/auth.types';
import { resetAppConfig } from '../config/app.config';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { MonitorsAdminService } from '../monitoring/monitors-admin.service';
import { KeywordRulesService } from '../monitoring/keyword-rules.service';
import { configToMonitor } from '../monitoring/monitor-mapping';
import { REGULATORS } from '../config/regulators.config';
import { TenantBrandingService } from '../tenants/tenant-branding.service';
import { DirectoryService } from './directory/directory.service';
import { RegulatorDiscoveryService } from './requests/discovery.service';
import { RegulatorRequestsService } from './requests/requests.service';

/**
 * Authorization of the directory and request endpoints, without a database:
 * sessions and services are fakes, the guards and controllers are real.
 */
const API_TOKEN = 'access-test-token-0123456789abcdef';
const t = (s: string) => `${s}-session-token-padding-0123456789`;

const tenantA = { id: '00000000-0000-4000-8000-00000000000a', name: 'Bank A', slug: 'bank-a' };
const viewers: Record<string, Viewer> = {
  [t('platform')]: { email: 'ops@platform.test', name: 'Ops', role: 'platform_admin', isPlatformAdmin: true, canRun: true, tenant: null, regulators: 'all' },
  [t('tenant-admin')]: { email: 'admin@bank-a.test', name: 'A admin', role: 'admin', isPlatformAdmin: false, canRun: true, tenant: tenantA, regulators: [] },
  [t('tenant-viewer')]: { email: 'viewer@bank-a.test', name: 'A viewer', role: 'viewer', isPlatformAdmin: false, canRun: false, tenant: tenantA, regulators: [] },
};

class FakeAuth {
  async session(token: string): Promise<SessionResult> {
    if (token === t('suspended')) return { status: 'denied', kind: 'tenant', reason: 'suspended', email: 'x@y.z' };
    const viewer = viewers[token];
    if (!viewer) {
      const { UnauthorizedException } = await import('@nestjs/common');
      throw new UnauthorizedException('Not signed in.');
    }
    return { status: 'ok', kind: viewer.isPlatformAdmin ? 'platform' : 'tenant', viewer };
  }
}

const calls: Array<{ fn: string; args: unknown[] }> = [];
const record = (fn: string) => (...args: unknown[]) => {
  calls.push({ fn, args });
  return Promise.resolve({ ok: fn });
};
const fakeRequests = {
  create: record('create'), listForTenant: record('listForTenant'), getForTenant: record('getForTenant'),
  list: record('list'), get: record('get'), investigate: record('investigate'), approve: record('approve'),
  reject: record('reject'), markExisting: record('markExisting'),
};
const fakeDirectory = { search: record('search'), get: record('get'), countries: record('countries') };
const fakeSubscriptions = {
  listSubscriptions: record('listSubscriptions'), subscribe: record('subscribe'), unsubscribe: record('unsubscribe'),
  getSubscription: record('getSubscription'), updateSubscription: record('updateSubscription'),
  listRecipients: record('listRecipients'), addRecipient: record('addRecipient'), replaceRecipients: record('replaceRecipients'),
  updateRecipient: record('updateRecipient'), removeRecipient: record('removeRecipient'),
};
/** A recipient id in URLs. */
const RCP = '00000000-0000-4000-8000-0000000000c1';
const fakeDiscovery = { discover: record('discover') };
const fakeMonitors = {
  list: record('monitors.list'), get: record('monitors.get'), save: record('monitors.save'),
  remove: record('monitors.remove'), dryRun: record('monitors.dryRun'),
};
const fakeKeywords = {
  list: record('rules.list'), create: record('rules.create'), update: record('rules.update'), remove: record('rules.remove'),
  effective: record('rules.effective'), listForTenant: record('rules.listForTenant'),
  createForTenant: record('rules.createForTenant'), removeForTenant: record('rules.removeForTenant'),
};
const fakeBranding = { get: record('branding.get'), replace: record('branding.replace'), uploadLogo: record('branding.uploadLogo') };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const ghanaMonitor = { source: configToMonitor('ghana', REGULATORS.ghana).source };

/** A valid POST /me/subscriptions body. */
const ghanaSubscription = {
  regulatorKey: 'ghana',
  audience: 'Group Compliance',
  recipients: [{ email: 'Compliance@bank-a.test' }],
};

describe('Regulator directory and requests: authorization', () => {
  let app: INestApplication;
  const env = { ...process.env };
  const as = (who: string | null) => {
    const api = request(app.getHttpServer());
    const wrap = (r: request.Test) => {
      r.set('x-api-token', API_TOKEN);
      if (who) r.set('Cookie', `rm_session=${t(who)}`);
      return r;
    };
    return {
      get: (url: string) => wrap(api.get(url)),
      post: (url: string, body: object = {}) => wrap(api.post(url)).send(body),
      put: (url: string, body: object = {}) => wrap(api.put(url)).send(body),
      patch: (url: string, body: object = {}) => wrap(api.patch(url)).send(body),
      delete: (url: string) => wrap(api.delete(url)),
    };
  };
  const REQ = '/admin/regulator-requests/00000000-0000-4000-8000-000000000001';

  beforeAll(async () => {
    process.env.MONITOR_API_TOKEN = API_TOKEN;
    delete process.env.DATABASE_URL;
    resetAppConfig();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AuthService).useValue(new FakeAuth())
      .overrideProvider(RegulatorRequestsService).useValue(fakeRequests)
      .overrideProvider(DirectoryService).useValue(fakeDirectory)
      .overrideProvider(SubscriptionsService).useValue(fakeSubscriptions)
      .overrideProvider(MonitorsAdminService).useValue(fakeMonitors)
      .overrideProvider(KeywordRulesService).useValue(fakeKeywords)
      .overrideProvider(TenantBrandingService).useValue(fakeBranding)
      .overrideProvider(RegulatorDiscoveryService).useValue(fakeDiscovery)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    process.env = env;
  });

  beforeEach(() => (calls.length = 0));

  it('needs a session for the directory (401 without one)', async () => {
    await as(null).get('/directory/regulators?q=japan').expect(401);
    await as('nobody').get('/directory/regulators?q=japan').expect(401);
    await as('tenant-viewer').get('/directory/regulators?q=japan').expect(200);
    expect(calls[0]).toEqual({ fn: 'search', args: [expect.objectContaining({ q: 'japan', page: 1, pageSize: 20 })] });
  });

  it('refuses suspended or removed users', async () => {
    await as('suspended').get('/directory/regulators').expect(403);
  });

  it('still needs the web app API token', async () => {
    await request(app.getHttpServer()).get('/directory/regulators').set('Cookie', `rm_session=${t('platform')}`).expect(401);
  });

  it('reads the session only from the cookie, not from the old header', async () => {
    await request(app.getHttpServer())
      .get('/directory/regulators')
      .set('x-api-token', API_TOKEN)
      .set('x-session-token', t('platform'))
      .expect(401);
  });

  it('keeps every admin request endpoint away from tenant users', async () => {
    for (const who of ['tenant-admin', 'tenant-viewer']) {
      await as(who).get('/admin/regulator-requests').expect(403);
      await as(who).get(REQ).expect(403);
      await as(who).post(`${REQ}/approve`, { regulatorKey: 'nigeria' }).expect(403);
      await as(who).post(`${REQ}/reject`, { reason: 'no' }).expect(403);
      await as(who).post(`${REQ}/mark-existing`, { regulatorKey: 'nigeria' }).expect(403);
      await as(who).post(`${REQ}/investigate`).expect(403);
      await as(who).post(`${REQ}/discover`).expect(403);
      await as(who).get('/admin/directory/regulators').expect(403);
    }
    expect(calls).toEqual([]);
  });

  it('lets a platform admin review requests, recording who did it', async () => {
    await as('platform').post(`${REQ}/approve`, { regulatorKey: 'nigeria' }).expect(200);
    expect(calls[0]).toEqual({ fn: 'approve', args: ['00000000-0000-4000-8000-000000000001', 'ops@platform.test', { regulatorKey: 'nigeria' }] });
    await as('platform').post(`${REQ}/reject`, { reason: 'Not a financial regulator' }).expect(200);
    await as('platform').post(`${REQ}/approve`, { nonsense: true }).expect(400);
  });

  it('takes the tenant from the session, never from the request body', async () => {
    await as('tenant-admin')
      .post('/me/regulator-requests', { countryIso2: 'jp', requestedName: 'Japan Financial Services Agency' })
      .expect(201);
    expect(calls[0].args[0]).toBe(tenantA.id);
    expect(calls[0].args[1]).toBe('admin@bank-a.test');
    // A body naming a tenant is rejected outright.
    await as('tenant-admin').post('/me/regulator-requests', { countryIso2: 'JP', requestedName: 'X Agency', tenantId: 'someone-else' }).expect(400);
  });

  it('lets only tenant admins request regulators or change subscriptions; viewers can read', async () => {
    await as('tenant-viewer').post('/me/regulator-requests', { countryIso2: 'JP', requestedName: 'Some Agency' }).expect(403);
    await as('tenant-viewer').post('/me/subscriptions', ghanaSubscription).expect(403);
    await as('tenant-viewer').get('/me/regulator-requests').expect(200);
    await as('tenant-viewer').get('/me/subscriptions').expect(200);
    await as('tenant-admin').post('/me/subscriptions', ghanaSubscription).expect(201);
    expect(calls.at(-1)).toEqual({
      fn: 'subscribe',
      args: [tenantA.id, 'admin@bank-a.test', expect.objectContaining({ regulatorKey: 'ghana', recipients: [expect.objectContaining({ email: 'compliance@bank-a.test', type: 'to' })] })],
    });
    // Recipients are required, with at least one TO.
    await as('tenant-admin').post('/me/subscriptions', { regulatorKey: 'ghana', audience: 'Group Compliance' }).expect(400);
    await as('tenant-admin')
      .post('/me/subscriptions', { ...ghanaSubscription, recipients: [{ email: 'cc@bank-a.test', type: 'cc' }] })
      .expect(400);
  });

  it('lets viewers read subscriptions and recipients, but only admins change them', async () => {
    const S = '/me/subscriptions/ghana';
    const writes = (who: string) => [
      as(who).patch(S, { active: false }),
      as(who).post(`${S}/recipients`, { email: 'new@bank-a.test' }),
      as(who).put(`${S}/recipients`, { recipients: [{ email: 'a@bank-a.test' }] }),
      as(who).patch(`${S}/recipients/${RCP}`, { type: 'cc' }),
      as(who).delete(`${S}/recipients/${RCP}`),
    ];
    for (const r of writes('tenant-viewer')) await r.expect(403);
    for (const r of writes('platform')) await r.expect(403);
    expect(calls).toEqual([]);

    await as('tenant-viewer').get(S).expect(200);
    await as('tenant-viewer').get(`${S}/recipients`).expect(200);
    expect(calls.map((c) => c.fn)).toEqual(['getSubscription', 'listRecipients']);
    expect(calls[1].args).toEqual([tenantA.id, 'ghana']);

    calls.length = 0;
    await as('tenant-admin').patch(S, { active: false }).expect(200);
    await as('tenant-admin').post(`${S}/recipients`, { email: 'New@Bank-A.test', type: 'cc' }).expect(201);
    await as('tenant-admin').put(`${S}/recipients`, { recipients: [{ email: 'a@bank-a.test' }] }).expect(200);
    await as('tenant-admin').patch(`${S}/recipients/${RCP}`, { type: 'cc' }).expect(200);
    await as('tenant-admin').delete(`${S}/recipients/${RCP}`).expect(200);
    expect(calls.map((c) => c.fn)).toEqual(['updateSubscription', 'addRecipient', 'replaceRecipients', 'updateRecipient', 'removeRecipient']);
    // Tenant and actor always from the session; email lower-cased; ids passed through.
    for (const c of calls) expect(c.args.slice(0, 3)).toEqual([tenantA.id, 'admin@bank-a.test', 'ghana']);
    expect(calls[1].args[3]).toEqual({ email: 'new@bank-a.test', type: 'cc' });
    expect(calls[3].args[3]).toBe(RCP);
  });

  it('validates subscription and recipient changes', async () => {
    const S = '/me/subscriptions/ghana';
    await as('tenant-admin').patch(S, {}).expect(400);
    await as('tenant-admin').patch(S, { tenantId: tenantA.id }).expect(400);
    await as('tenant-admin').patch(S, { recipients: [{ email: 'a@bank-a.test' }] }).expect(400);
    await as('tenant-admin').patch(S, { briefingLanguage: 'english' }).expect(400);
    await as('tenant-admin').post(`${S}/recipients`, { email: 'not-an-email' }).expect(400);
    await as('tenant-admin').post(`${S}/recipients`, { email: 'a@bank-a.test', type: 'bcc' }).expect(400);
    await as('tenant-admin').put(`${S}/recipients`, { recipients: [{ email: 'a@bank-a.test', type: 'cc' }] }).expect(400);
    await as('tenant-admin')
      .put(`${S}/recipients`, { recipients: [{ email: 'a@bank-a.test' }, { email: 'A@bank-a.test', type: 'cc' }] })
      .expect(400);
    await as('tenant-admin').patch(`${S}/recipients/${RCP}`, { email: 'b@bank-a.test' }).expect(400);
    await as('tenant-admin').delete(`${S}/recipients/not-a-guid`).expect(400);
    await as('tenant-admin').get('/me/subscriptions/Not A Key!').expect(400);
    expect(calls).toEqual([]);
  });

  it('keeps the monitoring admin tools away from bank users', async () => {
    const M = '/admin/monitors/ghana';
    for (const who of ['tenant-admin', 'tenant-viewer']) {
      await as(who).get('/admin/monitors').expect(403);
      await as(who).get(M).expect(403);
      await as(who).put(M, ghanaMonitor).expect(403);
      await as(who).delete(M).expect(403);
      await as(who).post(`${M}/dry-run`).expect(403);
      await as(who).get(`${M}/keywords`).expect(403);
      await as(who).get('/admin/keyword-rules').expect(403);
      await as(who).post('/admin/keyword-rules', { scope: 'global', kind: 'noise', keyword: 'x' }).expect(403);
    }
    await as(null).get('/admin/monitors').expect(401);
    expect(calls).toEqual([]);
  });

  it('lets a platform admin configure, test and tune monitoring, recording who did it', async () => {
    const M = '/admin/monitors/ghana';
    await as('platform').get('/admin/monitors').expect(200);
    await as('platform').put(M, ghanaMonitor).expect(200);
    expect(calls.at(-1)).toEqual({
      fn: 'monitors.save',
      args: ['ghana', expect.objectContaining({ settings: expect.objectContaining({ silentFirstRun: true, useGlobalKeywords: true }) }), 'ops@platform.test'],
    });
    await as('platform').post(`${M}/dry-run`).expect(200);
    expect(calls.at(-1)).toEqual({ fn: 'monitors.dryRun', args: ['ghana', { useAi: false, aiLimit: 10 }, 'ops@platform.test'] });
    await as('platform').delete(M).expect(204);
    await as('platform').post('/admin/keyword-rules', { scope: 'regulator', regulatorKey: 'ghana', kind: 'noise', keyword: 'Gold Coin' }).expect(201);
    expect(calls.at(-1)).toEqual({
      fn: 'rules.create',
      args: [expect.objectContaining({ keyword: 'gold coin', effect: 'add', match: 'contains' }), 'ops@platform.test'],
    });

    calls.length = 0;
    await as('platform').put(M, { source: { ...ghanaMonitor.source, listingLinkPattern: '([' } }).expect(400);
    await as('platform').put(M, { ...ghanaMonitor, settings: { flagColors: ['red'] } }).expect(400);
    await as('platform').post(`${M}/dry-run`, { useAi: true, aiLimit: 500 }).expect(400);
    await as('platform').post('/admin/keyword-rules', { scope: 'global', regulatorKey: 'ghana', kind: 'noise', keyword: 'x' }).expect(400);
    await as('platform').delete('/admin/keyword-rules/not-a-guid').expect(400);
    await as('platform').get(`${M}/keywords?tenantId=nope`).expect(400);
    expect(calls).toEqual([]);
  });

  it('lets a bank read its own keyword rules, and only its admins change them', async () => {
    await as('tenant-viewer').get('/me/keyword-rules').expect(200);
    expect(calls[0]).toEqual({ fn: 'rules.listForTenant', args: [tenantA.id] });
    await as('tenant-viewer').post('/me/keyword-rules', { kind: 'noise', keyword: 'x' }).expect(403);
    await as('tenant-viewer').delete(`/me/keyword-rules/${RCP}`).expect(403);
    await as('platform').get('/me/keyword-rules').expect(403);

    await as('tenant-admin').post('/me/keyword-rules', { kind: 'noise', keyword: 'Speech' }).expect(201);
    expect(calls.at(-1)).toEqual({
      fn: 'rules.createForTenant',
      args: [tenantA.id, 'admin@bank-a.test', expect.objectContaining({ kind: 'noise', keyword: 'speech' })],
    });
    await as('tenant-admin').delete(`/me/keyword-rules/${RCP}`).expect(204);
    expect(calls.at(-1)).toEqual({ fn: 'rules.removeForTenant', args: [tenantA.id, 'admin@bank-a.test', RCP] });

    calls.length = 0;
    await as('tenant-admin').post('/me/keyword-rules', { kind: 'require', keyword: 'x' }).expect(400);
    await as('tenant-admin').post('/me/keyword-rules', { kind: 'noise', keyword: 'x', tenantId: tenantA.id }).expect(400);
    await as('tenant-admin').post('/me/keyword-rules', { kind: 'noise', keyword: 'x', scope: 'global' }).expect(400);
    expect(calls).toEqual([]);
  });

  it('lets bank users read their branding, and only bank admins change it', async () => {
    const api = () => request(app.getHttpServer());
    const logo = (who: string, file: Buffer, type = 'image/png') =>
      api()
        .post('/tenant/branding/logo')
        .set('x-api-token', API_TOKEN)
        .set('Cookie', `rm_session=${t(who)}`)
        .attach('file', file, { filename: 'logo.png', contentType: type });

    await as(null).get('/tenant/branding').expect(401);
    await as('platform').get('/tenant/branding').expect(403);
    await as('tenant-viewer').put('/tenant/branding', { displayName: 'X' }).expect(403);
    await logo('tenant-viewer', PNG).expect(403);
    await logo('platform', PNG).expect(403);
    expect(calls).toEqual([]);

    await as('tenant-viewer').get('/tenant/branding').expect(200);
    expect(calls[0]).toEqual({ fn: 'branding.get', args: [tenantA.id] });

    await as('tenant-admin')
      .put('/tenant/branding', { displayName: 'Bank A', primaryColor: '#ff6600', logoUrl: 'https://cdn.example/logo.png' })
      .expect(200);
    expect(calls.at(-1)).toEqual({
      fn: 'branding.replace',
      args: [tenantA.id, 'admin@bank-a.test', { displayName: 'Bank A', primaryColor: '#FF6600', logoUrl: 'https://cdn.example/logo.png' }],
    });

    await logo('tenant-admin', PNG).expect(200);
    expect(calls.at(-1)).toEqual({
      fn: 'branding.uploadLogo',
      args: [tenantA.id, 'admin@bank-a.test', expect.objectContaining({ mimetype: 'image/png', size: PNG.length })],
    });
  });

  it('validates branding, and the old /admin branding routes are gone', async () => {
    const put = (body: object) => as('tenant-admin').put('/tenant/branding', body);
    await put({ tenantId: tenantA.id, displayName: 'X' }).expect(400);
    await put({ primaryColor: 'orange' }).expect(400);
    await put({ secondaryColor: '#FFF' }).expect(400);
    await put({ logoUrl: 'http://cdn.example/logo.png' }).expect(400);
    await put({ logoUrl: 'javascript:alert(1)' }).expect(400);
    await put({ footerText: 'x'.repeat(501) }).expect(400);
    await put({ subjectPrefix: 'x'.repeat(41) }).expect(400);

    const upload = (file: Buffer, type: string) =>
      request(app.getHttpServer())
        .post('/tenant/branding/logo')
        .set('x-api-token', API_TOKEN)
        .set('Cookie', `rm_session=${t('tenant-admin')}`)
        .attach('file', file, { filename: 'logo', contentType: type });
    await upload(Buffer.from('<svg onload="alert(1)"/>'), 'image/svg+xml').expect(400);
    await upload(Buffer.alloc(2 * 1024 * 1024 + 1, 1), 'image/png').expect(413);
    expect(calls).toEqual([]);

    await as('tenant-admin').post('/admin/branding', { tenantId: tenantA.id, displayName: 'X' }).expect(404);
    await as('tenant-admin').post('/admin/Logo').expect(404);
  });

  it('keeps platform admins (no tenant) out of tenant-only routes', async () => {
    await as('platform').get('/me/regulator-requests').expect(403);
    await as('platform').post('/me/subscriptions', ghanaSubscription).expect(403);
  });

  it('validates search filters', async () => {
    await as('tenant-viewer').get('/directory/regulators?category=astrology').expect(400);
    await as('tenant-viewer').get('/directory/regulators?pageSize=1000').expect(400);
  });
});
