import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Viewer } from '../auth/auth.types';
import { CurrentViewer, RequireSession, tenantIdOf } from '../auth/session.guard';
import { guid, parseOr400 } from '../common/validation';
import { DB, Db } from '../db/database';
import { DeliveriesQueryService } from './deliveries.service';
import { DeliveryService } from './delivery.service';

const regulatorKey = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'not a regulator key');
const status = z.enum(['pending', 'sent', 'failed']);
const limit = z.coerce.number().int().min(1).max(200).default(50);

const tenantListQuery = z.object({ limit, regulator: regulatorKey.optional(), status: status.optional() });
const archiveQuery = z.object({ limit, regulator: regulatorKey.optional(), q: z.string().trim().min(2).max(200).optional() });
const adminListQuery = z.object({
  limit,
  tenantId: guid.optional(),
  status: status.optional(),
  dead: z.enum(['true', 'false']).optional(),
});
const usageQuery = z.object({ days: z.coerce.number().int().min(1).max(366).default(30) });
const pipelineBody = z.strictObject({ mode: z.enum(['legacy', 'shadow', 'database']) });

/** A bank's email history and briefing archive. The bank is always the one in the session. */
@Controller('me')
@RequireSession('tenant')
export class TenantDeliveriesController {
  constructor(private readonly query: DeliveriesQueryService) {}

  @Get('deliveries')
  list(@CurrentViewer() viewer: Viewer, @Query() q: Record<string, unknown>) {
    return this.query.listForTenant(tenantIdOf(viewer), parseOr400(tenantListQuery, q));
  }

  @Get('deliveries/:id')
  one(@CurrentViewer() viewer: Viewer, @Param('id') id: string) {
    return this.query.getForTenant(tenantIdOf(viewer), parseOr400(guid, id));
  }

  @Get('publications')
  archive(@CurrentViewer() viewer: Viewer, @Query() q: Record<string, unknown>) {
    const p = parseOr400(archiveQuery, q);
    return this.query.archive(tenantIdOf(viewer), { limit: p.limit, regulator: p.regulator, search: p.q });
  }
}

/** Platform admins: every bank's deliveries, retries, AI cost, pipeline switch and metrics. */
@Controller('admin')
@RequireSession('platform-admin')
export class AdminDeliveriesController {
  constructor(
    private readonly query: DeliveriesQueryService,
    private readonly deliveries: DeliveryService,
    @Inject(DB) private readonly db: Db,
  ) {}

  @Get('deliveries')
  list(@Query() q: Record<string, unknown>) {
    const p = parseOr400(adminListQuery, q);
    return this.query.listForAdmin({ ...p, dead: p.dead === 'true' });
  }

  /** Sends one failed (or still pending) delivery now, even after it ran out of automatic attempts. Never resends a sent one. */
  @Post('deliveries/:id/retry')
  @HttpCode(200)
  async retry(@Param('id') raw: string, @CurrentViewer() viewer: Viewer) {
    const id = parseOr400(guid, raw);
    const d = await this.db.delivery.findUnique({ where: { id }, select: { status: true, tenantId: true } });
    if (!d) throw new NotFoundException(`No delivery with id ${id}`);
    if (d.status === 'sent') return { id, status: 'sent', message: 'Already sent; not sent again.' };
    const summary = await this.deliveries.send({ deliveryIds: [id], force: true });
    await this.db.auditLog.create({ data: { actor: viewer.email, action: 'delivery.retry', tenantId: d.tenantId, details: { id, ...summary } } });
    const after = await this.db.delivery.findUniqueOrThrow({ where: { id }, select: { status: true, error: true, attempts: true } });
    return { id, ...after };
  }

  @Get('ai-usage')
  aiUsage(@Query() q: Record<string, unknown>) {
    return this.query.aiUsage(parseOr400(usageQuery, q).days);
  }

  @Get('metrics')
  metrics() {
    return this.query.metrics();
  }

  /**
   * Cut-over switch for one regulator (Phase 5, steps M3 and M4):
   * legacy -> shadow -> database. Only 'database' regulators are run by the in-app scheduler.
   */
  @Put('monitors/:key/pipeline')
  async setPipeline(@Param('key') raw: string, @Body() body: unknown, @CurrentViewer() viewer: Viewer) {
    const key = parseOr400(regulatorKey, raw);
    const { mode } = parseOr400(pipelineBody, body);
    const row = await this.db.regulatorMonitor.findUnique({ where: { regulatorKey: key }, select: { pipelineMode: true } });
    if (!row) throw new NotFoundException(`No monitor configured for '${key}'`);
    await this.db.$transaction([
      this.db.regulatorMonitor.update({ where: { regulatorKey: key }, data: { pipelineMode: mode } }),
      this.db.auditLog.create({ data: { actor: viewer.email, action: 'monitor.pipeline_set', details: { key, from: row.pipelineMode, to: mode } } }),
    ]);
    return { regulator: key, pipeline: mode, previous: row.pipelineMode };
  }
}
