import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { ClientThrottlerGuard, throttlerOptions } from './security/rate-limit';
import { AuthModule } from './auth/auth.module';
import { DatabaseModule } from './db/database.module';
import { HistoryModule } from './history/history.module';
import { MonitorModule } from './monitor/monitor.module';
import { RegulatorDirectoryModule } from './regulators/regulator-directory.module';
import { ApiTokenGuard } from './security/api-token.guard';
import { TenantsModule } from './tenants/tenants.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';
import { MonitoringConfigModule } from './monitoring/monitoring-config.module';
import { MonitoringAdminModule } from './monitoring/monitoring-admin.module';
import { PipelineModule } from './pipeline/pipeline.module';


@Module({
  imports: [ThrottlerModule.forRoot(throttlerOptions), DatabaseModule, MonitoringConfigModule, AuthModule, HistoryModule, MonitorModule, TenantsModule, RegulatorDirectoryModule, SubscriptionsModule, MonitoringAdminModule, PipelineModule],
  providers: [
    { provide: APP_GUARD, useClass: ApiTokenGuard },
    { provide: APP_GUARD, useClass: ClientThrottlerGuard },
  ],
})
export class AppModule {}
