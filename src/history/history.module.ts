import { Global, Module } from '@nestjs/common';
import { appConfig } from '../config/app.config';
import { DB, Db } from '../db/database';
import { FileRunHistoryStore } from './file-run-history.store';
import { PostgresRunHistoryStore } from './postgres-run-history.store';
import { RUN_HISTORY, RunHistoryStore } from './run-record';

@Global()
@Module({
  providers: [
    {
      provide: RUN_HISTORY,
      inject: [DB],
      useFactory: (db: Db | null): RunHistoryStore =>
        db ? new PostgresRunHistoryStore(db) : FileRunHistoryStore.inDir(appConfig().stateDir),
    },
  ],
  exports: [RUN_HISTORY],
})
export class HistoryModule {}
