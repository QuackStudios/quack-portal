create table quack.agency_google_grant (
  id boolean primary key default true check (id),
  encrypted_refresh text not null,
  connected_at timestamptz not null default now()
);
alter table quack.agency_google_grant enable row level security;
create policy agency_google_grant_access on quack.agency_google_grant to quack_runtime
  using (current_setting('quack.agency_google',true)='allowed')
  with check (current_setting('quack.agency_google',true)='allowed');
grant select,insert,update,delete on quack.agency_google_grant to quack_runtime;

create table quack.agency_google_states (
  id uuid primary key, user_id uuid not null, state_digest text not null, verifier text not null,
  expires_at timestamptz not null default now()+interval '10 minutes'
);
alter table quack.agency_google_states enable row level security;
create policy agency_google_state_access on quack.agency_google_states to quack_runtime
  using (current_setting('quack.agency_google',true)='allowed' and user_id=quack.scope('user_id'))
  with check (current_setting('quack.agency_google',true)='allowed' and user_id=quack.scope('user_id'));
grant select,insert,delete on quack.agency_google_states to quack_runtime;

alter table quack.connections add column agency_grant boolean references quack.agency_google_grant(id) on delete cascade;
alter table quack.connections add constraint agency_connection_valid
  check (agency_grant is null or (agency_grant and encrypted_refresh is null and external_id is not null and provider in ('ga4','gsc')));
create unique index google_property_workspace on quack.connections(provider,external_id)
  where provider in ('ga4','gsc') and external_id is not null;
grant delete on quack.sync_runs to quack_runtime;
create index google_connections_by_grant on quack.connections(agency_grant) where agency_grant is not null;

alter table quack.websites add column last_test_at timestamptz;
grant update(last_test_at) on quack.websites to quack_runtime;
