import {
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { RunRateLimit } from '../security/rate-limit';
import { randomUUID } from 'crypto';
import type { Response } from 'express';
import { z } from 'zod';
import { Viewer } from '../auth/auth.types';
import { CurrentViewer, RequireSession } from '../auth/session.guard';
import { parseOr400 } from '../common/validation';
import { DB, Db } from '../db/database';
import { configOr404, REGULATOR_CONFIG, RegulatorConfigSource } from '../monitoring/regulator-config.source';
import { PipelineRunResult, PipelineService } from '../pipeline/pipeline.service';
import { Public } from '../security/api-token.guard';

const runQuery = z.object({ wait: z.enum(['true', 'false']).default('true') });

/** A bank admin may start each subscribed regulator at most once in this window. */
export const TENANT_RUN_WINDOW_MS = 15 * 60_000;

export interface RunStarted {
  runId: string;
  regulator: string;
  status: 'started';
}

@Controller()
export class MonitorController {
  private readonly log = new Logger('MonitorApi');

  constructor(
    private readonly pipeline: PipelineService,
    @Inject(REGULATOR_CONFIG) private readonly configs: RegulatorConfigSource,
    @Inject(DB) private readonly db: Db | null,
  ) {}

  @Public()
  @Get('health')
  health() {
    return { status: 'ok' };
  }

  /** Readiness: the database answers. For load balancers and uptime checks (Phase 12). */
  @Public()
  @Get('health/ready')
  async ready() {
    if (!this.db) return { status: 'ok', database: 'not configured' };
    try {
      await this.db.$queryRaw`select 1`;
      return { status: 'ok', database: 'ok' };
    } catch {
      throw new HttpException({ status: 'unavailable', database: 'unreachable' }, HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  /**
   * "Run now" (Phase 8). Platform admins may run any regulator. A bank admin may run
   * only a regulator its bank actively subscribes to, once per TENANT_RUN_WINDOW_MS,
   * and the run records the bank (runs.triggered_by_tenant_id). Who asked comes from
   * the session, never from a header.
   */
  @Post('monitor/:regulator/run')
  @RunRateLimit()
  @RequireSession('signed-in')
  @HttpCode(200)
  async run(
    @Param('regulator') raw: string,
    @Query() query: Record<string, unknown>,
    @CurrentViewer() viewer: Viewer,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PipelineRunResult | RunStarted> {
    const { key } = await configOr404(this.configs, raw);
    const { wait } = parseOr400(runQuery, query);
    const tenantId = await this.authorise(viewer, key);
    const opts = { triggeredBy: viewer.email, trigger: 'manual' as const, triggeredByTenantId: tenantId };

    if (wait === 'true') return this.pipeline.run(key, opts);

    if (await this.pipeline.isRunning(key)) throw new ConflictException(`A run for '${key}' is already in progress`);
    const runId = randomUUID();
    this.pipeline.run(key, { ...opts, runId }).catch((e: unknown) => {
      this.log.error(`Background run ${runId} for ${key} failed: ${(e as Error)?.message ?? String(e)}`);
    });
    res.status(202);
    return { runId, regulator: key, status: 'started' };
  }

  /** Returns the bank id to record, or null for a platform admin. Throws when not allowed. */
  private async authorise(viewer: Viewer, key: string): Promise<string | null> {
    if (viewer.isPlatformAdmin) return null;
    if (!viewer.tenant || viewer.role !== 'admin') throw new ForbiddenException('Only a bank administrator can start a run.');
    if (viewer.regulators === 'all' || !viewer.regulators.includes(key) || !this.db) {
      throw new ForbiddenException('Your bank does not subscribe to this regulator.');
    }
    const active = await this.db.subscription.count({ where: { tenantId: viewer.tenant.id, regulatorKey: key, active: true } });
    if (!active) throw new ForbiddenException('This subscription is paused.');
    const recent = await this.db.run.findFirst({
      where: { regulator: key, triggeredByTenantId: viewer.tenant.id, startedAt: { gt: new Date(Date.now() - TENANT_RUN_WINDOW_MS) } },
      select: { startedAt: true },
    });
    if (recent) {
      throw new HttpException(
        `This regulator was run for your bank less than ${TENANT_RUN_WINDOW_MS / 60_000} minutes ago. Please wait before running it again.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return viewer.tenant.id;
  }
}
