import { Injectable, InternalServerErrorException, ServiceUnavailableException } from '@nestjs/common';
import { UploadApiResponse, v2 as cloudinary } from 'cloudinary';

/**
 * Uploads tenant logos to Cloudinary. Configured from CLOUDINARY_CLOUD_NAME,
 * CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET; without them an upload is a
 * 503 and the rest of the app runs normally.
 */
@Injectable()
export class CloudinaryService {
  private readonly configured: boolean;

  constructor() {
    const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = process.env;
    this.configured = !!(CLOUDINARY_CLOUD_NAME && CLOUDINARY_API_KEY && CLOUDINARY_API_SECRET);
    if (this.configured) {
      cloudinary.config({
        cloud_name: CLOUDINARY_CLOUD_NAME,
        api_key: CLOUDINARY_API_KEY,
        api_secret: CLOUDINARY_API_SECRET,
        secure: true,
      });
    }
  }

  async uploadLogo(file: Express.Multer.File, tenantId: string): Promise<{ url: string; publicId: string }> {
    if (!this.configured) throw new ServiceUnavailableException('Logo upload is not configured (CLOUDINARY_* settings).');
    try {
      const result = await new Promise<UploadApiResponse>((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          {
            // One logo per bank: a new upload replaces the previous one.
            folder: `tenants/${tenantId}`,
            public_id: 'logo',
            overwrite: true,
            invalidate: true,
            resource_type: 'image',
            allowed_formats: ['png', 'jpg', 'jpeg', 'webp'],
            transformation: [{ width: 500, height: 500, crop: 'limit' }],
          },
          (error, res) => (error || !res ? reject(error ?? new Error('empty response')) : resolve(res)),
        );
        stream.end(file.buffer);
      });
      return { url: result.secure_url, publicId: result.public_id };
    } catch {
      throw new InternalServerErrorException('Unable to upload logo');
    }
  }
}
