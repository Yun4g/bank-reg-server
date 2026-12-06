import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { Viewer } from '../auth/auth.types';
import { CurrentViewer, RequireSession } from '../auth/session.guard';
import { guid, parseOr400 } from '../common/validation';
import {
  addUserSchema,
  auditQuerySchema,
  AuditEntry,
  createTenantSchema,
  setRegulatorsSchema,
  TenantDetail,
  TenantSummary,
  updateTenantSchema,
  updateUserSchema,
} from './tenant.types';
import { TenantsService } from './tenants.service';
import { CreateTenantDto } from './dto/create-tenant.dto';


/**
 * Platform admins manage banks and their users. A platform-admin session is
 * required, and the acting admin recorded in the audit log is always the one
 * in the session (the old x-actor header is ignored).
 */
@Controller('admin')
@RequireSession('platform-admin')
export class TenantsAdminController {
  constructor(private readonly tenants: TenantsService) {}

  @Get('tenants')
  list(): Promise<TenantSummary[]> {
    return this.tenants.list();
  }


 
  @Post('tenants')
  create(@Body() body: CreateTenantDto, @CurrentViewer() viewer: Viewer): Promise<TenantDetail> {
    return this.tenants.create(parseOr400(createTenantSchema, body), viewer.email);
  }

  @Get('tenants/:id')
  get(@Param('id') id: string): Promise<TenantDetail> {
    return this.tenants.get(parseOr400(guid, id));
  }


  @Patch('tenants/:id')
  update(@Param('id') id: string, @Body() body: unknown, @CurrentViewer() viewer: Viewer): Promise<TenantDetail> {
    return this.tenants.update(parseOr400(guid, id), parseOr400(updateTenantSchema, body), viewer.email);
  }

  @Put('tenants/:id/regulators')
  setRegulators(@Param('id') id: string, @Body() body: unknown, @CurrentViewer() viewer: Viewer): Promise<TenantDetail> {
    const { regulators } = parseOr400(setRegulatorsSchema, body);
    return this.tenants.setRegulators(parseOr400(guid, id), regulators, viewer.email);
  }

  @Post('tenants/:id/users')
  addUser(@Param('id') id: string, @Body() body: unknown, @CurrentViewer() viewer: Viewer): Promise<TenantDetail> {
    return this.tenants.addUser(parseOr400(guid, id), parseOr400(addUserSchema, body), viewer.email);
  }

  @Patch('tenants/:id/users/:userId')
  updateUser(
    @Param('id') id: string,
    @Param('userId') userId: string,
    @Body() body: unknown,
    @CurrentViewer() viewer: Viewer,
  ): Promise<TenantDetail> {
    return this.tenants.updateUser(parseOr400(guid, id), parseOr400(guid, userId), parseOr400(updateUserSchema, body), viewer.email);
  }


  @Post('tenants/:id/users/:userId/invitation')
  resendInvitation(@Param('id') id: string, @Param('userId') userId: string, @CurrentViewer() viewer: Viewer): Promise<TenantDetail> {
    return this.tenants.resendInvitation(parseOr400(guid, id), parseOr400(guid, userId), viewer.email);
  }

  @Delete('tenants/:id/users/:userId')
  removeUser(@Param('id') id: string, @Param('userId') userId: string, @CurrentViewer() viewer: Viewer): Promise<TenantDetail> {
    return this.tenants.removeUser(parseOr400(guid, id), parseOr400(guid, userId), viewer.email);
  }

  @Get('audit')
  audit(@Query() query: Record<string, unknown>): Promise<AuditEntry[]> {
    const q = parseOr400(auditQuerySchema, query);
    return this.tenants.auditLog(q.limit, q.tenantId);
  }
}
