import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InvitationService, PendingInvitation } from '../auth/invitation.service';
import { DB, Db, Tx } from '../db/database';
import { TenantRole, TenantStatus } from '../db/schema';
import { Prisma } from '../generated/prisma/client';
import {
  AddUserInput,
  AuditEntry,
  CreateTenantInput,
  TenantBrandingResponse,
  TenantDetail,
  TenantSummary,
  UpdateTenantInput,
  UpdateUserInput,
} from './tenant.types';
import { BrandingDto } from './dto/tanant-branding.dto';
import { CloudinaryService } from 'src/cloudinary/cloudinary.service';


function conflictFrom(e: unknown): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
    const meta = JSON.stringify(e.meta ?? {});
    if (meta.includes('slug')) throw new ConflictException('A tenant with this slug already exists.');
    if (meta.includes('email') || meta.includes('tenant_users') || meta.includes('TenantUser')) {
      throw new ConflictException('That user is already in this tenant.');
    }
    throw new ConflictException('That value already exists.');
  }
  throw e;
}


@Injectable()
export class TenantsService {
  constructor(
    @Inject(DB) private readonly maybeDb: Db | null,
    private readonly invitations: InvitationService,
    private readonly cloudinary: CloudinaryService,
  ) {}

  private get db(): Db {
    if (!this.maybeDb) throw new ServiceUnavailableException('DATABASE_URL is not configured.');
    return this.maybeDb;
  }

  private audit(tx: Tx, actor: string, action: string, tenantId: string | null, details: object) {
    return tx.auditLog.create({
      data: { actor, action, tenantId, details: details as Prisma.InputJsonObject },
    });
  }

  async list(): Promise<TenantSummary[]> {
    const tenants = await this.db.tenant.findMany({
      orderBy: { name: 'asc' },
      include: {
        subscriptions: { select: { regulatorKey: true } },
        users: { select: { role: true } },
      },
    });
    return tenants.map((t) => ({
      id: t.id,
      slug: t.slug,
      name: t.name,
      status: t.status as TenantStatus,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
      regulators: t.subscriptions.map((r) => r.regulatorKey).sort(),
      userCount: t.users.length,
      adminCount: t.users.filter((u) => u.role === 'admin').length,
    }));
  }

  async get(id: string): Promise<TenantDetail> {
    const t = await this.db.tenant.findUnique({
      where: { id },
      include: {
        subscriptions: { select: { regulatorKey: true } },
        users: { orderBy: { email: 'asc' } },
      },
    });
    if (!t) throw new NotFoundException('Tenant not found.');
    return {
      id: t.id,
      slug: t.slug,
      name: t.name,
      status: t.status as TenantStatus,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
      regulators: t.subscriptions.map((r) => r.regulatorKey).sort(),
      userCount: t.users.length,
      adminCount: t.users.filter((u) => u.role === 'admin').length,
      users: t.users.map((u) => ({
        id: u.id,
        email: u.email,
        role: u.role as TenantRole,
        displayName: u.displayName,
        status: u.status,
        activatedAt: u.activatedAt?.toISOString() ?? null,
        createdAt: u.createdAt.toISOString(),
      })),
    };
  }


  async create(input: CreateTenantInput, actor: string): Promise<TenantDetail> {
    let tenantId: string;
    let invitation: PendingInvitation;
    try {
      ({ tenantId, invitation } = await this.db.$transaction(async (tx) => {
        const tenant = await tx.tenant.create({ 
          data: { 
            name: input.name, 
            slug: input.slug 
          } });

        const admin = await tx.tenantUser.create({
          data: {
            tenantId: tenant.id,
            email: input.adminEmail,
            role: 'admin',
            status: 'invited',
            displayName: input.adminDisplayName ?? null,
          },
        });

        const inv = await this.invitations.issue(tx, tenant, admin);
        console.log('invitation issued', inv);
        await this.audit(tx, actor, 'tenant.created', tenant.id, { name: input.name, slug: input.slug, adminEmail: input.adminEmail });
        await this.audit(tx, actor, 'user.invited', tenant.id, { email: input.adminEmail, role: 'admin' });
        return { tenantId: tenant.id, invitation: inv };
      }));
    } catch (e) {
      conflictFrom(e);
    }
    await this.invitations.send(invitation);
    return this.get(tenantId);
  }

 
  async resendInvitation(id: string, userId: string, actor: string): Promise<TenantDetail> {
    const invitation = await this.db.$transaction(async (tx) => {
      const user = await tx.tenantUser.findFirst({ where: { id: userId, tenantId: id }, include: { tenant: true } });
      if (!user) throw new NotFoundException('User not found.');
      if (user.status !== 'invited') throw new ConflictException('This user has already accepted their invitation.');
      const inv = await this.invitations.issue(tx, user.tenant, user);
      await this.audit(tx, actor, 'user.invitation_resent', id, { email: user.email });
      return inv;
    });
    await this.invitations.send(invitation);
    return this.get(id);
  }

