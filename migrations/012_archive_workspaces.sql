alter table quack.organisations add column archived_at timestamptz;

-- The migration owner retains access for audit or restoration.
create policy active_workspaces on quack.organisations as restrictive to quack_runtime
  using (archived_at is null) with check (archived_at is null);

-- These functions deliberately bypass RLS to select jobs and report failures.
create or replace function quack.next_google_sync(allow_agency boolean, allow_client boolean)
returns table(org_id uuid, provider text, today text)
language sql stable security definer set search_path = pg_catalog, quack as $$
  select c.org_id,c.provider,to_char(now() at time zone
    case when c.provider='gsc' then 'America/Los_Angeles' else o.timezone end,'YYYY-MM-DD')
  from quack.connections c join quack.organisations o on o.id=c.org_id
  where o.archived_at is null and quack.scope('user_id') is null
    and c.provider in ('ga4','gsc') and c.external_id is not null and c.quarantined_at is null
    and c.status in ('connected','error') and (c.agency_grant or c.encrypted_refresh is not null)
    and ((allow_agency and c.agency_grant) or (allow_client and c.encrypted_refresh is not null))
    and c.auto_sync_due_at <= now()
  order by c.auto_sync_due_at,c.org_id,c.provider limit 1;
$$;

create or replace function quack.google_sync_failures() returns table(org_id uuid, organisation text, provider text, error_code text,
  last_attempt_at timestamptz, next_sync_at timestamptz, last_synced_at timestamptz)
language sql stable security definer set search_path = pg_catalog, quack as $$
  select c.org_id,o.name,c.provider,c.error_code,r.created_at,c.auto_sync_due_at,c.last_synced_at
  from quack.connections c join quack.organisations o on o.id=c.org_id
  left join lateral (select created_at from quack.sync_runs where org_id=c.org_id and provider=c.provider
    order by created_at desc limit 1) r on true
  where o.archived_at is null and exists (select 1 from quack.agency_roles
    where user_id=quack.scope('user_id') and role='agency_admin')
    and c.provider in ('ga4','gsc') and c.status='error' and c.quarantined_at is null
  order by r.created_at desc nulls last,c.org_id,c.provider limit 200;
$$;
