import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Viewer } from '../../auth/auth.types';
import { CurrentViewer, RequireSession, tenantIdOf } from '../../auth/session.guard';
import { guid, parseOr400 } from '../../common/validation';
import { RegulatorDiscoveryService } from './discovery.service';
import { RegulatorRequestsService } from './requests.service';
import {
  approveSchema,
  createRequestSchema,
  listRequestsSchema,
  markExistingSchema,
  notesSchema,
  rejectSchema,
} from './requests.types';


@Controller('me/regulator-requests')
export class MyRegulatorRequestsController {
  constructor(private readonly requests: RegulatorRequestsService) {}

  @Post()
  @RequireSession('tenant-admin')
  create(@CurrentViewer() viewer: Viewer, @Body() body: unknown) {
    return this.requests.create(tenantIdOf(viewer), viewer.email, parseOr400(createRequestSchema, body));
  }

  @Get()
  @RequireSession('tenant')
  list(@CurrentViewer() viewer: Viewer, @Query() query: Record<string, unknown>) {
    const { status } = parseOr400(listRequestsSchema, query);
    return this.requests.listForTenant(tenantIdOf(viewer), status);
  }

  @Get(':id')
  @RequireSession('tenant')
  get(@CurrentViewer() viewer: Viewer, @Param('id') id: string) {
    return this.requests.getForTenant(tenantIdOf(viewer), parseOr400(guid, id));
  }
}

/**
 * Platform-admin review of regulator requests.
 *
 *   GET  /admin/regulator-requests?status=&page=&pageSize=
 *   GET  /admin/regulator-requests/:id
 *   POST /admin/regulator-requests/:id/investigate   { notes? }
 *   POST /admin/regulator-requests/:id/discover      runs assisted discovery
 *   POST /admin/regulator-requests/:id/approve       { regulatorKey } | { regulator: {...} }
 *   POST /admin/regulator-requests/:id/reject        { reason }
 *   POST /admin/regulator-requests/:id/mark-existing { regulatorKey, notes? }
 */
@Controller('admin/regulator-requests')
@RequireSession('platform-admin')
export class AdminRegulatorRequestsController {
  constructor(
    private readonly requests: RegulatorRequestsService,
    private readonly discovery: RegulatorDiscoveryService,
  ) {}

  @Get()
  list(@Query() query: Record<string, unknown>) {
    const q = parseOr400(listRequestsSchema, query);
    return this.requests.list(q.status, q.page, q.pageSize);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.requests.get(parseOr400(guid, id));
  }

  @Post(':id/investigate')
  @HttpCode(200)
  investigate(@CurrentViewer() viewer: Viewer, @Param('id') id: string, @Body() body: unknown) {
    return this.requests.investigate(parseOr400(guid, id), viewer.email, parseOr400(notesSchema, body ?? {}).notes);
  }

  @Post(':id/discover')
  @HttpCode(200)
  discover(@CurrentViewer() viewer: Viewer, @Param('id') id: string) {
    return this.discovery.discover(parseOr400(guid, id), viewer.email);
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(@CurrentViewer() viewer: Viewer, @Param('id') id: string, @Body() body: unknown) {
    return this.requests.approve(parseOr400(guid, id), viewer.email, parseOr400(approveSchema, body));
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(@CurrentViewer() viewer: Viewer, @Param('id') id: string, @Body() body: unknown) {
    return this.requests.reject(parseOr400(guid, id), viewer.email, parseOr400(rejectSchema, body).reason);
  }

  @Post(':id/mark-existing')
  @HttpCode(200)
  markExisting(@CurrentViewer() viewer: Viewer, @Param('id') id: string, @Body() body: unknown) {
    const input = parseOr400(markExistingSchema, body);
    return this.requests.markExisting(parseOr400(guid, id), viewer.email, input.regulatorKey, input.notes);
  }
}
