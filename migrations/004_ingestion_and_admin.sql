create table quack.site_delivery_windows (
  org_id uuid not null,
  website_id uuid not null,
  minute timestamptz not null,
  deliveries integer not null check (deliveries between 1 and 60),
  primary key(org_id,website_id),
  foreign key(org_id,website_id) references quack.websites(org_id,id) on delete restrict
);
alter table quack.site_delivery_windows enable row level security;
create policy scoped_delivery_window on quack.site_delivery_windows to quack_runtime
  using (org_id=quack.scope('org_id')) with check (org_id=quack.scope('org_id'));
grant select,insert,update on quack.site_delivery_windows to quack_runtime;
grant update(role) on quack.memberships to quack_runtime;
alter table quack.projects drop constraint projects_pkey;
alter table quack.projects add primary key(org_id,id);
