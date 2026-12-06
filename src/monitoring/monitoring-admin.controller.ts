import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Viewer } from '../auth/auth.types';
import { CurrentViewer, RequireSession, tenantIdOf } from '../auth/session.guard';
import { guid, parseOr400 } from '../common/validation';
import {
  createKeywordRuleSchema,
  createTenantKeywordRuleSchema,
  listKeywordRulesQuery,
  regulatorKeyParam,
  updateKeywordRuleSchema,
} from './keyword-rules.dto';
import { KeywordRulesService } from './keyword-rules.service';
import { dryRunSchema, saveMonitorSchema } from './monitor-config.schema';
import { MonitorsAdminService } from './monitors-admin.service';

const effectiveQuery = z.object({ tenantId: guid.optional() });



@Controller('admin/monitors')
@RequireSession('platform-admin')
export class MonitorsAdminController {
  constructor(
    private readonly monitors: MonitorsAdminService,
    private readonly keywords: KeywordRulesService,
  ) {}

 
  @Get()
  list() {
    return this.monitors.list();
  }
  


  @Get(':key')
  get(@Param('key') key: string) {
    return this.monitors.get(parseOr400(regulatorKeyParam, key));
  }

  @Put(':key')
  save(@CurrentViewer() viewer: Viewer, @Param('key') key: string, @Body() body: unknown) {
    return this.monitors.save(parseOr400(regulatorKeyParam, key), parseOr400(saveMonitorSchema, body), viewer.email);
  }

  @Delete(':key')
  @HttpCode(204)
  async remove(@CurrentViewer() viewer: Viewer, @Param('key') key: string) {
    await this.monitors.remove(parseOr400(regulatorKeyParam, key), viewer.email);
  }

  @Post(':key/dry-run')
  @HttpCode(200)
  dryRun(@CurrentViewer() viewer: Viewer, @Param('key') key: string, @Body() body: unknown) {
    return this.monitors.dryRun(parseOr400(regulatorKeyParam, key), parseOr400(dryRunSchema, body ?? {}), viewer.email);
  }

  @Get(':key/keywords')
  effective(@Param('key') key: string, @Query() query: Record<string, unknown>) {
    const q = parseOr400(effectiveQuery, query);
    return this.keywords.effective(parseOr400(regulatorKeyParam, key), q.tenantId);
  }
}

@Controller('admin/keyword-rules')
@RequireSession('platform-admin')
export class KeywordRulesAdminController {
  constructor(private readonly keywords: KeywordRulesService) {}

  @Get()
  list(@Query() query: Record<string, unknown>) {
    return this.keywords.list(parseOr400(listKeywordRulesQuery, query));
  }

  @Post()
  create(@CurrentViewer() viewer: Viewer, @Body() body: unknown) {
    return this.keywords.create(parseOr400(createKeywordRuleSchema, body), viewer.email);
  }

  @Patch(':id')
  update(@CurrentViewer() viewer: Viewer, @Param('id') id: string, @Body() body: unknown) {
    return this.keywords.update(parseOr400(guid, id), parseOr400(updateKeywordRuleSchema, body), viewer.email);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentViewer() viewer: Viewer, @Param('id') id: string) {
    await this.keywords.remove(parseOr400(guid, id), viewer.email);
  }
}

@Controller('me/keyword-rules')
export class MyKeywordRulesController {
  constructor(private readonly keywords: KeywordRulesService) {}

  @Get()
  @RequireSession('tenant')
  list(@CurrentViewer() viewer: Viewer) {
    return this.keywords.listForTenant(tenantIdOf(viewer));
  }

  @Post()
  @RequireSession('tenant-admin')
  create(@CurrentViewer() viewer: Viewer, @Body() body: unknown) {
    return this.keywords.createForTenant(tenantIdOf(viewer), viewer.email, parseOr400(createTenantKeywordRuleSchema, body));
  }

  @Delete(':id')
  @RequireSession('tenant-admin')
  @HttpCode(204)
  async remove(@CurrentViewer() viewer: Viewer, @Param('id') id: string) {
    await this.keywords.removeForTenant(tenantIdOf(viewer), viewer.email, parseOr400(guid, id));
  }
}
