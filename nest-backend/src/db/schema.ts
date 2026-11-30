import type { ColumnType, Generated } from 'kysely';

/**
 * PostgreSQL schema (app data only). The monitoring pipeline's own state, the
 * seen_<country>.json files, stays on disk and is not stored here.
 */

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
/** jsonb: read as parsed JSON, written as a JSON string. */
type Json<T> = ColumnType<T, string, string>;

export type TenantStatus = 'active' | 'suspended';
export type TenantRole = 'admin' | 'viewer';
export type RunStatus = 'success' | 'failed' | 'review';

export interface TenantsTable {
  id: Generated<string>;
  slug: string;
  name: string;
  status: Generated<TenantStatus>;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}

/** A Microsoft Entra directory whose users may sign in to a tenant. */
export interface TenantDirectoriesTable {
  id: Generated<string>;
  tenant_id: string;
  entra_tenant_id: string;
  label: string | null;
  created_at: Generated<Timestamp>;
}

export interface TenantUsersTable {
  id: Generated<string>;
  tenant_id: string;
  email: string;
  role: TenantRole;
  display_name: string | null;
  created_at: Generated<Timestamp>;
}

/** Which regulators a tenant can see. */
export interface TenantRegulatorsTable {
  tenant_id: string;
  regulator_key: string;
  created_at: Generated<Timestamp>;
}

export interface RunsTable {
  id: string;
  regulator: string;
  started_at: Timestamp;
  finished_at: Timestamp;
  status: RunStatus;
  outcome: string;
  retrieved: number;
  already_seen: number;
  new_items: number;
  aged_out: number;
  year_filtered: number;
  classified: number;
  relevant: number;
  titles_sent: Json<string[]>;
  routing_to: string | null;
  routing_cc: string | null;
  test_mode: boolean;
  triggered_by: string;
  error: string | null;
}

export interface AuditLogTable {
  id: Generated<string>;
  actor: string;
  action: string;
  tenant_id: string | null;
  details: Json<Record<string, unknown>>;
  created_at: Generated<Timestamp>;
}

export interface Database {
  tenants: TenantsTable;
  tenant_directories: TenantDirectoriesTable;
  tenant_users: TenantUsersTable;
  tenant_regulators: TenantRegulatorsTable;
  runs: RunsTable;
  audit_log: AuditLogTable;
}
