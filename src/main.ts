import 'dotenv/config';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { appConfig } from './config/app.config';
import { FileLogger } from './common/file-logger';
import { migrateToLatest } from './db/migrate-runner';


async function bootstrap() {
  const logger = new FileLogger(appConfig().logFile);
  const token = process.env.MONITOR_API_TOKEN ?? '';
 
  if (!token.trim()) {
    logger.error(
      'MONITOR_API_TOKEN is not set. The HTTP API will not start without it. ' +
        'Set it to a long random value (e.g. `openssl rand -hex 32`) and give the same value to the web app.',
      'Bootstrap',
    );
    process.exit(1);
  }
  if (token.length < 32) {
    new Logger('Bootstrap').warn('MONITOR_API_TOKEN is shorter than 32 characters; use a longer random value.');
  }


  const databaseUrl = process.env.DATABASE_URL ?? '';
  if (!databaseUrl.trim()) {
    logger.error(
      'DATABASE_URL is not set. The HTTP API needs PostgreSQL for tenants, users and run history.',
      'Bootstrap',
    );
    process.exit(1);
  }
  
  if ((process.env.MIGRATE_ON_START ?? 'true').toLowerCase() !== 'false') {
    const applied = await migrateToLatest(databaseUrl);
    if (applied.length) new Logger('Bootstrap').log(`Applied migrations: ${applied.join(', ')}`);
  }

  const app = await NestFactory.create(AppModule, { logger });
  app.enableShutdownHooks();
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
}

void bootstrap();
