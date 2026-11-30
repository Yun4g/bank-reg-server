import { Controller, Get, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import { REGULATORS } from '../config/regulators.config';
import { Public } from '../security/api-token.guard';
import { MonitorService } from './monitor.service';

/**
 * HTTP API. Every route except GET /health requires the header
 * `x-api-token: <MONITOR_API_TOKEN>` (enforced by the global ApiTokenGuard).
 * The scheduled GitHub Actions jobs use the CLI (dist/cli.js) instead.
 */
@Controller()
export class MonitorController {
  constructor(private readonly monitor: MonitorService) {}

  @Public()
  @Get('health')
  health() {
    return { status: 'ok' };
  }

  @Get('regulators')
  regulators() {
    return this.monitor.listRegulators();
  }

  @Post('monitor/:regulator/run')
  @HttpCode(200)
  async run(@Param('regulator') regulator: string) {
    const key = regulator.trim().toLowerCase();
    if (!REGULATORS[key]) {
      throw new NotFoundException(
        `Unknown regulator '${key}'. Available: ${Object.keys(REGULATORS).sort().join(', ')}`,
      );
    }
    return this.monitor.run(key);
  }
}
