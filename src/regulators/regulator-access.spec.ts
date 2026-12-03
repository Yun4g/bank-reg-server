import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { SessionResult, Viewer } from '../auth/auth.types';
import { resetAppConfig } from '../config/app.config';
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
const fakeDirectory = {
  search: record('search'), get: record('get'), countries: record('countries'),
  listSubscriptions: record('listSubscriptions'), subscribe: record('subscribe'), unsubscribe: record('unsubscribe'),
};
const fakeDiscovery = { discover: record('discover') };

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
    await as('tenant-viewer').post('/me/subscriptions', { regulatorKey: 'ghana' }).expect(403);
    await as('tenant-viewer').get('/me/regulator-requests').expect(200);
    await as('tenant-viewer').get('/me/subscriptions').expect(200);
    await as('tenant-admin').post('/me/subscriptions', { regulatorKey: 'ghana' }).expect(201);
  });

  it('keeps platform admins (no tenant) out of tenant-only routes', async () => {
    await as('platform').get('/me/regulator-requests').expect(403);
    await as('platform').post('/me/subscriptions', { regulatorKey: 'ghana' }).expect(403);
  });

  it('validates search filters', async () => {
    await as('tenant-viewer').get('/directory/regulators?category=astrology').expect(400);
    await as('tenant-viewer').get('/directory/regulators?pageSize=1000').expect(400);
  });
});
