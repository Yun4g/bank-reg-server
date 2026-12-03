-- Sign-in moves from Microsoft Entra ID to email magic links handled by this
-- API. Entra directories no longer decide anything, so their table goes.

drop table tenant_directories;

create table login_tokens (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  email text not null check (email = lower(email)),
  kind text not null check (kind in ('platform', 'tenant')),
  tenant_id uuid references tenants(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  check ((kind = 'tenant') = (tenant_id is not null))
);
create index login_tokens_email_created on login_tokens (email, created_at desc);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  email text not null check (email = lower(email)),
  kind text not null check (kind in ('platform', 'tenant')),
  tenant_id uuid references tenants(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  check ((kind = 'tenant') = (tenant_id is not null))
);
create index sessions_expires on sessions (expires_at);
