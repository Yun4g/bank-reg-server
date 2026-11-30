import { Controller, Get, Inject, Logger, Param } from '@nestjs/common';
import { appConfig } from '../config/app.config';
import { REGULATORS } from '../config/regulators.config';
import { regulatorOr404 } from '../common/validation';
import { RUN_HISTORY, RunHistoryStore, RunRecord } from '../history/run-record';
import { MonitorService } from '../monitor/monitor.service';
import { StateService } from '../monitor/state.service';
import { RegulatorSummary, summarize } from './regulator-summary';

export interface RegulatorStatus {
  regulator: string;
  inProgress: boolean;
  lastRun: RunRecord | null;
  /** Items in this server's seen_<country>.json, or null if it cannot be read. */
  seenCount: number | null;
  /** Whether runs started from this server are capped at 3 items. */
  testMode: boolean;
}

/** Read-only regulator endpoints. All need the API token. */
@Controller('regulators')
export class RegulatorsController {
  private readonly log = new Logger('Regulators');

  constructor(
    private readonly monitor: MonitorService,
    private readonly state: StateService,
    @Inject(RUN_HISTORY) private readonly history: RunHistoryStore,
  ) {}

  @Get()
  list(): RegulatorSummary[] {
    return Object.keys(REGULATORS).map(summarize);
  }

  @Get(':key')
  one(@Param('key') raw: string): RegulatorSummary {
    return summarize(regulatorOr404(raw));
  }

  @Get(':key/status')
  async status(@Param('key') raw: string): Promise<RegulatorStatus> {
    const key = regulatorOr404(raw);
    const [lastRun] = await this.history.list({ regulators: [key], limit: 1 });
    let seenCount: number | null = null;
    try {
      seenCount = this.state.load(REGULATORS[key].stateFile).size;
    } catch (e) {
      this.log.error(`Could not read seen list for ${key}: ${String(e)}`);
    }
    return {
      regulator: key,
      inProgress: this.monitor.isRunning(key),
      lastRun: lastRun ?? null,
      seenCount,
      testMode: appConfig().testMode,
    };
  }
}
