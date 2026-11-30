import { Body, Controller, Delete, Get, Headers, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { email, guid, parseOr400 } from '../common/validation';
import {
  addDirectorySchema,
  addUserSchema,
  auditQuerySchema,
  AuditEntry,
  createTenantSchema,
  Identity,
  identityQuerySchema,
  setRegulatorsSchema,
  TenantDetail,
  TenantSummary,
  updateTenantSchema,
  updateUserSchema,
} from './tenant.types';
import { TenantsService } from './tenants.service';

/**
 * Platform administration (tenant onboarding). Called only by the web app's
 * server code after it has checked that the signed-in person is a platform
 * admin. Every write needs `x-actor: <email>`, which goes into the audit log.
 */
@Controller('admin')
export class TenantsAdminController {
  constructor(private readonly tenants: TenantsService) {}

  private actor(raw: string | undefined): string {
    return parseOr400(email, raw ?? '');
  }

  @Get('tenants')
  list(): Promise<TenantSummary[]> {
    return this.tenants.list();
  }

  @Post('tenants')
  create(@Body() body: unknown, @Headers('x-actor') actor?: string): Promise<TenantDetail> {
    return this.tenants.create(parseOr400(createTenantSchema, body), this.actor(actor));
  }

  @Get('tenants/:id')
  get(@Param('id') id: string): Promise<TenantDetail> {
    return this.tenants.get(parseOr400(guid, id));
  }

  @Patch('tenants/:id')
  update(@Param('id') id: string, @Body() body: unknown, @Headers('x-actor') actor?: string): Promise<TenantDetail> {
    return this.tenants.update(parseOr400(guid, id), parseOr400(updateTenantSchema, body), this.actor(actor));
  }

  @Put('tenants/:id/regulators')
  setRegulators(@Param('id') id: string, @Body() body: unknown, @Headers('x-actor') actor?: string): Promise<TenantDetail> {
    const { regulators } = parseOr400(setRegulatorsSchema, body);
    return this.tenants.setRegulators(parseOr400(guid, id), regulators, this.actor(actor));
  }

  @Post('tenants/:id/directories')
  addDirectory(@Param('id') id: string, @Body() body: unknown, @Headers('x-actor') actor?: string): Promise<TenantDetail> {
    return this.tenants.addDirectory(parseOr400(guid, id), parseOr400(addDirectorySchema, body), this.actor(actor));
  }

  @Delete('tenants/:id/directories/:directoryId')
  removeDirectory(
    @Param('id') id: string,
    @Param('directoryId') directoryId: string,
    @Headers('x-actor') actor?: string,
  ): Promise<TenantDetail> {
    return this.tenants.removeDirectory(parseOr400(guid, id), parseOr400(guid, directoryId), this.actor(actor));
  }

  @Post('tenants/:id/users')
  addUser(@Param('id') id: string, @Body() body: unknown, @Headers('x-actor') actor?: string): Promise<TenantDetail> {
    return this.tenants.addUser(parseOr400(guid, id), parseOr400(addUserSchema, body), this.actor(actor));
  }

  @Patch('tenants/:id/users/:userId')
  updateUser(
    @Param('id') id: string,
    @Param('userId') userId: string,
    @Body() body: unknown,
    @Headers('x-actor') actor?: string,
  ): Promise<TenantDetail> {
    return this.tenants.updateUser(parseOr400(guid, id), parseOr400(guid, userId), parseOr400(updateUserSchema, body), this.actor(actor));
  }

  @Delete('tenants/:id/users/:userId')
  removeUser(@Param('id') id: string, @Param('userId') userId: string, @Headers('x-actor') actor?: string): Promise<TenantDetail> {
    return this.tenants.removeUser(parseOr400(guid, id), parseOr400(guid, userId), this.actor(actor));
  }

  @Get('audit')
  audit(@Query() query: Record<string, unknown>): Promise<AuditEntry[]> {
    const q = parseOr400(auditQuerySchema, query);
    return this.tenants.auditLog(q.limit, q.tenantId);
  }
}

/** Sign-in lookup used by the web app: which tenant and role does this person have? */
@Controller('identity')
export class IdentityController {
  constructor(private readonly tenants: TenantsService) {}

  /** GET /identity?email=&tid= -> membership, or 404 when the person has no access. */
  @Get()
  resolve(@Query() query: Record<string, unknown>): Promise<Identity> {
    const q = parseOr400(identityQuerySchema, query);
    return this.tenants.resolveIdentity(q.email, q.tid);
  }
}
