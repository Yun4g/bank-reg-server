import { Module } from '@nestjs/common';
import { IdentityController, TenantsAdminController } from './tenants.controller';
import { TenantsService } from './tenants.service';

@Module({
  controllers: [TenantsAdminController, IdentityController],
  providers: [TenantsService],
})
export class TenantsModule {}
