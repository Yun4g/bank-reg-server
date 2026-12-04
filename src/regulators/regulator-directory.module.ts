import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AdminDirectoryController, DirectoryController} from './directory/directory.controller';
import { DirectoryService } from './directory/directory.service';
import { RegulatorDiscoveryService } from './requests/discovery.service';
import { AdminRegulatorRequestsController, MyRegulatorRequestsController } from './requests/requests.controller';
import { RegulatorRequestsService } from './requests/requests.service';

@Module({
  imports: [AuthModule],
  controllers: [
    DirectoryController,
    AdminDirectoryController,
    MyRegulatorRequestsController,
    AdminRegulatorRequestsController,
  ],
  providers: [DirectoryService, RegulatorRequestsService, RegulatorDiscoveryService],
})
export class RegulatorDirectoryModule {}
