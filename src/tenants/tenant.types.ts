import { z } from 'zod';
import { REGULATORS } from '../config/regulators.config';
import { email, guid } from '../common/validation';
import type { TenantRole, TenantStatus } from '../db/schema';

const regulatorKey = z
  .string()
  .trim()
  .toLowerCase()
  .refine((k) => Object.prototype.hasOwnProperty.call(REGULATORS, k), 'unknown regulator');

const role = z.enum(['admin', 'viewer']);
const displayName = z.string().trim().min(1).max(120).optional();

export { createTenantSchema } from './dto/create-tenant.dto';
export type { CreateTenantDto as CreateTenantInput } from './dto/create-tenant.dto';



export const updateTenantSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    legalName: z.string().trim().min(2).max(120).optional(),
    hqCountryCode: z.string().trim().length(2).optional(),
    businessContext: z.string().trim().max(120).optional(),
    defaultAudience: z.string().trim().max(120).optional(),
    status: z.enum(['active', 'suspended']).optional(),
  })
  .refine((v) => v.name !== undefined || v.status !== undefined, 'nothing to update');

export const setRegulatorsSchema = z.object({ regulators: z.array(regulatorKey) });
export const addUserSchema = z.object({ email, role, displayName });
export const updateUserSchema = z
  .object({
     role: role.optional(),
      displayName: z.string().trim().max(120).nullable().optional() 
    })
  .refine((v) => v.role !== undefined || v.displayName !== undefined, 'nothing to update');



export const auditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  tenantId: guid.optional(),
});

export type UpdateTenantInput = z.infer<typeof updateTenantSchema>;
export type AddUserInput = z.infer<typeof addUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export interface TenantSummary {
  id: string;
  slug: string;
  name: string;
  status: TenantStatus;
  createdAt: string;
  updatedAt: string;
  regulators: string[];
  userCount: number;
  adminCount: number;
}

export interface TenantUser {
  id: string;
  email: string;
  role: TenantRole;
  displayName: string | null;
  status: 'invited' | 'active' | 'disabled';
  activatedAt: string | null;
  createdAt: string;
}

export interface TenantDetail extends TenantSummary {
  users: TenantUser[];
}


export interface TenantBrandingResponse  {
  tenantId: string;
  displayName: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  footerText: string | null;
  subjectPrefix: string | null;
  logoUrl: string | null;
}

export interface AuditEntry {
  id: string;
  actor: string;
  action: string;
  tenantId: string | null;
  tenantName: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}
