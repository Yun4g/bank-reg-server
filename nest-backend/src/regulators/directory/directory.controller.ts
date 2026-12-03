import { Body, Controller, Delete, Get, HttpCode, Inject, NotFoundException, Param, Patch, Post, Query, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { Viewer } from '../../auth/auth.types';
import { CurrentViewer, RequireSession, tenantIdOf } from '../../auth/session.guard';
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

const subscribeSchema = z.strictObject({
  regulatorKey: keyParam,
  entityName: z.string().trim().min(2).max(200).optional(),
  briefingLanguage: z.string().trim().regex(/^[a-z]{2}$/, 'ISO 639-1').optional(),
});


@Controller('me/subscriptions')
export class MySubscriptionsController {
  constructor(private readonly directory: DirectoryService) {}

  @Get()
  @RequireSession('tenant')
  list(@CurrentViewer() viewer: Viewer) {
    return this.directory.listSubscriptions(tenantIdOf(viewer));
  }

  @Post()
  @RequireSession('tenant-admin')
  subscribe(@CurrentViewer() viewer: Viewer, @Body() body: unknown) {
    return this.directory.subscribe(tenantIdOf(viewer), viewer.email, parseOr400(subscribeSchema, body));
  }

  @Delete(':key')
  @RequireSession('tenant-admin')
  unsubscribe(@CurrentViewer() viewer: Viewer, @Param('key') key: string) {
    return this.directory.unsubscribe(tenantIdOf(viewer), viewer.email, parseOr400(keyParam, key));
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

/**
 * Platform-admin view and maintenance of the directory, including draft and
 * inactive regulators. Edits record the admin as updatedBy, so later imports
 * never overwrite them.
 */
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
