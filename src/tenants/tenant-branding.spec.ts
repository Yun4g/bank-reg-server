import { BadRequestException } from '@nestjs/common';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { Db } from '../db/database';
import { describeIfDb, openTestDb } from '../test-utils/db';
import { describe, expect, it, jest } from '@jest/globals';
import { isLogoImage, TenantBrandingService } from './tenant-branding.service';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]);
const file = (buffer: Buffer) => ({ buffer, mimetype: 'image/png', size: buffer.length }) as Express.Multer.File;

describe('logo file check', () => {
  it('accepts real PNG, JPEG and WebP bytes', () => {
    expect([PNG, JPEG, WEBP].map(isLogoImage)).toEqual([true, true, true]);
  });

  it('rejects anything else, whatever the declared type', () => {
    expect(isLogoImage(Buffer.from('<svg onload="alert(1)"></svg>'))).toBe(false);
    expect(isLogoImage(Buffer.from('GIF89a......'))).toBe(false);
    expect(isLogoImage(Buffer.alloc(4))).toBe(false);
  });
});

describeIfDb('Tenant branding (needs TEST_DATABASE_URL)', () => {
  let db: Db;
  let branding: TenantBrandingService;
  const uploads: string[] = [];
  const cloudinary = {
    uploadLogo: async (_f: Express.Multer.File, tenantId: string) => {
      uploads.push(tenantId);
      return { url: `https://res.cloudinary.test/tenants/${tenantId}/logo.png`, publicId: `tenants/${tenantId}/logo` };
    },
  } as unknown as CloudinaryService;

  beforeAll(async () => {
    db = await openTestDb();
    branding = new TenantBrandingService(db, cloudinary);
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  beforeEach(async () => {
    uploads.length = 0;
    await db.$executeRaw`truncate tenant_branding, tenants, audit_log cascade`;
  });

  const tenant = (slug: string) => db.tenant.create({ data: { slug, name: slug.toUpperCase() } });

  it('starts at the defaults, saves, and saves again (upsert, no duplicate-key error)', async () => {
    const t = await tenant('bank-a');
    expect(await branding.get(t.id)).toMatchObject({ isDefault: true, updatedAt: null, displayName: null });

    await branding.replace(t.id, 'a@a.test', { displayName: 'Bank A', primaryColor: '#FF6600' });
    const second = await branding.replace(t.id, 'a@a.test', { displayName: 'Bank A Group', subjectPrefix: '[Reg Watch]' });

    // PUT replaces: primaryColor was left out, so it is back to the default.
    expect(second).toMatchObject({ displayName: 'Bank A Group', subjectPrefix: '[Reg Watch]', primaryColor: null, isDefault: false });
    expect(await db.tenantBranding.count()).toBe(1);
    expect(await db.auditLog.count({ where: { tenantId: t.id, action: 'tenant.branding_updated' } })).toBe(2);

    expect(await branding.replace(t.id, 'a@a.test', {})).toMatchObject({ isDefault: true });
  });

  it('stores an uploaded logo without touching the other fields', async () => {
    const t = await tenant('bank-a');
    await branding.replace(t.id, 'a@a.test', { displayName: 'Bank A' });
    const after = await branding.uploadLogo(t.id, 'a@a.test', file(PNG));
    expect(after).toMatchObject({ displayName: 'Bank A', logoUrl: `https://res.cloudinary.test/tenants/${t.id}/logo.png` });
    expect(uploads).toEqual([t.id]);
  });

  it('refuses a missing or fake image before uploading anything', async () => {
    const t = await tenant('bank-a');
    await expect(branding.uploadLogo(t.id, 'a@a.test', undefined)).rejects.toBeInstanceOf(BadRequestException);
    await expect(branding.uploadLogo(t.id, 'a@a.test', file(Buffer.from('<svg/>.......')))).rejects.toBeInstanceOf(BadRequestException);
    expect(uploads).toEqual([]);
  });

  it('keeps each bank\'s branding separate', async () => {
    const a = await tenant('bank-a');
    const b = await tenant('bank-b');
    await branding.replace(a.id, 'a@a.test', { displayName: 'Bank A' });
    expect(await branding.get(b.id)).toMatchObject({ isDefault: true });
  });
});
