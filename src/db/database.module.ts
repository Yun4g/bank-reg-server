import { Global, Inject, Logger, Module, OnApplicationShutdown, Optional } from '@nestjs/common';
import { createDb, DB, Db } from './database';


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
      await this.db.$disconnect().catch((e: unknown) => new Logger('Database').error(String(e)));
    }
  }
}
