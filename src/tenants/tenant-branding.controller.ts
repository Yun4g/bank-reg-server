import { BadRequestException, Body, Controller, Get, HttpCode, Post, Put, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { Viewer } from '../auth/auth.types';
import { CurrentViewer, RequireSession, tenantIdOf } from '../auth/session.guard';
import { parseOr400 } from '../common/validation';
import { LOGO_MIME_TYPES, MAX_LOGO_BYTES, TenantBranding, updateBrandingSchema } from './dto/tenant-branding.dto';
import { TenantBrandingService } from './tenant-branding.service';

/**
 * The signed-in bank's email branding. Any user of the bank can read it;
 * only its admins can change it. The bank always comes from the session.
 */
@Controller('tenant/branding')
export class TenantBrandingController {
  constructor(private readonly branding: TenantBrandingService) {}

  @Get()
  @RequireSession('tenant')
  get(@CurrentViewer() viewer: Viewer): Promise<TenantBranding> {
    return this.branding.get(tenantIdOf(viewer));
  }

  @Put()
  @RequireSession('tenant-admin')
  replace(@CurrentViewer() viewer: Viewer, @Body() body: unknown): Promise<TenantBranding> {
    return this.branding.replace(tenantIdOf(viewer), viewer.email, parseOr400(updateBrandingSchema, body ?? {}));
  }

  /** multipart/form-data, field "file": PNG, JPEG or WebP up to 2 MB. Stores the URL as logoUrl. */
  @Post('logo')
  @HttpCode(200)
  @RequireSession('tenant-admin')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_LOGO_BYTES, files: 1 },
      fileFilter: (_req, file, callback) => {
        if (!(LOGO_MIME_TYPES as readonly string[]).includes(file.mimetype)) {
          return callback(new BadRequestException('Use a PNG, JPEG or WebP image.'), false);
        }
        callback(null, true);
      },
    }),
  )
  uploadLogo(@CurrentViewer() viewer: Viewer, @UploadedFile() file: Express.Multer.File | undefined): Promise<TenantBranding> {
    return this.branding.uploadLogo(tenantIdOf(viewer), viewer.email, file);
  }
}
