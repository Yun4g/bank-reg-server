import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { DatabaseModule } from './db/database.module';
import { HistoryModule } from './history/history.module';
import { MonitorModule } from './monitor/monitor.module';
import { ApiTokenGuard } from './security/api-token.guard';
import { TenantsModule } from './tenants/tenants.module';

@Module({
  imports: [DatabaseModule, HistoryModule, MonitorModule, TenantsModule],
  providers: [{ provide: APP_GUARD, useClass: ApiTokenGuard }],
})
export class AppModule {}
