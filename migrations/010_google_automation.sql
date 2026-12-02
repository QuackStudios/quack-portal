alter table quack.connections add column auto_sync_due_at timestamptz not null default now();
create index enquiry_refresh_version on quack.enquiries(org_id,updated_at desc);
create index reporting_recent_snapshot on quack.reporting_snapshots(org_id,provider,period_end desc,fetched_at desc);

create index google_sync_due on quack.connections (auto_sync_due_at, org_id, provider)
  where provider in ('ga4','gsc') and external_id is not null and quarantined_at is null
    and status in ('connected','error') and (agency_grant or encrypted_refresh is not null);

create function quack.reset_google_sync_due() returns trigger
language plpgsql set search_path = pg_catalog, quack as $$
begin
  if new.external_id is distinct from old.external_id or new.agency_grant is distinct from old.agency_grant then
    new.auto_sync_due_at := now();
    delete from quack.google_realtime where org_id=old.org_id and provider=old.provider;
  end if;
  return new;
end;
$$;
create trigger google_assignment_sync_due before update of external_id, agency_grant on quack.connections
  for each row execute function quack.reset_google_sync_due();

-- This reports identifiers for one eligible job without granting cross-tenant table access.
create function quack.next_google_sync(allow_agency boolean, allow_client boolean)
returns table(org_id uuid, provider text, today text)
language sql stable security definer set search_path = pg_catalog, quack as $$
  select c.org_id,c.provider,to_char(now() at time zone
    case when c.provider='gsc' then 'America/Los_Angeles' else o.timezone end,'YYYY-MM-DD')
  from quack.connections c join quack.organisations o on o.id=c.org_id
  where quack.scope('user_id') is null and c.provider in ('ga4','gsc') and c.external_id is not null and c.quarantined_at is null
    and c.status in ('connected','error') and (c.agency_grant or c.encrypted_refresh is not null)
    and ((allow_agency and c.agency_grant) or (allow_client and c.encrypted_refresh is not null))
    and c.auto_sync_due_at <= now()
  order by c.auto_sync_due_at,c.org_id,c.provider limit 1;
$$;
revoke all on function quack.next_google_sync(boolean,boolean) from public;
grant execute on function quack.next_google_sync(boolean,boolean) to quack_runtime;

create table quack.google_realtime (
  org_id uuid not null,
  provider text not null default 'ga4' check (provider='ga4'),
  property_id text not null,
  active_users integer check (active_users >= 0),
  fetched_at timestamptz,
  next_attempt_at timestamptz not null,
  error_code text,
  primary key(org_id,provider),
  foreign key(org_id,provider) references quack.connections(org_id,provider) on delete cascade
);
alter table quack.google_realtime enable row level security;
create policy google_realtime_scope on quack.google_realtime to quack_runtime
  using (org_id=quack.scope('org_id')) with check (org_id=quack.scope('org_id'));
create policy google_realtime_assignment on quack.google_realtime as restrictive to quack_runtime
  using (exists (select 1 from quack.connections c where (c.org_id,c.provider)=(google_realtime.org_id,google_realtime.provider)
    and c.quarantined_at is null and c.external_id=google_realtime.property_id))
  with check (exists (select 1 from quack.connections c where (c.org_id,c.provider)=(google_realtime.org_id,google_realtime.provider)
    and c.quarantined_at is null and c.external_id=google_realtime.property_id));
grant select,insert,update,delete on quack.google_realtime to quack_runtime;

create function quack.google_sync_failures() returns table(org_id uuid, organisation text, provider text, error_code text,
  last_attempt_at timestamptz, next_sync_at timestamptz, last_synced_at timestamptz)
language sql stable security definer set search_path = pg_catalog, quack as $$
  select c.org_id,o.name,c.provider,c.error_code,r.created_at,c.auto_sync_due_at,c.last_synced_at
  from quack.connections c join quack.organisations o on o.id=c.org_id
  left join lateral (select created_at from quack.sync_runs where org_id=c.org_id and provider=c.provider
    order by created_at desc limit 1) r on true
  where exists (select 1 from quack.agency_roles where user_id=quack.scope('user_id') and role='agency_admin')
    and c.provider in ('ga4','gsc') and c.status='error' and c.quarantined_at is null
  order by r.created_at desc nulls last,c.org_id,c.provider limit 200;
$$;
revoke all on function quack.google_sync_failures() from public;
grant execute on function quack.google_sync_failures() to quack_runtime;
