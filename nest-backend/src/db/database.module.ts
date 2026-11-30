import { Global, Inject, Logger, Module, OnApplicationShutdown, Optional } from '@nestjs/common';
import { createDb, DB, Db } from './database';

/**
 * Provides the Kysely instance under the DB token, or null when DATABASE_URL
 * is unset (the CLI can run without a database). Migrations are applied by
 * main.ts at HTTP start-up and by `npm run migrate`, never by the CLI.
 */
@Global()
@Module({
  providers: [
    {
      provide: DB,
      useFactory: (): Db | null => {
        const url = process.env.DATABASE_URL;
        return url ? createDb(url) : null;
      },
    },
  ],
  exports: [DB],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Optional() @Inject(DB) private readonly db: Db | null) {}

  async onApplicationShutdown() {
    if (this.db) {
      await this.db.destroy().catch((e: unknown) => new Logger('Database').error(String(e)));
    }
  }
}
