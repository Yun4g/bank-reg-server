import { BadRequestException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DB, Db } from '../db/database';
import { Prisma, Tenant } from '../generated/prisma/client';
import { ProfileField, TenantProfile, UpdateTenantProfileDto } from './dto/update-tenant-profile.dto';

const PROFILE_FIELDS: ProfileField[] = ['legalName', 'hqCountryCode', 'businessContext', 'defaultAudience'];

function toProfile(t: Tenant): TenantProfile {
  const missing = PROFILE_FIELDS.filter((f) => !t[f]);
  return {
    id: t.id,
    slug: t.slug,
    name: t.name,
    legalName: t.legalName,
    hqCountryCode: t.hqCountryCode,
    businessContext: t.businessContext,
    defaultAudience: t.defaultAudience,
    status: t.status,
    missing,
    profileComplete: missing.length === 0,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

@Injectable()
export class TenantProfileService {
  constructor(@Inject(DB) private readonly maybeDb: Db | null) {}

  private get db(): Db {
    if (!this.maybeDb) throw new ServiceUnavailableException('DATABASE_URL is not configured.');
    return this.maybeDb;
  }

  async get(tenantId: string): Promise<TenantProfile> {
    const t = await this.db.tenant.findUnique({ where: { id: tenantId } });
    if (!t) throw new NotFoundException('Tenant not found.');
    return toProfile(t);
  }

  async update(tenantId: string, input: UpdateTenantProfileDto, actor: string): Promise<TenantProfile> {
   
    if (input.hqCountryCode) {
      const country = await this.db.country.findUnique({ where: { iso2: input.hqCountryCode }, select: { iso2: true } });
      if (!country) throw new BadRequestException(`hqCountryCode: unknown country '${input.hqCountryCode}'`);
    }

    const t = await this.db.$transaction(async (tx) => {
      const updated = await tx.tenant.update({ where: { id: tenantId }, data: { ...input, updatedAt: new Date() } });
     
      await tx.auditLog.create({
        data: { actor, action: 'tenant.profile_updated', tenantId, details: input as Prisma.InputJsonObject },
      });
      return updated;
    });
    return toProfile(t);
  }
}
