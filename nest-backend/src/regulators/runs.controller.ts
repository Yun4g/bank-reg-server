import { Controller, Get, Inject, NotFoundException, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { guid, parseOr400, regulatorOr404 } from '../common/validation';
import { RUN_HISTORY, RunHistoryStore, RunRecord } from '../history/run-record';

const listQuery = z.object({
  regulator: z.string().optional(),
  /** Comma-separated keys, used by the web app to scope to a tenant's regulators. */
  regulators: z.string().optional(),
  limit: z.coerce.number().int('must be a whole number').min(1).max(200).default(50),
});

/** Run history endpoints. All need the API token. */
@Controller('runs')
export class RunsController {
  constructor(@Inject(RUN_HISTORY) private readonly history: RunHistoryStore) {}

  /** GET /runs?regulator=ghana&limit=50 (newest first; limit 1-200, default 50). */
  @Get()
  async list(@Query() query: Record<string, unknown>): Promise<RunRecord[]> {
    const q = parseOr400(listQuery, query);
    let regulators: string[] | undefined;
    if (q.regulator !== undefined) regulators = [regulatorOr404(q.regulator)];
    if (q.regulators !== undefined) {
      const keys = q.regulators.split(',').map((k) => k.trim()).filter(Boolean).map(regulatorOr404);
      regulators = regulators ? regulators.filter((k) => keys.includes(k)) : keys;
    }
    return this.history.list({ regulators, limit: q.limit });
  }

  @Get(':id')
  async one(@Param('id') raw: string): Promise<RunRecord> {
    const id = parseOr400(guid, raw);
    const run = await this.history.get(id);
    if (!run) throw new NotFoundException(`No run with id ${id}`);
    return run;
  }
}
