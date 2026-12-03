import { z } from 'zod';
import { RegulatorRequestStatus } from '../../generated/prisma/client';
import { CATEGORIES } from '../directory/directory.types';

const STATUSES = Object.values(RegulatorRequestStatus) as [RegulatorRequestStatus, ...RegulatorRequestStatus[]];

const website = z
  .string()
  .trim()
  .max(300)
  .url('must be a full URL, e.g. https://www.example.gov')
  .refine((u) => /^https?:\/\//i.test(u), 'must start with http:// or https://');
const iso2 = z.string().trim().regex(/^[A-Za-z]{2}$/, 'ISO 3166-1 alpha-2 country code').transform((s) => s.toUpperCase());
const regulatorKey = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,39}$/, 'lower-case letters, digits and hyphens');

/** What a tenant submits. Tenant and requester come from the session, never from here. */
export const createRequestSchema = z.strictObject({
  countryIso2: iso2,
  requestedName: z.string().trim().min(2).max(200),
  requestedWebsite: website.optional(),
  requestedCategory: z.enum(CATEGORIES).optional(),
  description: z.string().trim().max(2000).optional(),
  /** Set when asking for a regulator that is in the directory but not yet available. */
  regulatorKey: regulatorKey.optional(),
});
export type CreateRequestInput = z.infer<typeof createRequestSchema>;

export const listRequestsSchema = z.object({
  status: z.enum(STATUSES).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export const notesSchema = z.strictObject({ notes: z.string().trim().max(2000).optional() });
export const rejectSchema = z.strictObject({ reason: z.string().trim().min(3).max(2000) });
export const markExistingSchema = z.strictObject({ regulatorKey, notes: z.string().trim().max(2000).optional() });

/** A new directory regulator, created by an admin when approving a request. */
export const newRegulatorSchema = z.strictObject({
  key: regulatorKey,
  name: z.string().trim().min(2).max(200),
  nameEnglish: z.string().trim().min(2).max(200).optional(),
  shortName: z.string().trim().min(1).max(30).optional(),
  countryIso2: iso2.optional(),
  jurisdictionType: z.enum(['national', 'regional', 'international']).default('national'),
  /** Countries covered by a regional or international body. */
  jurisdictions: z.array(iso2).max(60).optional(),
  category: z.enum(CATEGORIES),
  functions: z.array(z.enum(CATEGORIES)).max(12).optional(),
  website: website.optional(),
  description: z.string().trim().max(2000).optional(),
  publicationLanguage: z.string().trim().regex(/^[a-z]{2}$/, 'ISO 639-1').optional(),
});
export type NewRegulatorInput = z.infer<typeof newRegulatorSchema>;

/** Approve by linking an existing directory regulator, or by creating a new one. */
export const approveSchema = z.union([
  z.strictObject({ regulatorKey, notes: z.string().trim().max(2000).optional() }),
  z.strictObject({ regulator: newRegulatorSchema, notes: z.string().trim().max(2000).optional() }),
]);
export type ApproveInput = z.infer<typeof approveSchema>;

/** A request as its tenant sees it. */
export interface TenantRequestView {
  id: string;
  countryIso2: string;
  requestedName: string;
  requestedWebsite: string | null;
  requestedCategory: string | null;
  description: string | null;
  status: RegulatorRequestStatus;
  adminNotes: string | null;
  regulatorKey: string | null;
  requestedBy: string;
  createdAt: string;
  updatedAt: string;
}

/** A request as a platform admin sees it. */
export interface AdminRequestView extends TenantRequestView {
  tenant: { id: string; name: string; slug: string };
  reviewedBy: string | null;
  reviewedAt: string | null;
  discovery: unknown;
  /** Other open requests for the same regulator (any tenant). */
  similarOpenRequests: number;
}
