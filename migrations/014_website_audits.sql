create table quack.website_audit_drafts (
  org_id uuid not null references quack.organisations on delete restrict,
  id uuid not null,
  name text not null,
  status text not null check (status in ('draft','failed','approved')),
  stage text,
  revision integer not null default 1 check (revision > 0),
  payload jsonb,
  delivery_hash text not null,
  updated_at timestamptz not null default now(),
  primary key (org_id,id),
  check ((status = 'failed') = (payload is null)),
  check ((status = 'failed') = (stage is not null))
);
create table quack.website_audit_snapshots (
  org_id uuid not null,
  id uuid not null,
  revision integer not null,
  name text not null,
  payload jsonb not null,
  approved_by uuid not null,
  approved_at timestamptz not null default now(),
  primary key (org_id,id),
  foreign key (org_id,id) references quack.website_audit_drafts on delete restrict
);
create table quack.website_audit_images (
  org_id uuid not null,
  id uuid not null,
  view_name text not null check (view_name in ('desktop','mobile','service','contact')),
  sha256 text not null check (length(sha256) = 64),
  content bytea not null check (octet_length(content) between 45 and 2200000),
  primary key (org_id,id,view_name),
  foreign key (org_id,id) references quack.website_audit_drafts on delete restrict
);

alter table quack.website_audit_drafts enable row level security;
alter table quack.website_audit_snapshots enable row level security;
alter table quack.website_audit_images enable row level security;
grant select,insert on quack.website_audit_drafts,quack.website_audit_snapshots,quack.website_audit_images to quack_runtime;
grant update on quack.website_audit_drafts to quack_runtime;
create policy review_draft on quack.website_audit_drafts to quack_runtime using (
  org_id = quack.scope('org_id') and (
    org_id = quack.scope('audit_ingest_org') or exists (select from quack.agency_roles where role in ('agency_admin','agency_staff'))
  )
) with check (
  org_id = quack.scope('org_id') and (
    org_id = quack.scope('audit_ingest_org') or exists (select from quack.agency_roles where role in ('agency_admin','agency_staff'))
  )
);
create policy read_snapshot on quack.website_audit_snapshots for select to quack_runtime using (
  org_id = quack.scope('org_id') and (
    exists (select from quack.agency_roles where role in ('agency_admin','agency_staff'))
    or exists (select from quack.memberships m where m.org_id = website_audit_snapshots.org_id and m.user_id = quack.scope('user_id'))
  )
);
create policy approve_snapshot on quack.website_audit_snapshots for insert to quack_runtime with check (
  org_id = quack.scope('org_id') and approved_by = quack.scope('user_id')
  and exists (select from quack.agency_roles where role in ('agency_admin','agency_staff'))
);
create policy read_images on quack.website_audit_images for select to quack_runtime using (
  org_id = quack.scope('org_id') and (
    exists (select from quack.agency_roles where role in ('agency_admin','agency_staff'))
    or exists (select from quack.website_audit_snapshots s where s.org_id = website_audit_images.org_id and s.id = website_audit_images.id)
  )
);
create policy ingest_images on quack.website_audit_images for insert to quack_runtime with check (
  org_id = quack.scope('org_id') and org_id = quack.scope('audit_ingest_org')
);
