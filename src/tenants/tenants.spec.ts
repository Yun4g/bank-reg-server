import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';
import { AppModule } from '../app.module';
import { AuthService } from '../auth/auth.service';
import { MagicLinkMailer } from '../auth/magic-link.mailer';
import { resetAppConfig } from '../config/app.config';
import { Db } from '../db/database';
import { describeIfDb, openTestDb, sessionCookieOf, TEST_DATABASE_URL, wipe } from '../test-utils/db';

const TOKEN = 'tenant-test-token-0123456789abcdef0123';
const SECRET = 'tenant-test-jwt-secret-0123456789abcdef0123456789';

/** Captures invitations instead of emailing them. */
class FakeMailer {
  invites: Array<{ to: string; tenantName: string; url: string }> = [];
  async send() {}
  async sendInvitation(to: string, tenantName: string, url: string) {
    this.invites.push({ to, tenantName, url });
  }
  lastToken(): string {
    return new URL(this.invites[this.invites.length - 1].url).searchParams.get('token') ?? '';
  }
}

describeIfDb('Tenant administration (needs TEST_DATABASE_URL)', () => {
  let app: INestApplication;
  let db: Db;
  let dir: string;
  const mailer = new FakeMailer();
  const env = { ...process.env };

  const api = () => request(app.getHttpServer());
  let adminCookie = '';
  /** As the signed-in platform admin owner@platform.example. */
  const as = (r: request.Test) => r.set('x-api-token', TOKEN).set('Cookie', adminCookie);

  const onboard = (overrides: Record<string, unknown> = {}) =>
    as(api().post('/admin/tenants')).send({
      name: 'Acme Bank',
      slug: 'acme',
      adminEmail: 'Admin@Acme.example',
      adminDisplayName: 'Ada Admin',
      ...overrides,
    });

  beforeAll(async () => {
    db = await openTestDb();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenants-'));
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.MONITOR_API_TOKEN = TOKEN;
    process.env.STATE_DIR = dir;
    process.env.WEB_APP_URL = 'http://web.test';
    process.env.JWT_SECRET = SECRET;
    process.env.PLATFORM_ADMIN_EMAILS = 'owner@platform.example';
    process.env.AUTH_RATE_LIMIT_PER_MINUTE = '1000';
    resetAppConfig();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MagicLinkMailer)
      .useValue(mailer)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    adminCookie = `rm_session=${(await app.get(AuthService).issueSession('owner@platform.example', 'platform', null)).token}`;
  });

  beforeEach(async () => {
    mailer.invites = [];
    await wipe(db);
  });

  afterAll(async () => {
    await app.close();
    await db.$disconnect();
    process.env = env;
    resetAppConfig();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('needs the API token', async () => {
    await api().get('/admin/tenants').expect(401);
  });

  it('needs a platform-admin session, not just the API token', async () => {
    await api().get('/admin/tenants').set('x-api-token', TOKEN).expect(401);
    await api().get('/admin/audit').set('x-api-token', TOKEN).set('x-actor', 'owner@platform.example').expect(401);
  });

  it('records the signed-in admin as the actor, ignoring any x-actor header', async () => {
    await onboard().set('x-actor', 'someone-else@evil.example').expect(201);
    const audit = await as(api().get('/admin/audit')).expect(200);
    const actors = new Set(audit.body.map((a: { actor: string }) => a.actor));
    expect(actors).toEqual(new Set(['owner@platform.example']));
  });

  it('provisions a tenant with an invited admin, emails the invitation, and audits it', async () => {
    const res = await onboard().expect(201);
    expect(res.body).toMatchObject({
      name: 'Acme Bank',
      slug: 'acme',
      status: 'active',
      regulators: [],
      adminCount: 1,
      users: [{ email: 'admin@acme.example', role: 'admin', displayName: 'Ada Admin', status: 'invited', activatedAt: null }],
    });
    expect(mailer.invites).toHaveLength(1);
    expect(mailer.invites[0]).toMatchObject({ to: 'admin@acme.example', tenantName: 'Acme Bank' });
    expect(mailer.invites[0].url).toMatch(/^http:\/\/web\.test\/onboarding\/accept\?token=/);

    // A signed JWT; nothing about it is stored.
    expect(mailer.lastToken().split('.')).toHaveLength(3);
    expect(await db.consumedToken.count()).toBe(0);

    const audit = await as(api().get('/admin/audit')).expect(200);
    expect(audit.body.map((a: { action: string }) => a.action)).toEqual(expect.arrayContaining(['tenant.created', 'user.invited']));
  });

  it('validates provisioning input', async () => {
    await onboard({ slug: 'Bad Slug!' }).expect(400);
    await onboard({ adminEmail: 'not-an-email' }).expect(400);
    // The organisation profile is the tenant admin's job, not the platform admin's.
    await onboard({ legalName: 'Acme Holdings Plc' }).expect(400);
    await as(api().post('/admin/tenants')).send({}).expect(400);
  });

  it('rejects a duplicate slug', async () => {
    await onboard().expect(201);
    await onboard({ name: 'Acme Two' }).expect(409);
  });

  it('previews, then accepts an invitation once, activating only the invited user', async () => {
    await onboard().expect(201);
    const token = mailer.lastToken();

    const preview = await as(api().post('/auth/invitations/preview')).send({ token }).expect(200);
    expect(preview.body).toMatchObject({ email: 'admin@acme.example', role: 'admin', tenant: { name: 'Acme Bank', slug: 'acme' } });
    // Previewing does not activate anyone.
    expect((await db.tenantUser.findFirstOrThrow({ where: { email: 'admin@acme.example' } })).status).toBe('invited');

    // An invitation token is not a sign-in link.
    await as(api().post('/auth/verify')).send({ token }).expect(401);

    const accepted = await as(api().post('/auth/invitations/accept')).send({ token, displayName: 'Ada A.' }).expect(200);
    expect(accepted.body.kind).toBe('tenant');
    await as(api().post('/auth/invitations/accept')).send({ token }).expect(401);
    await as(api().post('/auth/invitations/preview')).send({ token }).expect(401);

    expect(accepted.body).not.toHaveProperty('sessionToken');
    const who = await as(api().get('/auth/session')).set('Cookie', sessionCookieOf(accepted)).expect(200);
    expect(who.body).toMatchObject({ status: 'ok', viewer: { email: 'admin@acme.example', role: 'admin', name: 'Ada A.' } });
    const user = await db.tenantUser.findFirstOrThrow({ where: { email: 'admin@acme.example' } });
    expect(user.status).toBe('active');
    expect(user.activatedAt).not.toBeNull();
  });

  it('refuses tampered, wrongly signed, wrong-audience and expired tokens; a resend replaces the old link', async () => {
    const t = (await onboard().expect(201)).body as { id: string; users: Array<{ id: string }> };
    const first = mailer.lastToken();
    const claims = { sub: t.users[0].id, tid: t.id, email: 'admin@acme.example' };
    const accept = (token: string) => as(api().post('/auth/invitations/accept')).send({ token });

    // Tampered payload, other key, other audience, expired.
    const [h, , s] = first.split('.');
    const forged = Buffer.from(JSON.stringify({ ...claims, ver: 1, aud: 'invitation', iss: 'regulatory-monitor' })).toString('base64url');
    await accept(`${h}.${forged}.${s}`).expect(401);
    const jwt = new JwtService();
    const sign = (secret: string, opts: Record<string, unknown>) =>
      jwt.sign({ ...claims, ver: 1 }, { secret, algorithm: 'HS256', issuer: 'regulatory-monitor', ...opts });
    await accept(sign('another-secret-0123456789abcdef0123456789', { audience: 'invitation', expiresIn: 60 })).expect(401);
    await accept(sign(SECRET, { audience: 'session', expiresIn: 60 })).expect(401);
    await accept(sign(SECRET, { audience: 'invitation', expiresIn: -10 })).expect(401);

    // A resend moves invited_at, so the first link no longer matches.
    await as(api().post(`/admin/tenants/${t.id}/users/${t.users[0].id}/invitation`)).expect(201);
    const second = mailer.lastToken();
    await accept(first).expect(401);
    await accept(second).expect(200);
    await as(api().post(`/admin/tenants/${t.id}/users/${t.users[0].id}/invitation`)).expect(409);
  });

  it('lets the tenant admin complete the profile of their own tenant only', async () => {
    await db.country.create({ data: { iso2: 'NG', iso3: 'NGA', name: 'Nigeria' } });
    await onboard().expect(201);
    const accepted = await as(api().post('/auth/invitations/accept')).send({ token: mailer.lastToken() }).expect(200);
    const me = (r: request.Test) => as(r).set('Cookie', sessionCookieOf(accepted));

    let res = await me(api().get('/tenant/profile')).expect(200);
    expect(res.body).toMatchObject({ name: 'Acme Bank', legalName: null, profileComplete: false });
    expect(res.body.missing).toEqual(['legalName', 'hqCountryCode', 'businessContext', 'defaultAudience']);

    // No tenant id is accepted from the browser.
    await me(api().patch('/tenant/profile')).send({ tenantId: '00000000-0000-4000-8000-000000000000' }).expect(400);
    await me(api().patch('/tenant/profile')).send({ hqCountryCode: 'ZZ' }).expect(400);
    await me(api().patch('/tenant/profile')).send({}).expect(400);

    res = await me(api().patch('/tenant/profile'))
      .send({
        legalName: 'Acme Holdings Plc',
        hqCountryCode: 'ng',
        businessContext: 'Tier-1 commercial bank.',
        defaultAudience: 'Group Compliance',
      })
      .expect(200);
    expect(res.body).toMatchObject({ legalName: 'Acme Holdings Plc', hqCountryCode: 'NG', profileComplete: true, missing: [] });

    await api().get('/tenant/profile').set('x-api-token', TOKEN).expect(401);
  });

  it('manages users, regulators and status', async () => {
    const t = (await onboard().expect(201)).body as { id: string; users: Array<{ id: string }> };
    const adminId = t.users[0].id;

    let res = await as(api().post(`/admin/tenants/${t.id}/users`)).send({ email: 'viewer@acme.example', role: 'viewer' }).expect(201);
    expect(res.body.userCount).toBe(2);
    expect(mailer.invites.map((i) => i.to)).toContain('viewer@acme.example');
    await as(api().post(`/admin/tenants/${t.id}/users`)).send({ email: 'viewer@acme.example', role: 'viewer' }).expect(409);

    // The last admin cannot be demoted or removed.
    await as(api().patch(`/admin/tenants/${t.id}/users/${adminId}`)).send({ role: 'viewer' }).expect(409);
    await as(api().delete(`/admin/tenants/${t.id}/users/${adminId}`)).expect(409);

    // Only regulators in the directory can be assigned; the wiped database has none.
    await db.country.createMany({
      data: [
        { iso2: 'GB', iso3: 'GBR', name: 'United Kingdom' },
        { iso2: 'ZM', iso3: 'ZMB', name: 'Zambia' },
      ],
      skipDuplicates: true,
    });
    await db.regulator.createMany({
      data: [
        { key: 'uk', name: 'Bank of England', category: 'central_bank', countryIso2: 'GB' },
        { key: 'zambia', name: 'Bank of Zambia', category: 'central_bank', countryIso2: 'ZM' },
      ],
    });
    await as(api().put(`/admin/tenants/${t.id}/regulators`)).send({ regulators: ['uk', 'nowhere'] }).expect(400);
    res = await as(api().put(`/admin/tenants/${t.id}/regulators`)).send({ regulators: ['uk', 'uk', 'zambia'] }).expect(200);
    expect(res.body.regulators).toEqual(['uk', 'zambia']);

    res = await as(api().patch(`/admin/tenants/${t.id}`)).send({ status: 'suspended' }).expect(200);
    expect(res.body.status).toBe('suspended');

    await as(api().get('/admin/tenants/00000000-0000-4000-8000-000000000000')).expect(404);
  });
});
