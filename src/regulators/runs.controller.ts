import { Controller, Get, Inject, NotFoundException, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { Viewer } from '../auth/auth.types';
import { CurrentViewer, RequireSession } from '../auth/session.guard';
import { guid, parseOr400 } from '../common/validation';
import { configOr404, REGULATOR_CONFIG, RegulatorConfigSource } from '../monitoring/regulator-config.source';
import { RUN_HISTORY, RunHistoryStore, RunRecord } from '../history/run-record';

const listQuery = z.object({
  regulator: z.string().optional(),
  regulators: z.string().optional(),
  limit: z.coerce.number().int('must be a whole number').min(1).max(200).default(50),
});

/**
 * What a bank sees of a run: the shared outcome and counts of a regulator it
 * subscribes to. Who started it is shown only for its own "Run now"; the legacy
 * routing (recipients) and sent titles are platform-only.
 */
export function forTenant(run: RunRecord, tenantId: string): RunRecord {
  const own = run.triggeredByTenantId === tenantId;
  return {
    ...run,
    titlesSent: [],
    routing: null,
    error: run.error ? 'The run failed. The platform team has been notified.' : null,
    triggeredBy: own ? run.triggeredBy : run.trigger === 'manual' ? 'another user' : run.triggeredBy === 'scheduler' ? 'scheduler' : 'platform',
    triggeredByTenantId: own ? tenantId : null,
  };
}

/**
 * Run history (Phase 8). Platform admins see every run in full. Bank users see
 * only runs of the regulators their bank subscribes to, with platform-only
 * detail removed (forTenant). The bank always comes from the session.
 */
@Controller('runs')
@RequireSession('signed-in')
export class RunsController {
  constructor(
    @Inject(RUN_HISTORY) private readonly history: RunHistoryStore,
    @Inject(REGULATOR_CONFIG) private readonly configs: RegulatorConfigSource,
  ) {}

  private async known(raw: string): Promise<string> {
    return (await configOr404(this.configs, raw)).key;
  }

  @Get()
  async list(@Query() query: Record<string, unknown>, @CurrentViewer() viewer: Viewer): Promise<RunRecord[]> {
    const q = parseOr400(listQuery, query);
    let regulators: string[] | undefined;
    if (q.regulator !== undefined) regulators = [await this.known(q.regulator)];
    if (q.regulators !== undefined) {
      const keys: string[] = [];
      for (const k of q.regulators.split(',').map((x) => x.trim()).filter(Boolean)) keys.push(await this.known(k));
      regulators = regulators ? regulators.filter((k) => keys.includes(k)) : keys;
    }
    if (viewer.isPlatformAdmin) return this.history.list({ regulators, limit: q.limit });

    const tenantId = viewer.tenant?.id;
    const own = viewer.regulators === 'all' ? [] : viewer.regulators;
    if (!tenantId || !own.length) return [];
    const allowed = regulators ? regulators.filter((k) => own.includes(k)) : own;
    const runs = await this.history.list({ regulators: allowed, limit: q.limit });
    return runs.map((r) => forTenant(r, tenantId));
  }

  @Get(':id')
  async one(@Param('id') raw: string, @CurrentViewer() viewer: Viewer): Promise<RunRecord> {
    const id = parseOr400(guid, raw);
    const run = await this.history.get(id);
    if (!run) throw new NotFoundException(`No run with id ${id}`);
    if (viewer.isPlatformAdmin) return run;
    const own = viewer.regulators === 'all' ? [] : viewer.regulators;
    // Same answer as a missing run: never reveal that another bank's run exists.
    if (!viewer.tenant || !own.includes(run.regulator)) throw new NotFoundException(`No run with id ${id}`);
    return forTenant(run, viewer.tenant.id);
  }
}
