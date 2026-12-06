import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { TenantProfileController } from './tenant-profile.controller';
import { TenantProfileService } from './tenant-profile.service';
import { TenantsAdminController } from './tenants.controller';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { TenantsService } from './tenants.service';
import { TenantBrandingController } from './tenant-branding.controller';
import { TenantBrandingService } from './tenant-branding.service';
import { TenantExportController, TenantExportService } from './tenant-export';

@Module({
  imports: [AuthModule],
  controllers: [TenantsAdminController, TenantProfileController, TenantBrandingController, TenantExportController],
  providers: [TenantsService, TenantProfileService, TenantBrandingService, CloudinaryService, TenantExportService],
})
export class TenantsModule {}
