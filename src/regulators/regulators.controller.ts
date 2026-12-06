import { Controller, Get, Inject, Logger, Param } from '@nestjs/common';
import { appConfig } from '../config/app.config';
import { configOr404, REGULATOR_CONFIG, RegulatorConfigSource } from '../monitoring/regulator-config.source';
import { RUN_HISTORY, RunHistoryStore, RunRecord } from '../history/run-record';
import { RequireSession } from '../auth/session.guard';
import { DB, Db } from '../db/database';
import { PipelineService } from '../pipeline/pipeline.service';
import { StateService } from '../monitor/state.service';
import { RegulatorSummary, summarize } from './regulator-summary';


export interface RegulatorStatus {
  regulator: string;
  inProgress: boolean;
  lastRun: RunRecord | null;
  seenCount: number | null;
  testMode: boolean;
  /** Which pipeline runs this regulator (legacy | shadow | database). */
  pipeline: string;
}


/** Technical monitoring details (sources, masked mailboxes): platform admins only (Phase 8). */
@Controller('regulators')
@RequireSession('platform-admin')
export class RegulatorsController {
  private readonly log = new Logger('Regulators');

  constructor(
    private readonly pipeline: PipelineService,
    @Inject(DB) private readonly db: Db | null,
    private readonly state: StateService,
    @Inject(RUN_HISTORY) private readonly history: RunHistoryStore,
    @Inject(REGULATOR_CONFIG) private readonly configs: RegulatorConfigSource,
  ) {}


  @Get()
  async list(): Promise<RegulatorSummary[]> {
    const out: RegulatorSummary[] = [];
    for (const key of await this.configs.keys()) {
      const reg = await this.configs.get(key);
      if (reg) out.push(summarize(key, reg));
    }
    return out;
  }

  @Get(':key')
  async one(@Param('key') raw: string): Promise<RegulatorSummary> {
    const { key, reg } = await configOr404(this.configs, raw);
    return summarize(key, reg);
  }
 
  @Get(':key/status')
  async status(@Param('key') raw: string): Promise<RegulatorStatus> {
    const { key, reg } = await configOr404(this.configs, raw);
    const [lastRun] = await this.history.list({ regulators: [key], limit: 1 });
    const mode = await this.pipeline.modeOf(key);
    let seenCount: number | null = null;
    try {
      seenCount =
        mode === 'legacy' || !this.db
          ? this.state.load(reg.stateFile).size
          : await this.db.publication.count({ where: { regulatorKey: key } });
    } catch (e) {
      this.log.error(`Could not read seen list for ${key}: ${String(e)}`);
    }
    return {
      regulator: key,
      inProgress: await this.pipeline.isRunning(key),
      lastRun: lastRun ?? null,
      seenCount,
      testMode: appConfig().testMode,
      pipeline: mode,
    };
  }
}
