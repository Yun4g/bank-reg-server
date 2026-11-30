import { Kysely, Migration, MigrationProvider, sql } from 'kysely';

/**
 * Schema migrations, applied in name order. Never edit a migration that has
 * shipped; add a new one instead.
 */
const migrations: Record<string, Migration> = {
  '001_init': {
    async up(db: Kysely<unknown>) {
      await sql`
        create table tenants (
          id uuid primary key default gen_random_uuid(),
          slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
          name text not null,
          status text not null default 'active' check (status in ('active', 'suspended')),
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now()
        );

        create table tenant_directories (
          id uuid primary key default gen_random_uuid(),
          tenant_id uuid not null references tenants(id) on delete cascade,
          entra_tenant_id uuid not null unique,
          label text,
          created_at timestamptz not null default now()
        );
        create index tenant_directories_tenant on tenant_directories (tenant_id);

        create table tenant_users (
          id uuid primary key default gen_random_uuid(),
          tenant_id uuid not null references tenants(id) on delete cascade,
          email text not null check (email = lower(email)),
          role text not null check (role in ('admin', 'viewer')),
          display_name text,
          created_at timestamptz not null default now(),
          unique (tenant_id, email)
        );

        create table tenant_regulators (
          tenant_id uuid not null references tenants(id) on delete cascade,
          regulator_key text not null,
          created_at timestamptz not null default now(),
          primary key (tenant_id, regulator_key)
        );

        create table runs (
          id uuid primary key,
          regulator text not null,
          started_at timestamptz not null,
          finished_at timestamptz not null,
          status text not null check (status in ('success', 'failed', 'review')),
          outcome text not null,
          retrieved integer not null default 0,
          already_seen integer not null default 0,
          new_items integer not null default 0,
          aged_out integer not null default 0,
          year_filtered integer not null default 0,
          classified integer not null default 0,
          relevant integer not null default 0,
          titles_sent jsonb not null default '[]'::jsonb,
          routing_to text,
          routing_cc text,
          test_mode boolean not null default false,
          triggered_by text not null,
          error text
        );
        create index runs_started on runs (started_at desc);
        create index runs_regulator_started on runs (regulator, started_at desc);

        create table audit_log (
          id uuid primary key default gen_random_uuid(),
          actor text not null,
          action text not null,
          tenant_id uuid references tenants(id) on delete set null,
          details jsonb not null default '{}'::jsonb,
          created_at timestamptz not null default now()
        );
        create index audit_log_created on audit_log (created_at desc);
      `.execute(db);
    },
    async down(db: Kysely<unknown>) {
      await sql`
        drop table if exists audit_log;
        drop table if exists runs;
        drop table if exists tenant_regulators;
        drop table if exists tenant_users;
        drop table if exists tenant_directories;
        drop table if exists tenants;
      `.execute(db);
    },
  },
};

export const migrationProvider: MigrationProvider = {
  getMigrations: () => Promise.resolve(migrations),
};
