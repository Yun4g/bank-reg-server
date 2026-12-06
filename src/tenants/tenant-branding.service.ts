import { BadRequestException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { DB, Db } from '../db/database';
import { TenantBranding, UpdateBrandingDto } from './dto/tenant-branding.dto';

const FIELDS = ['displayName', 'logoUrl', 'primaryColor', 'secondaryColor', 'footerText', 'subjectPrefix'] as const;

type BrandingRow = Record<(typeof FIELDS)[number], string | null> & { updatedAt: Date };

function toView(row: BrandingRow | null): TenantBranding {
  if (!row) {
    return {
      displayName: null,
      logoUrl: null,
      primaryColor: null,
      secondaryColor: null,
      footerText: null,
      subjectPrefix: null,
      isDefault: true,
      updatedAt: null,
    };
  }
  return {
    displayName: row.displayName,
    logoUrl: row.logoUrl,
    primaryColor: row.primaryColor,
    secondaryColor: row.secondaryColor,
    footerText: row.footerText,
    subjectPrefix: row.subjectPrefix,
    isDefault: FIELDS.every((f) => row[f] === null),
    updatedAt: row.updatedAt.toISOString(),
  };
}


export function isLogoImage(buf: Buffer): boolean {
  if (buf.length < 12) return false;
  const png = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const webp = buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP';
  return png || jpeg || webp;
}


@Injectable()
export class TenantBrandingService {
  constructor(
    @Inject(DB) private readonly maybeDb: Db | null,
    private readonly cloudinary: CloudinaryService,
  ) {}

  private get db(): Db {
    if (!this.maybeDb) throw new ServiceUnavailableException('DATABASE_URL is not configured.');
    return this.maybeDb;
  }

  async get(tenantId: string): Promise<TenantBranding> {
    return toView(await this.db.tenantBranding.findUnique({ where: { tenantId } }));
  }

  /** Replaces the branding; omitted fields go back to the default (null). */
  async replace(tenantId: string, actor: string, input: UpdateBrandingDto): Promise<TenantBranding> {
    const data = Object.fromEntries(FIELDS.map((f) => [f, input[f] ?? null])) as Record<(typeof FIELDS)[number], string | null>;
    return this.save(tenantId, actor, data, 'tenant.branding_updated');
  }


  async uploadLogo(tenantId: string, actor: string, file: Express.Multer.File | undefined): Promise<TenantBranding> {
    if (!file) throw new BadRequestException('No file uploaded (multipart field "file").');
    if (!isLogoImage(file.buffer)) throw new BadRequestException('The file is not a PNG, JPEG or WebP image.');
    const { url } = await this.cloudinary.uploadLogo(file, tenantId);
    return this.save(tenantId, actor, { logoUrl: url }, 'tenant.branding_logo_uploaded');
  }

  private async save(
    tenantId: string,
    actor: string,
    data: Partial<Record<(typeof FIELDS)[number], string | null>>,
    action: string,
  ): Promise<TenantBranding> {
    const row = await this.db.$transaction(async (tx) => {
      const saved = await tx.tenantBranding.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data });
      await tx.auditLog.create({ data: { actor, action, tenantId, details: data } });
      return saved;
    });
    return toView(row);
  }
}
