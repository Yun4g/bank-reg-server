import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Transaction } from 'kysely';
import { DB, Db } from '../db/database';
import { Database } from '../db/schema';
import {
  AddDirectoryInput,
  AddUserInput,
  AuditEntry,
  CreateTenantInput,
  Identity,
  TenantDetail,
  TenantSummary,
  UpdateTenantInput,
  UpdateUserInput,
} from './tenant.types';

const iso = (d: Date | string) => (d instanceof Date ? d : new Date(d)).toISOString();

/** Postgres unique-violation -> a 409 that says what clashed. */
function conflictFrom(e: unknown): never {
  const err = e as { code?: string; constraint?: string };
  if (err?.code === '23505') {
    const c = err.constraint ?? '';
    if (c.includes('slug')) throw new ConflictException('A tenant with this slug already exists.');
    if (c.includes('entra_tenant_id')) {
      throw new ConflictException('That Entra directory is already registered to a tenant.');
    }
    if (c.includes('tenant_users')) throw new ConflictException('That user is already in this tenant.');
    throw new ConflictException('That value already exists.');
  }
  throw e;
}

/**
 * Tenants (customer organisations), their Entra directories, users and
 * regulator subscriptions. Every change is written to the audit log in the
 * same transaction, with the acting person's email.
 */
@Injectable()
export class TenantsService {
  constructor(@Inject(DB) private readonly maybeDb: Db | null) {}

  private get db(): Db {
    if (!this.maybeDb) throw new ServiceUnavailableException('DATABASE_URL is not configured.');
    return this.maybeDb;
  }

  private audit(trx: Transaction<Database>, actor: string, action: string, tenantId: string | null, details: object) {
    return trx
      .insertInto('audit_log')
      .values({ actor, action, tenant_id: tenantId, details: JSON.stringify(details) })
      .execute();
  }

  async list(): Promise<TenantSummary[]> {
    const tenants = await this.db.selectFrom('tenants').selectAll().orderBy('name').execute();
    if (!tenants.length) return [];
    const ids = tenants.map((t) => t.id);
    const [regs, users, dirs] = await Promise.all([
      this.db.selectFrom('tenant_regulators').select(['tenant_id', 'regulator_key']).where('tenant_id', 'in', ids).execute(),
      this.db.selectFrom('tenant_users').select(['tenant_id', 'role']).where('tenant_id', 'in', ids).execute(),
      this.db.selectFrom('tenant_directories').select('tenant_id').where('tenant_id', 'in', ids).execute(),
    ]);
    return tenants.map((t) => ({
      id: t.id,
      slug: t.slug,
      name: t.name,
      status: t.status,
      createdAt: iso(t.created_at),
      updatedAt: iso(t.updated_at),
      regulators: regs.filter((r) => r.tenant_id === t.id).map((r) => r.regulator_key).sort(),
      userCount: users.filter((u) => u.tenant_id === t.id).length,
      adminCount: users.filter((u) => u.tenant_id === t.id && u.role === 'admin').length,
      directoryCount: dirs.filter((d) => d.tenant_id === t.id).length,
    }));
  }

  async get(id: string): Promise<TenantDetail> {
    const t = await this.db.selectFrom('tenants').selectAll().where('id', '=', id).executeTakeFirst();
    if (!t) throw new NotFoundException('Tenant not found.');
    const [regs, users, dirs] = await Promise.all([
      this.db.selectFrom('tenant_regulators').select('regulator_key').where('tenant_id', '=', id).execute(),
      this.db.selectFrom('tenant_users').selectAll().where('tenant_id', '=', id).orderBy('email').execute(),
      this.db.selectFrom('tenant_directories').selectAll().where('tenant_id', '=', id).orderBy('created_at').execute(),
    ]);
    return {
      id: t.id,
      slug: t.slug,
      name: t.name,
      status: t.status,
      createdAt: iso(t.created_at),
      updatedAt: iso(t.updated_at),
      regulators: regs.map((r) => r.regulator_key).sort(),
      userCount: users.length,
      adminCount: users.filter((u) => u.role === 'admin').length,
      directoryCount: dirs.length,
      directories: dirs.map((d) => ({ id: d.id, entraTenantId: d.entra_tenant_id, label: d.label, createdAt: iso(d.created_at) })),
      users: users.map((u) => ({
        id: u.id,
        email: u.email,
        role: u.role,
        displayName: u.display_name,
        createdAt: iso(u.created_at),
      })),
    };
  }

