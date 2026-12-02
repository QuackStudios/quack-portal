create role quack_runtime nologin nosuperuser nobypassrls;
create schema quack;
revoke all on schema quack from public;
grant usage on schema quack to quack_runtime;

create function quack.scope(key text) returns uuid language sql stable
as $$ select nullif(current_setting('quack.' || key, true), '')::uuid $$;

create table quack.organisations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 70),
  kind text not null check (kind in ('trade','venue','shop')),
  timezone text not null default 'Australia/Brisbane',
  currency text not null default 'AUD' check (currency ~ '^[A-Z]{3}$'),
  required text not null check (length(required) between 1 and 45),
  review_threshold integer not null default 3 check (review_threshold between 1 and 50),
  min_source integer not null default 7 check (min_source between 3 and 100),
  created_at timestamptz not null default now()
);
create table quack.agency_roles (
  user_id uuid primary key,
  role text not null check (role in ('agency_admin','agency_staff'))
);
create table quack.memberships (
  org_id uuid not null references quack.organisations on delete restrict,
  user_id uuid not null,
  role text not null check (role in ('owner','admin','member','viewer')),
  created_at timestamptz not null default now(),
  primary key (org_id,user_id)
);
create index memberships_user on quack.memberships(user_id);
create table quack.invitations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references quack.organisations on delete restrict,
  email text not null,
  role text not null check (role in ('owner','admin','member','viewer')),
  token_digest text not null unique,
  expires_at timestamptz not null default now() + interval '72 hours',
  accepted_at timestamptz
);
create table quack.websites (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references quack.organisations on delete restrict,
  domain text not null,
  secret_version uuid not null default gen_random_uuid(),
  enabled boolean not null default true,
  unique (org_id,id),
  unique (org_id,domain)
);
create table quack.enquiries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  website_id uuid not null,
  form_id text not null,
  submission_id text not null,
  body_digest text not null,
  name text not null,
  email text,
  phone text,
  subject text,
  message text not null,
  service text not null,
  page text,
  referrer text,
  utm jsonb not null default '{}',
  submitted_at timestamptz not null default now(),
  received_at timestamptz not null default now(),
  status text not null default 'New' check (status in ('New','Reviewed','Contacted','Qualified','Won','Lost','Spam')),
  grade_override text check (grade_override in ('High Potential','Medium Potential','Needs Information','Likely Spam')),
  assigned_user uuid,
  sale_value numeric(12,2) check (sale_value is null or (status = 'Won' and sale_value >= 0)),
  sale_currency text check (sale_currency ~ '^[A-Z]{3}$'),
  outcome_date date,
  outcome_evidence text,
  updated_at timestamptz not null default now(),
  foreign key (org_id, website_id) references quack.websites(org_id,id) on delete restrict,
  foreign key (org_id, assigned_user) references quack.memberships(org_id,user_id) on delete restrict,
  unique (org_id,id),
  unique (website_id,form_id,submission_id)
);
create index enquiries_period on quack.enquiries(org_id, submitted_at desc,id);
create table quack.enquiry_notes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  enquiry_id uuid not null,
  author_id uuid not null,
  body text not null check (length(body) between 1 and 1000),
  created_at timestamptz not null default now(),
  foreign key (org_id,enquiry_id) references quack.enquiries(org_id,id) on delete restrict
);
create index enquiry_notes_parent on quack.enquiry_notes(org_id,enquiry_id,created_at);
create table quack.requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references quack.organisations on delete restrict,
  creator_id uuid not null,
  type text not null check (type in ('Website change','Technical support','General request','Service upgrade')),
  subject text not null check (length(subject) between 1 and 100),
  details text not null check (length(details) between 1 and 2500),
  status text not null default 'Submitted' check (status in ('Submitted','In progress','Resolved')),
  created_at timestamptz not null default now(),
  unique (org_id,id)
);
create index requests_org on quack.requests(org_id,created_at desc);
create table quack.request_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  request_id uuid not null,
  author_id uuid not null,
  body text not null check (length(body) between 1 and 1500),
  created_at timestamptz not null default now(),
  foreign key (org_id,request_id) references quack.requests(org_id,id) on delete restrict
);
create index request_messages_parent on quack.request_messages(org_id,request_id,created_at);
create table quack.audit_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references quack.organisations on delete restrict,
  actor_id uuid,
  action text not null,
  target_id uuid,
  changes jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_org on quack.audit_events(org_id,created_at desc);
create table quack.user_preferences (
  user_id uuid primary key,
  theme text not null default 'dark' check (theme in ('light','dark'))
);
create table quack.insight_feedback (
  org_id uuid not null references quack.organisations on delete restrict,
  user_id uuid not null,
  insight text not null,
  period_end date not null,
  state text not null check (state in ('reviewed','dismissed')),
  primary key (org_id,user_id,insight,period_end)
);

grant select on all tables in schema quack to quack_runtime;
grant insert on quack.organisations, quack.memberships, quack.invitations, quack.websites,
  quack.enquiries, quack.enquiry_notes, quack.requests, quack.request_messages, quack.audit_events,
  quack.user_preferences, quack.insight_feedback to quack_runtime;
grant update on quack.organisations, quack.invitations, quack.enquiries, quack.requests,
  quack.user_preferences, quack.insight_feedback to quack_runtime;
grant delete on quack.memberships to quack_runtime;

alter table quack.agency_roles enable row level security;
create policy own_agency_role on quack.agency_roles for select to quack_runtime using (user_id = quack.scope('user_id'));
alter table quack.memberships enable row level security;
create policy own_membership on quack.memberships for select to quack_runtime using (user_id = quack.scope('user_id'));
create policy scoped_memberships on quack.memberships to quack_runtime
  using (org_id = quack.scope('org_id')) with check (org_id = quack.scope('org_id'));
alter table quack.organisations enable row level security;
create policy visible_orgs on quack.organisations for select to quack_runtime using (
  id = quack.scope('org_id') or exists (select from quack.memberships m where m.org_id = id)
  or exists (select from quack.agency_roles a where a.role in ('agency_admin','agency_staff'))
);
create policy write_org on quack.organisations for all to quack_runtime
  using (id = quack.scope('org_id')) with check (id = quack.scope('org_id'));
alter table quack.user_preferences enable row level security;
create policy own_preferences on quack.user_preferences to quack_runtime
  using (user_id = quack.scope('user_id')) with check (user_id = quack.scope('user_id'));

do $$
declare name text;
begin
  foreach name in array array['websites','enquiries','enquiry_notes','requests','request_messages','audit_events','invitations','insight_feedback']
  loop
    execute format('alter table quack.%I enable row level security', name);
    execute format('create policy scoped_rows on quack.%I to quack_runtime using (org_id = quack.scope(''org_id'')) with check (org_id = quack.scope(''org_id''))', name);
  end loop;
end $$;
create policy resolve_website on quack.websites for select to quack_runtime using (id = quack.scope('website_id'));
alter table quack.invitations add column lookup_id uuid not null default gen_random_uuid() unique;
create policy resolve_invitation on quack.invitations for select to quack_runtime using (lookup_id = quack.scope('invitation_id'));
