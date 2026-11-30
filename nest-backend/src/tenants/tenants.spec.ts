import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import request from 'supertest';
import { AppModule } from '../app.module';
import { resetAppConfig } from '../config/app.config';
import { Db } from '../db/database';
import { describeIfDb, openTestDb, TEST_DATABASE_URL, wipe } from '../test-utils/db';

const TOKEN = 'tenant-test-token-0123456789abcdef0123';
const DIR_A = '11111111-aaaa-4aaa-8aaa-111111111111';
const DIR_B = '22222222-bbbb-4bbb-8bbb-222222222222';
const DIR_OTHER = '33333333-cccc-4ccc-8ccc-333333333333';

describeIfDb('Tenant administration and identity (needs TEST_DATABASE_URL)', () => {
  let app: INestApplication;
  let db: Db;
  let dir: string;
  const env = { ...process.env };

  const api = () => request(app.getHttpServer());
  const as = (r: request.Test) => r.set('x-api-token', TOKEN).set('x-actor', 'owner@platform.example');

  const onboard = (overrides: Record<string, unknown> = {}) =>
    as(api().post('/admin/tenants')).send({
      name: 'Acme Bank',
      slug: 'acme',
      directories: [{ entraTenantId: DIR_A, label: 'Acme HQ' }],
      regulators: ['ghana', 'kenya'],
      admins: [{ email: 'Admin@Acme.example', displayName: 'Ada Admin' }],
      ...overrides,
    });

  beforeAll(async () => {
    db = await openTestDb();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenants-'));
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.MONITOR_API_TOKEN = TOKEN;
    process.env.STATE_DIR = dir;
    resetAppConfig();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  beforeEach(() => wipe(db));

  afterAll(async () => {
    await app.close();
    await db.destroy();
    process.env = env;
    resetAppConfig();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('needs the API token', async () => {
    await api().get('/admin/tenants').expect(401);
    await api().get(`/identity?email=a@b.co&tid=${DIR_A}`).expect(401);
  });

  it('onboards a tenant with directories, regulators and an admin, and audits it', async () => {
    const res = await onboard().expect(201);
    expect(res.body).toMatchObject({
      name: 'Acme Bank',
      slug: 'acme',
      status: 'active',
      regulators: ['ghana', 'kenya'],
      adminCount: 1,
      directories: [{ entraTenantId: DIR_A, label: 'Acme HQ' }],
      users: [{ email: 'admin@acme.example', role: 'admin', displayName: 'Ada Admin' }],
    });
    const list = await as(api().get('/admin/tenants')).expect(200);
    expect(list.body).toHaveLength(1);
    const audit = await as(api().get('/admin/audit')).expect(200);
    expect(audit.body[0]).toMatchObject({ actor: 'owner@platform.example', action: 'tenant.created', tenantName: 'Acme Bank' });
  });

  it('validates onboarding input', async () => {
    await onboard({ slug: 'Bad Slug!' }).expect(400);
    await onboard({ regulators: ['atlantis'] }).expect(400);
    await onboard({ directories: [{ entraTenantId: 'not-a-guid' }] }).expect(400);
    await onboard({ admins: [] }).expect(400);
    await as(api().post('/admin/tenants')).set('x-actor', '').send({}).expect(400);
  });

  it('rejects a duplicate slug or an Entra directory already in use', async () => {
    await onboard().expect(201);
    await onboard({ directories: [{ entraTenantId: DIR_B }] }).expect(409);
    await onboard({ slug: 'acme-2' }).expect(409);
  });

  it('resolves identity only for the right directory and email', async () => {
    await onboard().expect(201);
    const ok = await as(api().get(`/identity?email=ADMIN@acme.example&tid=${DIR_A}`)).expect(200);
    expect(ok.body).toMatchObject({
      tenant: { slug: 'acme', status: 'active' },
      user: { email: 'admin@acme.example', role: 'admin' },
      regulators: ['ghana', 'kenya'],
    });
    // Same email from another directory: no access.
    await as(api().get(`/identity?email=admin@acme.example&tid=${DIR_OTHER}`)).expect(404);
    // Right directory, unknown person: no access.
    await as(api().get(`/identity?email=stranger@acme.example&tid=${DIR_A}`)).expect(404);
    await as(api().get('/identity?email=nope&tid=x')).expect(400);
  });

  it('manages users, directories, regulators and status', async () => {
    const t = (await onboard().expect(201)).body as { id: string; users: Array<{ id: string }> };
    const adminId = t.users[0].id;

    let res = await as(api().post(`/admin/tenants/${t.id}/users`)).send({ email: 'viewer@acme.example', role: 'viewer' }).expect(201);
    expect(res.body.userCount).toBe(2);
    await as(api().post(`/admin/tenants/${t.id}/users`)).send({ email: 'viewer@acme.example', role: 'viewer' }).expect(409);

    // The last admin cannot be demoted or removed.
    await as(api().patch(`/admin/tenants/${t.id}/users/${adminId}`)).send({ role: 'viewer' }).expect(409);
    await as(api().delete(`/admin/tenants/${t.id}/users/${adminId}`)).expect(409);

    res = await as(api().post(`/admin/tenants/${t.id}/directories`)).send({ entraTenantId: DIR_B }).expect(201);
    expect(res.body.directoryCount).toBe(2);
    const dirB = (res.body.directories as Array<{ id: string; entraTenantId: string }>).find((d) => d.entraTenantId === DIR_B);
    await as(api().delete(`/admin/tenants/${t.id}/directories/${dirB?.id}`)).expect(200);

    res = await as(api().put(`/admin/tenants/${t.id}/regulators`)).send({ regulators: ['uk', 'uk', 'zambia'] }).expect(200);
    expect(res.body.regulators).toEqual(['uk', 'zambia']);

    res = await as(api().patch(`/admin/tenants/${t.id}`)).send({ status: 'suspended' }).expect(200);
    expect(res.body.status).toBe('suspended');
    const who = await as(api().get(`/identity?email=admin@acme.example&tid=${DIR_A}`)).expect(200);
    expect(who.body.tenant.status).toBe('suspended');

    await as(api().get('/admin/tenants/00000000-0000-4000-8000-000000000000')).expect(404);
  });
});
