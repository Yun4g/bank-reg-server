import 'dotenv/config';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { appConfig } from './config/app.config';
import { FileLogger } from './common/file-logger';
import { createDb, migrateToLatest } from './db/database';

/**
 * HTTP server. Refuses to start without MONITOR_API_TOKEN, because every
 * endpoint except GET /health is protected by it, and without DATABASE_URL,
 * because tenants, users and run history live in PostgreSQL. Pending
 * migrations are applied before listening (set MIGRATE_ON_START=false to
 * skip). The CLI (cli.ts) does not go through here and needs neither.
 */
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
    const db = createDb(databaseUrl);
    try {
      const applied = await migrateToLatest(db);
      if (applied.length) new Logger('Bootstrap').log(`Applied migrations: ${applied.join(', ')}`);
    } finally {
      await db.destroy();
    }
  }

  const app = await NestFactory.create(AppModule, { logger });
  app.enableShutdownHooks();
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
}

void bootstrap();
