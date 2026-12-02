alter table quack.website_audit_requests
  add column first_name text,
  add column last_name text,
  add column business_name text,
  add column message text,
  add column consent jsonb,
  add column archived_at timestamptz;
create index audit_requests_recipient on quack.website_audit_requests(email,created_at desc);

create table quack.website_audit_mail (
  org_id uuid not null,
  audit_id uuid not null references quack.website_audit_requests(id),
  kind text not null check (kind in ('acknowledgement','report')),
  revision integer not null,
  mode text not null check (mode in ('simulate','live')),
  share_id uuid references quack.website_audit_shares(id),
  state text not null check (state in ('queued','sending','failed','simulated','accepted')),
  provider_id text unique,
  error_code text,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  last_attempt_at timestamptz,
  completed_at timestamptz,
  primary key (audit_id,kind,revision,mode),
  check (org_id='ea150000-4ad1-4ea0-8902-c4952e8d1001'),
  check ((kind='acknowledgement' and revision=0) or (kind='report' and revision>0)),
  check ((state='accepted')=(provider_id is not null))
);
alter table quack.website_audit_mail enable row level security;
create policy audit_mail_scope on quack.website_audit_mail to quack_runtime
  using (org_id=quack.scope('org_id')) with check (org_id=quack.scope('org_id'));
grant select,insert,update on quack.website_audit_mail to quack_runtime;

create function quack.agency_audit_desk(filter_status text, needle text, sort_oldest boolean, skip_count integer)
returns table(id uuid,org_id uuid,name text,status text,updated_at timestamptz,email text,website_url text)
language sql stable security definer set search_path=pg_catalog,quack as $$
  with desk as (
    select d.id,d.org_id,coalesce(r.business_name,d.name) as name,
      case when r.archived_at is not null then 'archived' when r.sent_at is not null then 'sent' else d.status end as status,
      greatest(d.updated_at,r.sent_at,r.archived_at) as updated_at,r.email,r.website_url from quack.website_audit_drafts d
    join quack.organisations o on o.id=d.org_id and o.archived_at is null
    left join quack.website_audit_requests r on (r.org_id,r.id)=(d.org_id,d.id)
    union all
    select r.id,r.org_id,coalesce(r.business_name,r.name),case when r.archived_at is not null then 'archived'
      when r.dispatched_at is null then 'requested' when r.dispatched_count>=5 and r.dispatched_at<now()-interval '30 minutes'
        then 'failed' else 'generating' end,greatest(r.dispatched_at,r.created_at,r.archived_at),r.email,r.website_url
    from quack.website_audit_requests r where not exists
      (select 1 from quack.website_audit_drafts d where (d.org_id,d.id)=(r.org_id,r.id))
  )
  select d.* from desk d
  where (case when filter_status is null then d.status<>'archived' else d.status=filter_status end)
    and (needle='' or strpos(lower(concat_ws(' ',d.name,d.email,d.website_url)),lower(needle))>0)
    and exists(select from quack.agency_roles a where a.user_id=quack.scope('user_id'))
  order by case when sort_oldest then d.updated_at end asc,case when not sort_oldest then d.updated_at end desc,d.id
  limit 51 offset greatest(skip_count,0);
$$;
revoke all on function quack.agency_audit_desk(text,text,boolean,integer) from public;
grant execute on function quack.agency_audit_desk(text,text,boolean,integer) to quack_runtime;
