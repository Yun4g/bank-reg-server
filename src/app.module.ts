import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthModule } from './auth/auth.module';
import { DatabaseModule } from './db/database.module';
import { HistoryModule } from './history/history.module';
import { MonitorModule } from './monitor/monitor.module';
import { RegulatorDirectoryModule } from './regulators/regulator-directory.module';
import { ApiTokenGuard } from './security/api-token.guard';
import { TenantsModule } from './tenants/tenants.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';


@Module({
  imports: [DatabaseModule, AuthModule, HistoryModule, MonitorModule, TenantsModule, RegulatorDirectoryModule, SubscriptionsModule],
  providers: [{ provide: APP_GUARD, useClass: ApiTokenGuard }],
})
export class AppModule {}
