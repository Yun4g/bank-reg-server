import { z } from 'zod';

const text = (max: number) => z.string().trim().min(1).max(max);

/**
 * PATCH /tenant/profile (tenant admin).
 *
 * The tenant is always the one in the caller's session; a tenant id is never
 * accepted from the request. Send only the fields to change; null clears an
 * optional field.
 */
export const updateTenantProfileSchema = z
  .strictObject({
    /** Display name: 'Access Bank'. */
    name: z.string().trim().min(2).max(120).optional(),
    /** Registered legal name: 'Access Holdings Plc'. */
    legalName: z.string().trim().min(2).max(200).nullable().optional(),
    /** Headquarters country, ISO 3166-1 alpha-2: 'NG'. */
    hqCountryCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/, 'use a two-letter ISO country code')
      .nullable()
      .optional(),
    /** One or two sentences given to the AI so briefings fit the bank. */
    businessContext: text(1000).nullable().optional(),
    /** Default team the briefings are written for: 'Group Compliance'. */
    defaultAudience: text(120).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'nothing to update');

export type UpdateTenantProfileDto = z.infer<typeof updateTenantProfileSchema>;

export type ProfileField = 'legalName' | 'hqCountryCode' | 'businessContext' | 'defaultAudience';

/** GET/PATCH /tenant/profile response. */
export interface TenantProfile {
  id: string;
  slug: string;
  name: string;
  legalName: string | null;
  hqCountryCode: string | null;
  businessContext: string | null;
  defaultAudience: string | null;
  status: string;
  /** Profile fields still empty; the onboarding screen asks for these. */
  missing: ProfileField[];
  /** True once every profile field above is filled in. */
  profileComplete: boolean;
  createdAt: string;
  updatedAt: string;
}
