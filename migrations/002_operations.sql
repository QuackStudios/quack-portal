create table quack.projects (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references quack.organisations on delete restrict,
  name text not null,
  status text not null check (status in ('Planned','In progress','Complete')),
  description text not null,
  milestones jsonb not null default '[]' check (jsonb_typeof(milestones)='array'),
  updated_at timestamptz not null default now()
);
create index projects_org on quack.projects(org_id,updated_at desc);
create table quack.service_catalogue (
  id text primary key,
  name text not null,
  description text not null
);
insert into quack.service_catalogue values
 ('care','Website Care','Maintenance and support for your website.'),
 ('analytics','Website Analytics','Website performance reporting.'),
 ('leadflow','LeadFlow','Website enquiry capture and qualification.'),
 ('seo','Local SEO','Search visibility and optimisation.'),
 ('crm','CRM Integration','Connect the client system of record.');
create table quack.entitlements (
  org_id uuid not null references quack.organisations on delete restrict,
  service_id text not null references quack.service_catalogue on delete restrict,
  status text not null check (status in ('Active','Paused')),
  primary key (org_id,service_id)
);
create table quack.connections (
  org_id uuid not null references quack.organisations on delete restrict,
  provider text not null,
  external_id text,
  status text not null check (status in ('disconnected','connected','error')),
  last_synced_at timestamptz,
  primary key (org_id,provider)
);
alter table quack.requests add column service_id text references quack.service_catalogue on delete restrict;
grant select on quack.projects,quack.service_catalogue,quack.entitlements,quack.connections to quack_runtime;
grant insert,update on quack.projects,quack.entitlements to quack_runtime;
grant update (secret_version,enabled) on quack.websites to quack_runtime;
do $$
declare name text;
begin
  foreach name in array array['projects','entitlements','connections']
  loop
    execute format('alter table quack.%I enable row level security', name);
    execute format('create policy scoped_rows on quack.%I to quack_runtime using (org_id = quack.scope(''org_id'')) with check (org_id = quack.scope(''org_id''))', name);
  end loop;
end $$;
drop policy scoped_rows on quack.insight_feedback;
create policy own_insight_feedback on quack.insight_feedback to quack_runtime
 using (org_id=quack.scope('org_id') and user_id=quack.scope('user_id'))
 with check (org_id=quack.scope('org_id') and user_id=quack.scope('user_id'));
