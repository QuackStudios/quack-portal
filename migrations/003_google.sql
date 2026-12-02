alter table quack.connections drop constraint connections_status_check;
alter table quack.connections add constraint connections_status_check check (status in ('disconnected','select_property','connected','error'));
alter table quack.connections add column encrypted_refresh text;
alter table quack.connections add column error_code text;
create table quack.google_oauth_states (
  id uuid primary key,
  org_id uuid not null references quack.organisations on delete restrict,
  user_id uuid not null,
  provider text not null check (provider in ('ga4','gsc')),
  state_digest text not null,
  verifier text not null,
  expires_at timestamptz not null default now() + interval '10 minutes'
);
create index google_states_owner on quack.google_oauth_states(user_id,org_id);
alter table quack.google_oauth_states enable row level security;
create policy own_google_state on quack.google_oauth_states to quack_runtime
 using (org_id=quack.scope('org_id') and user_id=quack.scope('user_id'))
 with check (org_id=quack.scope('org_id') and user_id=quack.scope('user_id'));

create table quack.reporting_snapshots (
  org_id uuid not null,
  provider text not null,
  period_start date not null,
  period_end date not null,
  payload jsonb not null,
  fetched_at timestamptz not null default now(),
  primary key(org_id,provider,period_start,period_end),
  foreign key(org_id,provider) references quack.connections(org_id,provider) on delete cascade,
  check(period_end>=period_start)
);
create table quack.sync_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  provider text not null,
  period_start date not null,
  period_end date not null,
  status text not null check (status in ('success','error')),
  error_code text,
  created_at timestamptz not null default now(),
  foreign key(org_id,provider) references quack.connections(org_id,provider) on delete cascade
);
create index sync_runs_connection on quack.sync_runs(org_id,provider,created_at desc);

do $$
declare name text;
begin
  foreach name in array array['reporting_snapshots','sync_runs']
  loop
    execute format('alter table quack.%I enable row level security', name);
    execute format('create policy scoped_rows on quack.%I to quack_runtime using (org_id = quack.scope(''org_id'')) with check (org_id = quack.scope(''org_id''))', name);
  end loop;
end $$;
grant insert,update,delete on quack.connections to quack_runtime;
grant select,insert,delete on quack.google_oauth_states to quack_runtime;
grant select,insert,update,delete on quack.reporting_snapshots to quack_runtime;
grant select,insert on quack.sync_runs to quack_runtime;
