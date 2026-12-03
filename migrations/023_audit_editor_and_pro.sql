alter table quack.website_audit_snapshots drop constraint website_audit_snapshots_pkey;
-- The existing unique (org_id,id,revision) key continues to anchor shares, workspaces and sends.

create table quack.website_audit_review_history (
  org_id uuid not null,
  audit_id uuid not null,
  revision integer not null,
  payload jsonb not null,
  revised_by uuid,
  captured_at timestamptz not null default now(),
  primary key (org_id,audit_id,revision),
  foreign key (org_id,audit_id) references quack.website_audit_drafts(org_id,id) on delete restrict
);
alter table quack.website_audit_review_history enable row level security;
grant select,insert on quack.website_audit_review_history to quack_runtime;
create policy agency_audit_history on quack.website_audit_review_history to quack_runtime
  using (org_id=quack.scope('org_id') and exists(select from quack.agency_roles where user_id=quack.scope('user_id')))
  with check (org_id=quack.scope('org_id') and exists(select from quack.agency_roles where user_id=quack.scope('user_id')));

create table quack.website_audit_pro_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  audit_id uuid not null,
  revision integer not null,
  business_name text not null,
  website_url text not null,
  contact_name text not null,
  email text not null,
  phone text,
  objectives text not null,
  focus_areas text,
  message text,
  source text not null check (source in ('backlinks','roadmap')),
  consent_version text not null,
  created_at timestamptz not null default now(),
  status text not null default 'new' check (status in ('new','contacted','in_discussion','accepted','completed','closed')),
  notes text not null default '',
  updated_at timestamptz not null default now(),
  unique (org_id,audit_id,email),
  foreign key (org_id,audit_id,revision) references quack.website_audit_snapshots(org_id,id,revision)
);
create index audit_pro_created on quack.website_audit_pro_requests(created_at desc,id);
alter table quack.website_audit_pro_requests enable row level security;
grant select,update(status,notes,updated_at) on quack.website_audit_pro_requests to quack_runtime;
create policy agency_pro_requests on quack.website_audit_pro_requests to quack_runtime
  using (exists(select from quack.agency_roles where user_id=quack.scope('user_id')));

create function quack.request_pro_audit(report_mode text, report_key uuid, workspace uuid, proof text, form jsonb)
returns boolean language plpgsql security definer set search_path=pg_catalog,quack as $$
declare report quack.website_audit_snapshots%rowtype;
begin
  if report_mode='shared' then
    select r.* into report from quack.website_audit_shares s
    join quack.website_audit_snapshots r on (r.org_id,r.id,r.revision)=(s.org_id,s.audit_id,s.revision)
    join quack.organisations o on o.id=s.org_id and o.archived_at is null
    where s.id=report_key and s.token_digest=proof and s.revoked_at is null and s.expires_at>statement_timestamp()
    for share of s;
  elsif workspace=quack.scope('org_id') and (
    exists(select from quack.agency_roles where user_id=quack.scope('user_id'))
    or exists(select from quack.memberships where org_id=workspace and user_id=quack.scope('user_id'))
  ) then
    if report_mode='linked' then
      select r.* into report from quack.website_audit_workspace_links l
      join quack.website_audit_snapshots r on (r.org_id,r.id,r.revision)=(l.source_org_id,l.audit_id,l.revision)
      join quack.organisations o on o.id=r.org_id and o.archived_at is null
      where l.client_org_id=workspace and l.id=report_key for share of l;
    elsif report_mode='direct' then
      select r.* into report from quack.website_audit_snapshots r
      where r.org_id=workspace and r.id=report_key and r.revision=(form->>'revision')::integer;
    end if;
  end if;
  if report.org_id is null or report.revision<>(form->>'revision')::integer then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(report.org_id::text||'/'||report.id::text||'/pro',0));
  if exists(select from quack.website_audit_pro_requests
    where org_id=report.org_id and audit_id=report.id and email=form->>'email') then return true; end if;
  if (select count(*) from quack.website_audit_pro_requests where org_id=report.org_id and audit_id=report.id
    and created_at>now()-interval '1 day')>=12 then return false; end if;
  insert into quack.website_audit_pro_requests(org_id,audit_id,revision,business_name,website_url,
    contact_name,email,phone,objectives,focus_areas,message,source,consent_version)
  values(report.org_id,report.id,report.revision,report.payload->>'client_name',report.payload->>'website_url',
    form->>'name',form->>'email',form->>'phone',form->>'objectives',form->>'focusAreas',form->>'message',
    form->>'source','pro-enquiry-v1')
  on conflict (org_id,audit_id,email) do nothing;
  return true;
end
$$;
revoke all on function quack.request_pro_audit(text,uuid,uuid,text,jsonb) from public;
grant execute on function quack.request_pro_audit(text,uuid,uuid,text,jsonb) to quack_runtime;

create or replace function quack.agency_audit_desk(filter_status text, needle text, sort_oldest boolean, skip_count integer)
returns table(id uuid,org_id uuid,name text,status text,updated_at timestamptz,email text,website_url text)
language sql stable security definer set search_path=pg_catalog,quack as $$
  with desk as (
    select d.id,d.org_id,d.name as name,
      case when r.archived_at is not null then 'archived' when r.sent_at is not null and r.sent_revision=d.revision and d.status='approved' then 'sent' else d.status end as status,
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
