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
const label = z.string().trim().min(1).max(120).optional();

export const createTenantSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,39}$/, 'use 2-40 lower-case letters, digits or hyphens'),
  directories: z.array(z.object({ entraTenantId: guid, label })).min(1, 'add at least one Entra directory').max(20),
  regulators: z.array(regulatorKey).min(1, 'pick at least one regulator'),
  admins: z.array(z.object({ email, displayName })).min(1, 'add at least one tenant admin').max(50),
});

export const updateTenantSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    status: z.enum(['active', 'suspended']).optional(),
  })
  .refine((v) => v.name !== undefined || v.status !== undefined, 'nothing to update');

export const setRegulatorsSchema = z.object({ regulators: z.array(regulatorKey) });
export const addDirectorySchema = z.object({ entraTenantId: guid, label });
export const addUserSchema = z.object({ email, role, displayName });
export const updateUserSchema = z
  .object({ role: role.optional(), displayName: z.string().trim().max(120).nullable().optional() })
  .refine((v) => v.role !== undefined || v.displayName !== undefined, 'nothing to update');
export const identityQuerySchema = z.object({ email, tid: guid });
export const auditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  tenantId: guid.optional(),
});

export type CreateTenantInput = z.infer<typeof createTenantSchema>;
export type UpdateTenantInput = z.infer<typeof updateTenantSchema>;
export type AddDirectoryInput = z.infer<typeof addDirectorySchema>;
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
  directoryCount: number;
}

export interface TenantDirectory {
  id: string;
  entraTenantId: string;
  label: string | null;
  createdAt: string;
}

export interface TenantUser {
  id: string;
  email: string;
  role: TenantRole;
  displayName: string | null;
  createdAt: string;
}

export interface TenantDetail extends TenantSummary {
  directories: TenantDirectory[];
  users: TenantUser[];
}

/** Who a signed-in person is, resolved from their email and Entra directory. */
export interface Identity {
  tenant: { id: string; slug: string; name: string; status: TenantStatus };
  user: { id: string; email: string; role: TenantRole; displayName: string | null };
  regulators: string[];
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
