import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, Patch,  Query, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';
import { Viewer } from '../../auth/auth.types';
import { CurrentViewer, RequireSession,  } from '../../auth/session.guard';
import { parseOr400 } from '../../common/validation';
import { DB, Db } from '../../db/database';
import { CATEGORIES, MONITORING_STATUSES, searchQuerySchema } from './directory.types';
import { DirectoryService } from './directory.service';

const keyParam = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,39}$/, 'not a regulator key');


@Controller('directory')
@RequireSession('signed-in')
export class DirectoryController {
  constructor(private readonly directory: DirectoryService) {}

  @Get('regulators')
  search(@Query() query: Record<string, unknown>) {
    return this.directory.search(parseOr400(searchQuerySchema, query));
  }

  @Get('regulators/:key')
  get(@Param('key') key: string) {
    return this.directory.get(parseOr400(keyParam, key));
  }

  @Get('countries')
  countries() {
    return this.directory.countries();
  }
}





const adminUpdateSchema = z
  .strictObject({
    status: z.enum(['draft', 'active', 'inactive']).optional(),
    monitoringStatus: z.enum(MONITORING_STATUSES).optional(),
    verificationStatus: z.enum(['unverified', 'verified', 'needs_review']).optional(),
    reviewNote: z.string().trim().max(2000).nullable().optional(),
    name: z.string().trim().min(2).max(200).optional(),
    nameEnglish: z.string().trim().min(2).max(200).nullable().optional(),
    shortName: z.string().trim().min(1).max(30).nullable().optional(),
    website: z.string().trim().url().refine((u) => /^https?:\/\//.test(u)).nullable().optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    category: z.enum(CATEGORIES).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'nothing to update');


@Controller('admin/directory')
@RequireSession('platform-admin')
export class AdminDirectoryController {
  constructor(
    private readonly directory: DirectoryService,
    @Inject(DB) private readonly maybeDb: Db | null,
  ) {}

  private get db(): Db {
    if (!this.maybeDb) throw new ServiceUnavailableException('DATABASE_URL is not configured.');
    return this.maybeDb;
  }

  @Get('regulators')
  search(@Query() query: Record<string, unknown>) {
    return this.directory.search(parseOr400(searchQuerySchema, query), { includeInactive: true });
  }

  @Get('regulators/:key')
  async get(@Param('key') key: string) {
    const k = parseOr400(keyParam, key);
    const r = await this.db.regulator.findUnique({ where: { key: k }, include: { sources: true, jurisdictions: true } });
    if (!r) throw new NotFoundException(`No regulator '${k}'.`);
    return r;
  }

  @Patch('regulators/:key')
  @HttpCode(200)
  async update(@CurrentViewer() viewer: Viewer, @Param('key') key: string, @Body() body: unknown) {
    const k = parseOr400(keyParam, key);
    const input = parseOr400(adminUpdateSchema, body);
    const website = input.website === undefined ? undefined : input.website === null ? null : new URL(input.website).origin;
    await this.db.$transaction(async (tx) => {
      const r = await tx.regulator.findUnique({ where: { key: k } });
      if (!r) throw new NotFoundException(`No regulator '${k}'.`);
      // Monitoring status lifecycle: not_configured -> configured -> testing -> ready
      // (or failed). Anything past not_configured needs a monitoring configuration,
      // and only an active regulator can be ready (that is what makes it subscribable).
      if (input.monitoringStatus && input.monitoringStatus !== 'not_configured') {
        const monitor = await tx.regulatorMonitor.findUnique({ where: { regulatorKey: k }, select: { regulatorKey: true } });
        if (!monitor) {
          throw new UnprocessableEntityException(
            `'${k}' has no monitoring configuration. Create one with PUT /admin/monitors/${k} first.`,
          );
        }
      }
      if (input.monitoringStatus === 'not_configured' && r.monitoringStatus !== 'not_configured') {
        const monitor = await tx.regulatorMonitor.findUnique({ where: { regulatorKey: k }, select: { regulatorKey: true } });
        if (monitor) throw new UnprocessableEntityException(`Remove the configuration with DELETE /admin/monitors/${k} instead.`);
      }
      if (input.monitoringStatus === 'ready' && (input.status ?? r.status) !== 'active') {
        throw new UnprocessableEntityException(`Only an active regulator can be monitoring-ready.`);
      }
      const functions = input.category && !r.functions.includes(input.category) ? [input.category, ...r.functions] : undefined;
      await tx.regulator.update({
        where: { key: k },
        data: { ...input, ...(website !== undefined ? { website } : {}), ...(functions ? { functions } : {}), updatedBy: viewer.email },
      });
      await tx.auditLog.create({ data: { actor: viewer.email, action: 'regulator.updated', tenantId: null, details: { key: k, changes: Object.keys(input) } } });
    });
    return this.get(k);
  }
}
