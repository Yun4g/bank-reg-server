import { z } from 'zod';

const hexColor = z
  .string()
  .trim()
  .regex(/^#[0-9A-Fa-f]{6}$/, 'use a #RRGGBB colour')
  .transform((c) => c.toUpperCase());

const text = (max: number) => z.string().trim().min(1).max(max);

/**
 * PUT /tenant/branding (bank admin). Replaces the bank's branding: a field
 * left out or null goes back to the platform default. The bank is always the
 * one in the caller's session; a tenant id is never accepted.
 *
 * Every value ends up in email HTML, so colours are strictly #RRGGBB and the
 * logo must be an https URL.
 */
export const updateBrandingSchema = z.strictObject({
  /** Shown in the email header and signature: 'Access Bank'. */
  displayName: text(120).nullable().optional(),
  /** https URL of a PNG/JPEG/WebP logo; normally set by POST /tenant/branding/logo. */
  logoUrl: z
    .string()
    .trim()
    .max(500)
    .url()
    .refine((u) => u.startsWith('https://'), 'must be an https URL')
    .nullable()
    .optional(),
  primaryColor: hexColor.nullable().optional(),
  secondaryColor: hexColor.nullable().optional(),
  /** One or two sentences at the foot of every email. */
  footerText: text(500).nullable().optional(),
  /** Added to every subject line: '[Access Reg Watch]'. */
  subjectPrefix: text(40).nullable().optional(),
});
export type UpdateBrandingDto = z.infer<typeof updateBrandingSchema>;

/** GET/PUT /tenant/branding and POST /tenant/branding/logo response. */
export interface TenantBranding {
  displayName: string | null;
  logoUrl: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  footerText: string | null;
  subjectPrefix: string | null;
  /** True while the bank has saved nothing: emails use the platform defaults. */
  isDefault: boolean;
  updatedAt: string | null;
}

/** Most bytes a logo upload may have. */
export const MAX_LOGO_BYTES = 2 * 1024 * 1024;
export const LOGO_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
