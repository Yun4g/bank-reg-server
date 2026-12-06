import { Controller, Get, Header, Inject, Injectable, NotFoundException, Param } from '@nestjs/common';
import { Viewer } from '../auth/auth.types';
import { CurrentViewer, RequireSession, tenantIdOf } from '../auth/session.guard';
import { guid, parseOr400 } from '../common/validation';
import { DB, Db } from '../db/database';

/** Bumped when the export layout changes, so a bank's tooling can tell. */
export const EXPORT_VERSION = 1;

/**
 * Phase 12: everything the platform holds about one bank, as one JSON document
 * (data portability, and the record handed over if a bank leaves). Only this
 * bank's rows; shared publications appear only through its own decisions and
 * deliveries. No secrets are held per bank, so none can leak here.
 */
@Injectable()
export class TenantExportService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async export(tenantId: string) {
    const tenant = await this.db.tenant.findUnique({ where: { id: tenantId }, include: { branding: true } });
    if (!tenant) throw new NotFoundException(`No tenant with id ${tenantId}`);
    const [users, subscriptions, keywordRules, deliveries, decisions, aiUsage, auditLog, regulatorRequests] = await Promise.all([
      this.db.tenantUser.findMany({ where: { tenantId }, orderBy: { email: 'asc' } }),
      this.db.subscription.findMany({ where: { tenantId }, include: { recipients: true }, orderBy: { regulatorKey: 'asc' } }),
      this.db.keywordRule.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } }),
      this.db.delivery.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } }),
      this.db.subscriptionPublication.findMany({
        where: { subscription: { tenantId } },
        include: { publication: { select: { regulatorKey: true, title: true, link: true, publishedAt: true, analysis: true } } },
        orderBy: { decidedAt: 'asc' },
      }),
      this.db.aiUsage.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } }),
      this.db.auditLog.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } }),
      this.db.regulatorRequest.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } }),
    ]);
    return {
      exportVersion: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      tenant,
      users,
      subscriptions,
      keywordRules,
      deliveries,
      decisions,
      aiUsage,
      auditLog,
      regulatorRequests,
    };
  }
}

@Controller()
export class TenantExportController {
  constructor(
    private readonly exporter: TenantExportService,
    @Inject(DB) private readonly db: Db,
  ) {}

  @Get('me/export')
  @RequireSession('tenant-admin')
  @Header('Content-Disposition', 'attachment; filename="tenant-export.json"')
  async mine(@CurrentViewer() viewer: Viewer) {
    const tenantId = tenantIdOf(viewer);
    await this.db.auditLog.create({ data: { actor: viewer.email, action: 'tenant.export', tenantId, details: {} } });
    return this.exporter.export(tenantId);
  }

  @Get('admin/tenants/:id/export')
  @RequireSession('platform-admin')
  @Header('Content-Disposition', 'attachment; filename="tenant-export.json"')
  async forAdmin(@Param('id') raw: string, @CurrentViewer() viewer: Viewer) {
    const tenantId = parseOr400(guid, raw);
    const data = await this.exporter.export(tenantId);
    await this.db.auditLog.create({ data: { actor: viewer.email, action: 'tenant.export', tenantId, details: { by: 'platform-admin' } } });
    return data;
  }
}