  async update(id: string, input: UpdateTenantInput, actor: string): Promise<TenantDetail> {
    await this.db.$transaction(async (tx) => {
      const res = await tx.tenant.updateMany({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          updatedAt: new Date(),
        },
      });
      if (!res.count) throw new NotFoundException('Tenant not found.');
      await this.audit(tx, actor, input.status ? `tenant.${input.status === 'active' ? 'activated' : 'suspended'}` : 'tenant.updated', id, input);
    });
    return this.get(id);
  }

  async setRegulators(id: string, regulators: string[], actor: string): Promise<TenantDetail> {
    await this.requireTenant(id);
    const keys = [...new Set(regulators)];
    await this.db.$transaction(async (tx) => {
 
      const current = await tx.subscription.findMany({ where: { tenantId: id }, select: { regulatorKey: true } });
      const have = new Set(current.map((s) => s.regulatorKey));
      const added = keys.filter((k) => !have.has(k));
      const removed = [...have].filter((k) => !keys.includes(k));
      if (added.length) {
        await tx.subscription.createMany({ data: added.map((k) => ({ tenantId: id, regulatorKey: k })) });
      }
      if (removed.length) {
        await tx.subscription.deleteMany({ where: { tenantId: id, regulatorKey: { in: removed } } });
      }
      await this.audit(tx, actor, 'tenant.regulators_set', id, { regulators: keys, added, removed });
    });
    return this.get(id);
  }

  async addUser(id: string, input: AddUserInput, actor: string): Promise<TenantDetail> {
    let invitation: PendingInvitation;
    try {
      invitation = await this.db.$transaction(async (tx) => {
        const tenant = await tx.tenant.findUnique({ where: { id } });
        if (!tenant) throw new NotFoundException('Tenant not found.');
        const user = await tx.tenantUser.create({
          data: { tenantId: id, email: input.email, role: input.role, status: 'invited', displayName: input.displayName ?? null },
        });
        const inv = await this.invitations.issue(tx, tenant, user);
        await this.audit(tx, actor, 'user.invited', id, { email: input.email, role: input.role });
        return inv;
      });
    } catch (e) {
      conflictFrom(e);
    }
    await this.invitations.send(invitation);
    return this.get(id);
  }

  async updateUser(id: string, userId: string, input: UpdateUserInput, actor: string): Promise<TenantDetail> {
    await this.db.$transaction(async (tx) => {
      const user = await tx.tenantUser.findFirst({ where: { id: userId, tenantId: id } });
      if (!user) throw new NotFoundException('User not found.');
   
      if (user.role === 'admin' && input.role === 'viewer') await this.assertNotLastAdmin(tx, id);
     
      await tx.tenantUser.update({
        where: { id: userId },
        data: {
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
        },
      });
      await this.audit(tx, actor, 'user.updated', id, { email: user.email, ...input });
    });
    return this.get(id);
  }

  async removeUser(id: string, userId: string, actor: string): Promise<TenantDetail> {
    await this.db.$transaction(async (tx) => {
      const user = await tx.tenantUser.findFirst({ where: { id: userId, tenantId: id } });
      if (!user) throw new NotFoundException('User not found.');
      if (user.role === 'admin') await this.assertNotLastAdmin(tx, id);
      await tx.tenantUser.delete({ where: { id: userId } });
      await this.audit(tx, actor, 'user.removed', id, { email: user.email });
    });
    return this.get(id);
  }

  async auditLog(limit: number, tenantId?: string): Promise<AuditEntry[]> {
    const rows = await this.db.auditLog.findMany({
      where: tenantId ? { tenantId } : undefined,
      include: { tenant: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      actor: r.actor,
      action: r.action,
      tenantId: r.tenantId,
      tenantName: r.tenant?.name ?? null,
      details: r.details as Record<string, unknown>,
      createdAt: r.createdAt.toISOString(),
    }));
  }


  async uploadLogoFile(file: Express.Multer.File, tenantId: string){
         if (!file) throw new BadRequestException('No file uploaded.'); 
        const result = await this.cloudinary.uploadLogo(file, tenantId);
        return result;
  } 


  addTenantBranding(input: BrandingDto): Promise<TenantBrandingResponse> {
    return this.db.$transaction(async (tx) => {
      const createdBranding = await tx.tenantBranding.create({
        data: {
          tenantId: input.tenantId,
          displayName: input.displayName,
          primaryColor: input.primaryColor,
          secondaryColor: input.secondaryColor,
          footerText: input.footerText,
          subjectPrefix: input.subjectPrefix,
          logoUrl: input.logoUrl ?? null,
        },
      });

      const auditDetails = {
        tenantId: input.tenantId,
        displayName: input.displayName,
        primaryColor: input.primaryColor,
        secondaryColor: input.secondaryColor,
        footerText: input.footerText,
        subjectPrefix: input.subjectPrefix,
        logoUrl: input.logoUrl ?? null,
      };

      await this.audit(tx, 'system', 'tenant.branding_added', input.tenantId, auditDetails);

      return createdBranding;
    });
  }

  private async requireTenant(id: string) {
    const t = await this.db.tenant.findUnique({ where: { id }, select: { id: true } });
    if (!t) throw new NotFoundException('Tenant not found.');
  }

  private async assertNotLastAdmin(tx: Tx, tenantId: string) {
    const count = await tx.tenantUser.count({ where: { tenantId, role: 'admin' } });
    if (count <= 1) throw new ConflictException('A tenant must keep at least one admin.');
  }
}
