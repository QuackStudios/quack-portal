create or replace function quack.agency_audit_desk(filter_status text, needle text, sort_oldest boolean, skip_count integer)
returns table(id uuid,org_id uuid,name text,status text,updated_at timestamptz,email text,website_url text)
language sql stable security definer set search_path=pg_catalog,quack as $$
  with desk as (
    select d.id,d.org_id,d.name as name,
      case when r.archived_at is not null then 'archived' when r.sent_at is not null and r.sent_revision=d.revision and d.status='approved' then 'sent' else d.status end as status,
      greatest(d.updated_at,r.sent_at,r.archived_at) as updated_at,r.email,r.website_url,r.business_name as intake_business_name from quack.website_audit_drafts d
    join quack.organisations o on o.id=d.org_id and o.archived_at is null
    left join quack.website_audit_requests r on (r.org_id,r.id)=(d.org_id,d.id)
    union all
    select r.id,r.org_id,coalesce(r.business_name,r.name),case when r.archived_at is not null then 'archived'
      when r.dispatched_at is null then 'requested' when r.dispatched_count>=5 and r.dispatched_at<now()-interval '30 minutes'
        then 'failed' else 'generating' end,greatest(r.dispatched_at,r.created_at,r.archived_at),r.email,r.website_url,r.business_name
    from quack.website_audit_requests r where not exists
      (select 1 from quack.website_audit_drafts d where (d.org_id,d.id)=(r.org_id,r.id))
  )
  select d.id,d.org_id,d.name,d.status,d.updated_at,d.email,d.website_url from desk d
  where (case when filter_status is null then d.status<>'archived' else d.status=filter_status end)
    and (needle='' or strpos(lower(concat_ws(' ',d.name,d.intake_business_name,d.email,d.website_url)),lower(needle))>0)
    and exists(select from quack.agency_roles a where a.user_id=quack.scope('user_id'))
  order by case when sort_oldest then d.updated_at end asc,case when not sort_oldest then d.updated_at end desc,d.id
  limit 51 offset greatest(skip_count,0);
$$;
