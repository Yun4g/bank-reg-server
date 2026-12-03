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


@Controller()
export class MonitorController {
  private readonly log = new Logger('MonitorApi');

  constructor(private readonly monitor: MonitorService) {}

  @Public()
  @Get('health')
  health() {
    return { status: 'ok' };
  }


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

    this.monitor.run(key, { triggeredBy, runId }).catch((e: unknown) => {
      this.log.error(`Background run ${runId} for ${key} failed: ${(e as Error)?.message ?? String(e)}`);
    });
    res.status(202);
    return { runId, regulator: key, status: 'started' };
  }
}
