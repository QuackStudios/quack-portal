alter table quack.website_audit_snapshots add unique (org_id,id,revision);

create table quack.website_audit_shares (
  id uuid primary key,
  org_id uuid not null,
  audit_id uuid not null,
  revision integer not null,
  token_digest text not null check (token_digest ~ '^[a-f0-9]{64}$'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  check (expires_at > created_at and expires_at <= created_at + interval '30 days'),
  foreign key (org_id,audit_id,revision) references quack.website_audit_snapshots(org_id,id,revision) on delete restrict
);
create index website_audit_shares_report on quack.website_audit_shares(org_id,audit_id,created_at desc);
alter table quack.website_audit_shares enable row level security;
grant select (id,org_id,audit_id,revision,created_at,expires_at,revoked_at),
  insert, update (revoked_at) on quack.website_audit_shares to quack_runtime;
create policy manage_audit_shares on quack.website_audit_shares to quack_runtime using (
  org_id=quack.scope('org_id') and exists (select from quack.agency_roles where role in ('agency_admin','agency_staff'))
) with check (
  org_id=quack.scope('org_id') and exists (select from quack.agency_roles where role in ('agency_admin','agency_staff'))
);

-- The public routes get only an exact, active capability's approved revision.
create function quack.shared_audit_report(share_id uuid, digest text)
returns table(revision integer, payload jsonb, expires_at timestamptz)
language sql stable security definer set search_path=pg_catalog,quack
as $$
  select r.revision, r.payload - 'audit_id' - 'evidence' ||
    jsonb_build_object('evidence', coalesce((select jsonb_agg(jsonb_build_object(
      'id',e.value->>'id','kind',e.value->>'kind','label',e.value->>'label'))
      from jsonb_array_elements(r.payload->'evidence') as e), '[]'::jsonb)), s.expires_at
  from quack.website_audit_shares s
  join quack.website_audit_snapshots r on (r.org_id,r.id,r.revision)=(s.org_id,s.audit_id,s.revision)
  join quack.organisations o on o.id=s.org_id
  where s.id=share_id and s.token_digest=digest and s.revoked_at is null
    and s.expires_at>statement_timestamp() and o.archived_at is null
$$;

create function quack.shared_audit_image(share_id uuid, digest text, expected_revision integer, capture text)
returns bytea language sql stable security definer set search_path=pg_catalog,quack
as $$
  select i.content
  from quack.website_audit_shares s
  join quack.website_audit_snapshots r on (r.org_id,r.id,r.revision)=(s.org_id,s.audit_id,s.revision)
  join quack.website_audit_images i on (i.org_id,i.id)=(s.org_id,s.audit_id)
  join quack.organisations o on o.id=s.org_id
  where s.id=share_id and s.token_digest=digest and s.revoked_at is null
    and s.expires_at>statement_timestamp() and o.archived_at is null
    and s.revision=expected_revision and i.view_name=capture and i.sha256=r.payload->'images'->capture->>'sha256'
$$;

revoke all on function quack.shared_audit_report(uuid,text),quack.shared_audit_image(uuid,text,integer,text) from public;
grant execute on function quack.shared_audit_report(uuid,text),quack.shared_audit_image(uuid,text,integer,text) to quack_runtime;
