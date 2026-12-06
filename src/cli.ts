import 'dotenv/config';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { appConfig } from './config/app.config';
import { FileLogger } from './common/file-logger';
import { PipelineService } from './pipeline/pipeline.service';


async function main() {
  const key = process.argv[2] ?? process.env.REGULATOR ?? '';
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: new FileLogger(appConfig().logFile),
  });
  try {
    // Runs through the pipeline switch, so a regulator on the database pipeline is
    // never also run by the legacy path (and the run lock covers the CLI too).
    const result = await app.get(PipelineService).run(key, { triggeredBy: 'scheduler', trigger: 'cli' });
    if (result.pipeline === 'database' && process.env.GITHUB_ACTIONS) {
      console.warn(`${key} is on the database pipeline; disable its GitHub workflow (see docs/phases/CUTOVER_RUNBOOK.md).`);
    }
  } finally {
    await app.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
