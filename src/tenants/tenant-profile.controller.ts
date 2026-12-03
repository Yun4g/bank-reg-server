import { Body, Controller, Get, Patch } from '@nestjs/common';
import { Viewer } from '../auth/auth.types';
import { CurrentViewer, RequireSession, tenantIdOf } from '../auth/session.guard';
import { parseOr400 } from '../common/validation';
import { TenantProfile, updateTenantProfileSchema } from './dto/update-tenant-profile.dto';
import { TenantProfileService } from './tenant-profile.service';

/**
 * The signed-in tenant's organisation profile. The tenant is taken from the
 * session; no tenant id is read from the request.
 */
@Controller('tenant/profile')
export class TenantProfileController {
  constructor(private readonly profiles: TenantProfileService) {}

  @Get()
  @RequireSession('tenant')
  get(@CurrentViewer() viewer: Viewer): Promise<TenantProfile> {
    return this.profiles.get(tenantIdOf(viewer));
  }

  @Patch()
  @RequireSession('tenant-admin')
  update(@CurrentViewer() viewer: Viewer, @Body() body: unknown): Promise<TenantProfile> {
    return this.profiles.update(tenantIdOf(viewer), parseOr400(updateTenantProfileSchema, body), viewer.email);
  }
}