  /** Onboard a tenant in one transaction: tenant, directories, regulators, first admins. */
  async create(input: CreateTenantInput, actor: string): Promise<TenantDetail> {
    let id: string;
    try {
      id = await this.db.transaction().execute(async (trx) => {
        const t = await trx
          .insertInto('tenants')
          .values({ name: input.name, slug: input.slug })
          .returning('id')
          .executeTakeFirstOrThrow();
        await trx
          .insertInto('tenant_directories')
          .values(input.directories.map((d) => ({ tenant_id: t.id, entra_tenant_id: d.entraTenantId, label: d.label ?? null })))
          .execute();
        await trx
          .insertInto('tenant_regulators')
          .values([...new Set(input.regulators)].map((k) => ({ tenant_id: t.id, regulator_key: k })))
          .execute();
        const admins = [...new Map(input.admins.map((a) => [a.email, a])).values()];
        await trx
          .insertInto('tenant_users')
          .values(admins.map((a) => ({ tenant_id: t.id, email: a.email, role: 'admin' as const, display_name: a.displayName ?? null })))
          .execute();
        await this.audit(trx, actor, 'tenant.created', t.id, {
          name: input.name,
          slug: input.slug,
          directories: input.directories.map((d) => d.entraTenantId),
          regulators: input.regulators,
          admins: admins.map((a) => a.email),
        });
        return t.id;
      });
    } catch (e) {
      conflictFrom(e);
    }
    return this.get(id);
  }

  async update(id: string, input: UpdateTenantInput, actor: string): Promise<TenantDetail> {
    await this.db.transaction().execute(async (trx) => {
      const res = await trx
        .updateTable('tenants')
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .executeTakeFirst();
      if (!res.numUpdatedRows) throw new NotFoundException('Tenant not found.');
      await this.audit(trx, actor, input.status ? `tenant.${input.status === 'active' ? 'activated' : 'suspended'}` : 'tenant.updated', id, input);
    });
    return this.get(id);
  }

