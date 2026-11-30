import { ConflictException, Controller, Get, Headers, HttpCode, Logger, Post, Param, Query, Res } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { Response } from 'express';
import { z } from 'zod';
import { email, parseOr400, regulatorOr404 } from '../common/validation';
import { Public } from '../security/api-token.guard';
import { RunResult } from './item.types';
import { MonitorService } from './monitor.service';

const runQuery = z.object({ wait: z.enum(['true', 'false']).default('true') });

export interface RunStarted {
  runId: string;
  regulator: string;
  status: 'started';
}

/**
 * HTTP API. Every route except GET /health requires the header
 * `x-api-token: <MONITOR_API_TOKEN>` (enforced by the global ApiTokenGuard).
 * The scheduled GitHub Actions jobs use the CLI (dist/cli.js) instead.
 */
@Controller()
export class MonitorController {
  private readonly log = new Logger('MonitorApi');

  constructor(private readonly monitor: MonitorService) {}

  @Public()
  @Get('health')
  health() {
    return { status: 'ok' };
  }

  /**
   * Run one regulator.
   *   ?wait=true (default)  waits for the run and returns its summary (200).
   *   ?wait=false           starts it and returns { runId } at once (202);
   *                         follow it with GET /regulators/:key/status.
   * 409 if a run for this regulator is already in progress.
   * `x-triggered-by` (optional) is the email of the person who asked for it.
   */
  @Post('monitor/:regulator/run')
  @HttpCode(200)
  async run(
    @Param('regulator') raw: string,
    @Query() query: Record<string, unknown>,
    @Headers('x-triggered-by') triggeredByHeader: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RunResult | RunStarted> {
    const key = regulatorOr404(raw);
    const { wait } = parseOr400(runQuery, query);
    const triggeredBy =
      triggeredByHeader === undefined ? 'api' : parseOr400(email, triggeredByHeader);

    if (wait === 'true') return this.monitor.run(key, { triggeredBy });

    if (this.monitor.isRunning(key)) {
      throw new ConflictException(`A run for '${key}' is already in progress`);
    }
    const runId = randomUUID();
    // No await between the check above and this call, so nothing can slip in.
    this.monitor.run(key, { triggeredBy, runId }).catch((e: unknown) => {
      this.log.error(`Background run ${runId} for ${key} failed: ${(e as Error)?.message ?? String(e)}`);
    });
    res.status(202);
    return { runId, regulator: key, status: 'started' };
  }
}
