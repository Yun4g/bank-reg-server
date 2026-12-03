import 'dotenv/config';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { appConfig } from './config/app.config';
import { FileLogger } from './common/file-logger';
import { MonitorService } from './monitor/monitor.service';


async function main() {
  const key = process.argv[2] ?? process.env.REGULATOR ?? '';
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: new FileLogger(appConfig().logFile),
  });
  try {
    await app.get(MonitorService).run(key, { triggeredBy: 'scheduler' });
  } finally {
    await app.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
