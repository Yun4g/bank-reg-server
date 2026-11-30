import {
  Controller,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { REGULATORS } from '../config/regulators.config';
import { MonitorService } from './monitor.service';

/**
 * HTTP API. Optional: the scheduled GitHub Actions jobs use the CLI
 * (dist/cli.js) instead. If MONITOR_API_TOKEN is set, triggering a run
 * requires the header  x-api-token: <token>.
 */
@Controller()
export class MonitorController {
  constructor(private readonly monitor: MonitorService) {}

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
  async run(@Param('regulator') regulator: string, @Headers('x-api-token') token?: string) {
    const expected = process.env.MONITOR_API_TOKEN;
    if (expected && token !== expected) throw new UnauthorizedException('Invalid or missing x-api-token');
    const key = regulator.trim().toLowerCase();
    if (!REGULATORS[key]) {
      throw new NotFoundException(
        `Unknown regulator '${key}'. Available: ${Object.keys(REGULATORS).sort().join(', ')}`,
      );
    }
    return this.monitor.run(key);
  }
}
