-- One internal storage scope for the agency's prospect product. The disabled
-- website row supplies the existing intake route's stable identifier only.
insert into quack.organisations(id,name,kind,required)
values('ea150000-4ad1-4ea0-8902-c4952e8d1001','Quack Studios audit intake','trade','suburb');
insert into quack.websites(id,org_id,domain,enabled)
values('ea150000-4ad1-4ea0-8902-c4952e8d1002','ea150000-4ad1-4ea0-8902-c4952e8d1001','audit-intake.invalid',false);
create policy no_audit_intake_members on quack.memberships as restrictive to quack_runtime
  using (org_id<>'ea150000-4ad1-4ea0-8902-c4952e8d1001')
  with check (org_id<>'ea150000-4ad1-4ea0-8902-c4952e8d1001');

create table quack.website_audit_workspace_links (
  id uuid not null unique default gen_random_uuid(),
  source_org_id uuid not null,
  audit_id uuid not null,
  revision integer not null,
  client_org_id uuid not null references quack.organisations on delete restrict,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  primary key (source_org_id,audit_id),
  check (source_org_id<>client_org_id and client_org_id<>'ea150000-4ad1-4ea0-8902-c4952e8d1001'),
  foreign key (source_org_id,audit_id,revision) references quack.website_audit_snapshots(org_id,id,revision) on delete restrict
);
create index website_audit_workspace_links_client on quack.website_audit_workspace_links(client_org_id,id);
alter table quack.website_audit_workspace_links enable row level security;
grant select,insert,delete on quack.website_audit_workspace_links to quack_runtime;
create policy manage_audit_workspace_links on quack.website_audit_workspace_links to quack_runtime
  using (source_org_id=quack.scope('org_id') and exists (select from quack.agency_roles where role='agency_admin'))
  with check (source_org_id=quack.scope('org_id') and created_by=quack.scope('user_id')
    and exists (select from quack.agency_roles where role='agency_admin'));

create function quack.agency_audit_queue(filter_status text, skip_count integer)
returns table(id uuid,org_id uuid,name text,status text,updated_at timestamptz)
language sql stable security definer set search_path=pg_catalog,quack as $$
  select d.id,d.org_id,d.name,d.status,d.updated_at
  from quack.website_audit_drafts d join quack.organisations o on o.id=d.org_id
  where o.archived_at is null and (filter_status is null or d.status=filter_status)
    and exists(select from quack.agency_roles a where a.user_id=quack.scope('user_id'))
  order by d.updated_at desc,d.org_id,d.id limit 51 offset greatest(skip_count,0)
$$;

-- Both the browser API and the database enforce target-workspace access.
create function quack.linked_audit_metadata(client uuid)
returns table(id uuid,name text,updated_at timestamptz)
language sql stable security definer set search_path=pg_catalog,quack as $$
  select l.id,r.name,r.approved_at
  from quack.website_audit_workspace_links l
  join quack.website_audit_snapshots r on (r.org_id,r.id,r.revision)=(l.source_org_id,l.audit_id,l.revision)
  join quack.organisations source on source.id=l.source_org_id and source.archived_at is null
  join quack.organisations target on target.id=l.client_org_id and target.archived_at is null
  where l.client_org_id=client and client=quack.scope('org_id')
    and (exists(select from quack.memberships m where m.org_id=client and m.user_id=quack.scope('user_id'))
      or exists(select from quack.agency_roles a where a.user_id=quack.scope('user_id')))
  order by r.approved_at desc,l.id limit 100
$$;

create function quack.linked_audit_snapshot(client uuid, link_id uuid, capture text, expected_revision integer)
returns table(revision integer,payload jsonb,content bytea)
language sql stable security definer set search_path=pg_catalog,quack as $$
  select r.revision,
    case when capture is null then r.payload - 'audit_id' - 'evidence' ||
      jsonb_build_object('evidence', coalesce((select jsonb_agg(jsonb_build_object('id',e.value->>'id',
        'kind',e.value->>'kind','label',e.value->>'label')) from jsonb_array_elements(r.payload->'evidence') e),'[]'::jsonb)) end,
    i.content
  from quack.website_audit_workspace_links l
  join quack.website_audit_snapshots r on (r.org_id,r.id,r.revision)=(l.source_org_id,l.audit_id,l.revision)
  join quack.organisations source on source.id=l.source_org_id and source.archived_at is null
  join quack.organisations target on target.id=l.client_org_id and target.archived_at is null
  left join quack.website_audit_images i on (i.org_id,i.id)=(r.org_id,r.id)
    and i.view_name=capture and i.sha256=r.payload->'images'->capture->>'sha256'
  where l.id=link_id and l.client_org_id=client and client=quack.scope('org_id')
    and (capture is null or (r.revision=expected_revision and i.content is not null))
    and (exists(select from quack.memberships m where m.org_id=client and m.user_id=quack.scope('user_id'))
      or exists(select from quack.agency_roles a where a.user_id=quack.scope('user_id')))
$$;

revoke all on function quack.agency_audit_queue(text,integer),quack.linked_audit_metadata(uuid),
  quack.linked_audit_snapshot(uuid,uuid,text,integer) from public;
grant execute on function quack.agency_audit_queue(text,integer),quack.linked_audit_metadata(uuid),
  quack.linked_audit_snapshot(uuid,uuid,text,integer) to quack_runtime;
