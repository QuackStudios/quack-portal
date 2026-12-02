create table quack.website_audit_requests (
  org_id uuid not null default 'ea150000-4ad1-4ea0-8902-c4952e8d1001' references quack.organisations,
  id uuid primary key,
  name text not null,
  email text not null,
  phone text,
  website_url text not null,
  body_hash text not null,
  created_at timestamptz not null default now(),
  dispatched_at timestamptz,
  dispatched_count integer not null default 0,
  crm_org_id uuid references quack.organisations,
  crm_provider text,
  crm_account_id text,
  crm_pipeline_id text,
  crm_requested_stage_id text,
  crm_contact_id text,
  crm_opportunity_id text,
  crm_error_code text,
  crm_last_attempt_at timestamptz,
  crm_sent_at timestamptz,
  delivery_id text unique,
  sent_revision integer,
  sent_at timestamptz,
  foreign key (org_id,id,sent_revision) references quack.website_audit_snapshots(org_id,id,revision),
  check (org_id='ea150000-4ad1-4ea0-8902-c4952e8d1001'),
  check (crm_org_id is null or crm_org_id<>org_id)
);
alter table quack.website_audit_requests enable row level security;
create policy audit_request_scope on quack.website_audit_requests to quack_runtime
  using (org_id=quack.scope('org_id')) with check (org_id=quack.scope('org_id'));
grant select,insert,update on quack.website_audit_requests to quack_runtime;

create or replace function quack.agency_audit_queue(filter_status text, skip_count integer)
returns table(id uuid,org_id uuid,name text,status text,updated_at timestamptz)
language sql stable security definer set search_path=pg_catalog,quack as $$
  select q.id,q.org_id,q.name,q.status,q.updated_at from (
    select d.id,d.org_id,d.name,d.status,d.updated_at from quack.website_audit_drafts d
    join quack.organisations o on o.id=d.org_id and o.archived_at is null
    union all
    select r.id,r.org_id,r.name,case when r.dispatched_at is null then 'requested'
        when r.dispatched_count>=5 and r.dispatched_at<now()-interval '30 minutes' then 'failed' else 'generating' end,
      coalesce(r.dispatched_at,r.created_at)
    from quack.website_audit_requests r
    where not exists (select 1 from quack.website_audit_drafts d where (d.org_id,d.id)=(r.org_id,r.id))
  ) q
  where (filter_status is null or q.status=filter_status)
    and exists(select from quack.agency_roles a where a.user_id=quack.scope('user_id'))
  order by q.updated_at desc,q.org_id,q.id limit 51 offset greatest(skip_count,0)
$$;
