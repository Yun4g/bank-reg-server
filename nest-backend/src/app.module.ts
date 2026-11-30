import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { MonitorModule } from './monitor/monitor.module';
import { ApiTokenGuard } from './security/api-token.guard';

@Module({
  imports: [MonitorModule],
  providers: [{ provide: APP_GUARD, useClass: ApiTokenGuard }],
})
export class AppModule {}
