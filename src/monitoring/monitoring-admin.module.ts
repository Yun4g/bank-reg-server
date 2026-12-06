import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MonitorModule } from '../monitor/monitor.module';
import { KeywordRulesService } from './keyword-rules.service';
import { KeywordRulesAdminController, MonitorsAdminController, MyKeywordRulesController } from './monitoring-admin.controller';
import { MonitorsAdminService } from './monitors-admin.service';

@Module({
  imports: [AuthModule, MonitorModule],
  controllers: [MonitorsAdminController, KeywordRulesAdminController, MyKeywordRulesController],
  providers: [MonitorsAdminService, KeywordRulesService],
})
export class MonitoringAdminModule {}
