import { Body,BadRequestException, Controller, Delete, Get, Headers, Param, Patch, Post, Put, Query, UseInterceptors, UploadedFile } from '@nestjs/common';
import { email, guid, parseOr400 } from '../common/validation';
import {
  addUserSchema,
  auditQuerySchema,
  AuditEntry,
  createTenantSchema,
  setRegulatorsSchema,
  TenantDetail,
  TenantSummary,
  updateTenantSchema,
  updateUserSchema,
} from './tenant.types';
import { TenantsService } from './tenants.service';
import { CreateTenantDto } from './dto/create-tenant.dto';
import { BrandingSchema } from './dto/tanant-branding.dto';
import { CurrentViewer, RequireSession } from 'src/auth/session.guard';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { Viewer } from 'src/auth/auth.types';


@Controller('admin')
export class TenantsAdminController {
  constructor(private readonly tenants: TenantsService) {}

  private actor(raw: string | undefined): string {
    return parseOr400(email, raw ?? '');
  }
  
  @Get('tenants')
  list(): Promise<TenantSummary[]> {
    return this.tenants.list();
  }


 
  @Post('tenants')
  create(@Body() body: CreateTenantDto, @Headers('x-actor') actor?: string): Promise<TenantDetail> {
    return this.tenants.create(parseOr400(createTenantSchema, body), this.actor(actor));
  }

  @Get('tenants/:id')
  get(@Param('id') id: string): Promise<TenantDetail> {
    return this.tenants.get(parseOr400(guid, id));
  }


  @Patch('tenants/:id')
  update(@Param('id') id: string, @Body() body: unknown, @Headers('x-actor') actor?: string): Promise<TenantDetail> {
    return this.tenants.update(parseOr400(guid, id), parseOr400(updateTenantSchema, body), this.actor(actor));
  }

  @Put('tenants/:id/regulators')
  setRegulators(@Param('id') id: string, @Body() body: unknown, @Headers('x-actor') actor?: string): Promise<TenantDetail> {
    const { regulators } = parseOr400(setRegulatorsSchema, body);
    return this.tenants.setRegulators(parseOr400(guid, id), regulators, this.actor(actor));
  }

  @Post('tenants/:id/users')
  addUser(@Param('id') id: string, @Body() body: unknown, @Headers('x-actor') actor?: string): Promise<TenantDetail> {
    return this.tenants.addUser(parseOr400(guid, id), parseOr400(addUserSchema, body), this.actor(actor));
  }

  @Patch('tenants/:id/users/:userId')
  updateUser(
    @Param('id') id: string,
    @Param('userId') userId: string,
    @Body() body: unknown,
    @Headers('x-actor') actor?: string,
  ): Promise<TenantDetail> {
    return this.tenants.updateUser(parseOr400(guid, id), parseOr400(guid, userId), parseOr400(updateUserSchema, body), this.actor(actor));
  }


  @Post('tenants/:id/users/:userId/invitation')
  resendInvitation(@Param('id') id: string, @Param('userId') userId: string, @Headers('x-actor') actor?: string): Promise<TenantDetail> {
    return this.tenants.resendInvitation(parseOr400(guid, id), parseOr400(guid, userId), this.actor(actor));
  }

  @Delete('tenants/:id/users/:userId')
  removeUser(@Param('id') id: string, @Param('userId') userId: string, @Headers('x-actor') actor?: string): Promise<TenantDetail> {
    return this.tenants.removeUser(parseOr400(guid, id), parseOr400(guid, userId), this.actor(actor));
  }

  @Get('audit')
  audit(@Query() query: Record<string, unknown>): Promise<AuditEntry[]> {
    const q = parseOr400(auditQuerySchema, query);
    return this.tenants.auditLog(q.limit, q.tenantId);
  }

  @Post('Logo')
  @RequireSession('tenant-admin')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: {
        fileSize: 2 * 1024 * 1024, // 2MB
      },
      fileFilter: (req, file, callback) => {
        const allowed = [
          'image/png',
          'image/jpeg',
          'image/webp',
        ];

        if (!allowed.includes(file.mimetype)) {
          return callback(
            new BadRequestException('Unsupported image format'),
            false,
          );
        }

        callback(null, true);
      },
    }),
  )
  async uploadLogoFile(
     @CurrentViewer() viewer: Viewer,
      @UploadedFile() file: Express.Multer.File,
  ){
    return this.tenants.uploadLogoFile(file, viewer.tenant?.id ?? '');
   }

  @Post('/branding')
   tanantBranding(@Body() body: unknown) {
    const b = parseOr400(BrandingSchema, body);
    return this.tenants.addTenantBranding(b);

   }
}