  async setRegulators(id: string, regulators: string[], actor: string): Promise<TenantDetail> {
    await this.requireTenant(id);
    const keys = [...new Set(regulators)];
    await this.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('tenant_regulators').where('tenant_id', '=', id).execute();
      if (keys.length) {
        await trx.insertInto('tenant_regulators').values(keys.map((k) => ({ tenant_id: id, regulator_key: k }))).execute();
      }
      await this.audit(trx, actor, 'tenant.regulators_set', id, { regulators: keys });
    });
    return this.get(id);
  }

  async addDirectory(id: string, input: AddDirectoryInput, actor: string): Promise<TenantDetail> {
    await this.requireTenant(id);
    try {
      await this.db.transaction().execute(async (trx) => {
        await trx
          .insertInto('tenant_directories')
          .values({ tenant_id: id, entra_tenant_id: input.entraTenantId, label: input.label ?? null })
          .execute();
        await this.audit(trx, actor, 'directory.added', id, input);
      });
    } catch (e) {
      conflictFrom(e);
    }
    return this.get(id);
  }

  async removeDirectory(id: string, directoryId: string, actor: string): Promise<TenantDetail> {
    await this.db.transaction().execute(async (trx) => {
      const row = await trx
        .deleteFrom('tenant_directories')
        .where('id', '=', directoryId)
        .where('tenant_id', '=', id)
        .returning('entra_tenant_id')
        .executeTakeFirst();
      if (!row) throw new NotFoundException('Directory not found.');
      await this.audit(trx, actor, 'directory.removed', id, { entraTenantId: row.entra_tenant_id });
    });
    return this.get(id);
  }

  async addUser(id: string, input: AddUserInput, actor: string): Promise<TenantDetail> {
    await this.requireTenant(id);
    try {
      await this.db.transaction().execute(async (trx) => {
        await trx
          .insertInto('tenant_users')
          .values({ tenant_id: id, email: input.email, role: input.role, display_name: input.displayName ?? null })
          .execute();
        await this.audit(trx, actor, 'user.added', id, { email: input.email, role: input.role });
      });
    } catch (e) {
      conflictFrom(e);
    }
    return this.get(id);
  }

  async updateUser(id: string, userId: string, input: UpdateUserInput, actor: string): Promise<TenantDetail> {
    await this.db.transaction().execute(async (trx) => {
      const user = await trx.selectFrom('tenant_users').selectAll().where('id', '=', userId).where('tenant_id', '=', id).executeTakeFirst();
      if (!user) throw new NotFoundException('User not found.');
      if (user.role === 'admin' && input.role === 'viewer') await this.assertNotLastAdmin(trx, id);
      await trx
        .updateTable('tenant_users')
        .set({
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.displayName !== undefined ? { display_name: input.displayName } : {}),
        })
        .where('id', '=', userId)
        .execute();
      await this.audit(trx, actor, 'user.updated', id, { email: user.email, ...input });
    });
    return this.get(id);
  }

  async removeUser(id: string, userId: string, actor: string): Promise<TenantDetail> {
    await this.db.transaction().execute(async (trx) => {
      const user = await trx.selectFrom('tenant_users').selectAll().where('id', '=', userId).where('tenant_id', '=', id).executeTakeFirst();
      if (!user) throw new NotFoundException('User not found.');
      if (user.role === 'admin') await this.assertNotLastAdmin(trx, id);
      await trx.deleteFrom('tenant_users').where('id', '=', userId).execute();
      await this.audit(trx, actor, 'user.removed', id, { email: user.email });
    });
    return this.get(id);
  }

  async auditLog(limit: number, tenantId?: string): Promise<AuditEntry[]> {
    let q = this.db
      .selectFrom('audit_log')
      .leftJoin('tenants', 'tenants.id', 'audit_log.tenant_id')
      .select([
        'audit_log.id',
        'audit_log.actor',
        'audit_log.action',
        'audit_log.tenant_id',
        'audit_log.details',
        'audit_log.created_at',
        'tenants.name as tenant_name',
      ])
      .orderBy('audit_log.created_at', 'desc')
      .limit(limit);
    if (tenantId) q = q.where('audit_log.tenant_id', '=', tenantId);
    return (await q.execute()).map((r) => ({
      id: r.id,
      actor: r.actor,
      action: r.action,
      tenantId: r.tenant_id,
      tenantName: r.tenant_name,
      details: r.details,
      createdAt: iso(r.created_at),
    }));
  }

  /**
   * Find the tenant membership for a signed-in person. The Entra directory
   * (tid) decides the tenant; the email must be a user of that tenant. An
   * email alone is never enough, because any directory can issue a token
   * carrying any email address.
   */
  async resolveIdentity(email: string, tid: string): Promise<Identity> {
    const row = await this.db
      .selectFrom('tenant_directories as d')
      .innerJoin('tenants as t', 't.id', 'd.tenant_id')
      .innerJoin('tenant_users as u', (j) => j.onRef('u.tenant_id', '=', 't.id').on('u.email', '=', email))
      .select([
        't.id as tenant_id',
        't.slug',
        't.name',
        't.status',
        'u.id as user_id',
        'u.email',
        'u.role',
        'u.display_name',
      ])
      .where('d.entra_tenant_id', '=', tid)
      .executeTakeFirst();
    if (!row) throw new NotFoundException('No access for this account.');
    const regs = await this.db
      .selectFrom('tenant_regulators')
      .select('regulator_key')
      .where('tenant_id', '=', row.tenant_id)
      .orderBy('regulator_key')
      .execute();
    return {
      tenant: { id: row.tenant_id, slug: row.slug, name: row.name, status: row.status },
      user: { id: row.user_id, email: row.email, role: row.role, displayName: row.display_name },
      regulators: regs.map((r) => r.regulator_key),
    };
  }

  private async requireTenant(id: string) {
    const t = await this.db.selectFrom('tenants').select('id').where('id', '=', id).executeTakeFirst();
    if (!t) throw new NotFoundException('Tenant not found.');
  }

  private async assertNotLastAdmin(trx: Transaction<Database>, tenantId: string) {
    const { count } = await trx
      .selectFrom('tenant_users')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('tenant_id', '=', tenantId)
      .where('role', '=', 'admin')
      .executeTakeFirstOrThrow();
    if (Number(count) <= 1) throw new ConflictException('A tenant must keep at least one admin.');
  }
}
