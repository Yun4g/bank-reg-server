import 'dotenv/config';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { appConfig } from './config/app.config';
import { FileLogger } from './common/file-logger';
import { MonitorService } from './monitor/monitor.service';

/**
 * One-shot run, the direct replacement for `python group_monitor.py`:
 *
 *     REGULATOR=ghana node dist/cli.js
 *     node dist/cli.js ghana
 *
 * Exits non-zero if the run throws (e.g. the email could not be sent),
 * so a scheduled CI job shows as failed.
 */
async function main() {
  const key = process.argv[2] ?? process.env.REGULATOR ?? '';
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: new FileLogger(appConfig().logFile),
  });
  try {
    // Scheduled runs are recorded in the run history as "scheduler".
    await app.get(MonitorService).run(key, { triggeredBy: 'scheduler' });
  } finally {
    await app.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
