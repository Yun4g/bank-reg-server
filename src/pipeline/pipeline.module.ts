import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AuthModule } from '../auth/auth.module';
import { EmailService } from '../common/email-service';
import { EmailModule } from '../common/email.module';
import { MonitorController } from '../monitor/monitor.controller';
import { MonitorModule } from '../monitor/monitor.module';
import { RegulatorsController } from '../regulators/regulators.controller';
import { RunsController } from '../regulators/runs.controller';
import { AiUsageRecorder } from './ai-usage.recorder';
import { BriefingEmailBuilder } from './briefing-email.builder';
import { BriefingSender, createBriefingChannel } from './briefing-sender';
import { AdminDeliveriesController, TenantDeliveriesController } from './deliveries.controller';
import { DeliveriesQueryService } from './deliveries.service';
import { DeliveryService } from './delivery.service';
import { PipelineService } from './pipeline.service';
import { ProcessingService } from './processing.service';
import { BrevoWebhookController, RecipientHealthService, RecipientRevalidateController } from './recipient-health';
import { RunLockService } from './run-lock.service';
import { SchedulerService } from './scheduler.service';

@Module({
  imports: [ScheduleModule.forRoot(), MonitorModule, EmailModule, AuthModule],
  controllers: [MonitorController, RegulatorsController, RunsController, TenantDeliveriesController, AdminDeliveriesController, BrevoWebhookController, RecipientRevalidateController],
  providers: [
    AiUsageRecorder,
    BriefingEmailBuilder,
    { provide: BriefingSender, inject: [EmailService], useFactory: (email: EmailService) => new BriefingSender(createBriefingChannel(email)) },
    RunLockService,
    ProcessingService,
    DeliveryService,
    DeliveriesQueryService,
    PipelineService,
    SchedulerService,
    RecipientHealthService,
  ],
  exports: [PipelineService, DeliveryService, RunLockService],
})
export class PipelineModule {}
