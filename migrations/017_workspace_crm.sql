create table quack.crm_connections (
  org_id uuid primary key references quack.organisations on delete restrict,
  provider text not null,
  account_id text not null,
  account_name text not null,
  encrypted_token text not null,
  client_access boolean not null default false,
  audit_mapping jsonb,
  pipelines jsonb not null,
  capabilities jsonb not null,
  revision uuid not null default gen_random_uuid(),
  sync_id uuid,
  last_attempt_at timestamptz,
  last_synced_at timestamptz,
  retry_after timestamptz,
  error_code text,
  unique(provider,account_id)
);
create table quack.crm_snapshots (
  org_id uuid primary key references quack.crm_connections(org_id) on delete cascade,
  records jsonb not null
);
alter table quack.crm_connections enable row level security;
alter table quack.crm_snapshots enable row level security;
create policy workspace_crm_scope on quack.crm_connections to quack_runtime
  using (org_id=quack.scope('org_id')) with check (org_id=quack.scope('org_id'));
create policy workspace_crm_scope on quack.crm_snapshots to quack_runtime
  using (org_id=quack.scope('org_id')) with check (org_id=quack.scope('org_id'));
grant select,insert,update,delete on quack.crm_connections,quack.crm_snapshots to quack_runtime;
