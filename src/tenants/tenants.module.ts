import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { TenantProfileController } from './tenant-profile.controller';
import { TenantProfileService } from './tenant-profile.service';
import { TenantsAdminController } from './tenants.controller';
import { TenantsService } from './tenants.service';

@Module({
  imports: [AuthModule],
  controllers: [TenantsAdminController, TenantProfileController],
  providers: [TenantsService, TenantProfileService],
})
export class TenantsModule {}
