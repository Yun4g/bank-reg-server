import { Global, Logger, Module } from '@nestjs/common';
import { DB, Db } from '../db/database';
import { createRegulatorConfigSource, REGULATOR_CONFIG } from './regulator-config.source';

/** Provides REGULATOR_CONFIG everywhere: the database when there is one, else the code file. */
@Global()
@Module({
  providers: [
    {
      provide: REGULATOR_CONFIG,
      inject: [DB],
      useFactory: async (db: Db | null) => {
        const source = createRegulatorConfigSource(db);
        if (db) {
          // A database without monitoring configuration means every run would be
          // "unknown regulator": say so loudly instead of failing quietly later.
          const count = await db.regulatorMonitor.count().catch(() => null);
          if (count === 0) {
            new Logger('RegulatorConfig').error(
              'regulator_monitors is empty: no regulator can be monitored. Run `npm run monitors:import` once.',
            );
          }
        }
        return source;
      },
    },
  ],
  exports: [REGULATOR_CONFIG],
})
export class MonitoringConfigModule {}
