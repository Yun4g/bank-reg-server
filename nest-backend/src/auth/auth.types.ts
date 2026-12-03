import { z } from 'zod';
import { email } from '../common/validation';
import type { TenantRole, TenantStatus } from '../db/schema';

export type LoginKind = 'platform' | 'tenant';

export const requestLinkSchema = z.object({ email, kind: z.enum(['platform', 'tenant']) });

export const verifySchema = z.object({ token: z.string().trim().min(20).max(2000) });

export type Role = 'platform_admin' | TenantRole;


export interface Viewer {
  email: string;
  name: string;
  role: Role;
  isPlatformAdmin: boolean;
  canRun: boolean;
  tenant: { id: string; name: string; slug: string } | null;
  /** "all" for platform admins, otherwise the tenant's subscribed regulator keys. */
  regulators: 'all' | string[];
}

export type DenialReason = 'not-registered' | 'suspended';

/** GET /auth/session: a valid session whose person may or may not still have access. */
export type SessionResult =
  | { status: 'ok'; kind: LoginKind; viewer: Viewer }
  | { status: 'denied'; kind: LoginKind; reason: DenialReason; email: string };

/**
 * Response of POST /auth/verify and /auth/invitations/accept. The session JWT
 * itself is only in the HttpOnly Set-Cookie header, never in the body.
 */
export interface VerifyResult {
  expiresAt: string;
  kind: LoginKind;
}

/** A signed session, before the controller puts it in the cookie. */
export interface IssuedSession {
  token: string;
  expiresAt: Date;
  kind: LoginKind;
}

export type { TenantStatus };
