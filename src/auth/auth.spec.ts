import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';
import { AppModule } from '../app.module';
import { resetAppConfig } from '../config/app.config';
import { Db } from '../db/database';
import { describeIfDb, openTestDb, sessionCookieOf, TEST_DATABASE_URL, wipe } from '../test-utils/db';
import { AuthService } from './auth.service';
import { LinkForEmail, MagicLinkMailer } from './magic-link.mailer';

const TOKEN = 'auth-test-token-0123456789abcdef012345';

/** Captures links instead of emailing them. */
class FakeMailer {
  sent: Array<{ to: string; links: LinkForEmail[] }> = [];
  async send(to: string, links: LinkForEmail[]) {
    this.sent.push({ to, links });
  }
  async sendInvitation() {}
  lastToken(): string {
    const url = new URL(this.sent[this.sent.length - 1].links[0].url);
    return url.searchParams.get('token') ?? '';
  }
}

describeIfDb('Magic-link sign-in (needs TEST_DATABASE_URL)', () => {
  let app: INestApplication;
  let db: Db;
  let dir: string;
  const mailer = new FakeMailer();
  const env = { ...process.env };

  const api = () => request(app.getHttpServer());
  const as = (r: request.Test) => r.set('x-api-token', TOKEN);
  const askLink = (email: string, kind: 'platform' | 'tenant') =>
    as(api().post('/auth/magic-link')).send({ email, kind }).expect(202);
  const signIn = async (email: string, kind: 'platform' | 'tenant') => {
    await askLink(email, kind);
    const res = await as(api().post('/auth/verify')).send({ token: mailer.lastToken() }).expect(200);
    return sessionCookieOf(res);
  };
  const whoIs = (cookie: string) => as(api().get('/auth/session')).set('Cookie', cookie);

  beforeAll(async () => {
    db = await openTestDb();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-'));
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.MONITOR_API_TOKEN = TOKEN;
    process.env.STATE_DIR = dir;
    process.env.PLATFORM_ADMIN_EMAILS = 'Owner@Platform.example';
    // The per-IP HTTP limit is tested in api.spec; here it would cut the suite short.
    process.env.AUTH_RATE_LIMIT_PER_MINUTE = '1000';
    process.env.WEB_APP_URL = 'http://web.test';
    process.env.JWT_SECRET = 'auth-test-jwt-secret-0123456789abcdef0123456789';
    resetAppConfig();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MagicLinkMailer)
      .useValue(mailer)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  beforeEach(async () => {
    mailer.sent = [];
    app.get(AuthService).resetRateLimits();
    await wipe(db);
    const owner = await app.get(AuthService).issueSession('owner@platform.example', 'platform', null);
    await as(api().post('/admin/tenants'))
      .set('Cookie', `rm_session=${owner.token}`)
      .send({ name: 'Acme Bank', slug: 'acme', adminEmail: 'admin@acme.example' })
      .expect(201);
    // These tests are about magic links, so treat the invitation as accepted.
    await db.tenantUser.updateMany({ data: { status: 'active', activatedAt: new Date() } });
  });

  it('sends no sign-in link to a user who has not accepted their invitation', async () => {
    await db.tenantUser.updateMany({ data: { status: 'invited' } });
    await askLink('admin@acme.example', 'tenant');
    expect(mailer.sent).toHaveLength(0);
  });

  afterAll(async () => {
    await app.close();
    await db.$disconnect();
    process.env = env;
    resetAppConfig();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('needs the API token', async () => {
    await api().post('/auth/magic-link').send({ email: 'a@b.co', kind: 'tenant' }).expect(401);
  });

  it('emails a tenant user a link that signs them in to their tenant', async () => {
    const session = await signIn('ADMIN@acme.example', 'tenant');
    expect(mailer.sent[0].links[0].url).toMatch(/^http:\/\/web\.test\/signin\/verify\?token=/);
    const who = await whoIs(session).expect(200);
    expect(who.body).toMatchObject({
      status: 'ok',
      kind: 'tenant',
      viewer: { email: 'admin@acme.example', role: 'admin', canRun: true, tenant: { slug: 'acme' }, regulators: [] },
    });
  });

  it('signs a listed email in as platform admin only through the platform screen', async () => {
    const session = await signIn('owner@platform.example', 'platform');
    expect(mailer.sent[0].links[0].url).toContain('as=admin');
    const who = await whoIs(session).expect(200);
    expect(who.body.viewer).toMatchObject({ role: 'platform_admin', regulators: 'all' });

    mailer.sent = [];
    await askLink('admin@acme.example', 'platform');
    await askLink('owner@platform.example', 'tenant');
    expect(mailer.sent).toHaveLength(0);
  });

  it('sends nothing to unknown addresses, with the same answer', async () => {
    await askLink('stranger@acme.example', 'tenant');
    expect(mailer.sent).toHaveLength(0);
  });

  it('accepts each link once', async () => {
    await askLink('admin@acme.example', 'tenant');
    const token = mailer.lastToken();
    await as(api().post('/auth/verify')).send({ token }).expect(200);
    await as(api().post('/auth/verify')).send({ token }).expect(401);
    await as(api().post('/auth/verify')).send({ token: 'x'.repeat(43) }).expect(401);
  });

  it('sets the session only as an HttpOnly cookie holding a JWT', async () => {
    await askLink('admin@acme.example', 'tenant');
    const res = await as(api().post('/auth/verify')).send({ token: mailer.lastToken() }).expect(200);
    expect(res.body).not.toHaveProperty('sessionToken');
    const setCookie = String(res.headers['set-cookie']);
    expect(setCookie).toMatch(/^rm_session=[\w-]+\.[\w-]+\.[\w-]+;/);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    expect(setCookie).toMatch(/Secure/);
    // Nothing about the session or the link is stored except the used link id.
    expect(await db.consumedToken.count()).toBe(1);
  });

  it('refuses a session cookie that is forged or signed for another purpose', async () => {
    await whoIs('rm_session=not-a-jwt').expect(401);
    await askLink('admin@acme.example', 'tenant');
    // A magic-link JWT is not a session.
    await whoIs(`rm_session=${mailer.lastToken()}`).expect(401);
  });

  it('re-checks access on every request and clears the cookie on logout', async () => {
    const cookie = await signIn('admin@acme.example', 'tenant');
    const tenant = await db.tenant.findUniqueOrThrow({ where: { slug: 'acme' } });
    await db.tenant.update({ where: { id: tenant.id }, data: { status: 'suspended' } });
    expect((await whoIs(cookie).expect(200)).body).toMatchObject({ status: 'denied', reason: 'suspended' });

    const out = await as(api().post('/auth/logout')).set('Cookie', cookie).expect(204);
    expect(String(out.headers['set-cookie'])).toMatch(/^rm_session=;.*Expires=Thu, 01 Jan 1970/);
    await whoIs('').expect(401);
  });

  it('limits how many links one address can ask for', async () => {
    for (let i = 0; i < 7; i++) await askLink('admin@acme.example', 'tenant');
    expect(mailer.sent).toHaveLength(5);
  });
});
