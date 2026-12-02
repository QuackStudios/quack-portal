create table quack.ai_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references quack.organisations on delete restrict,
  actor_id uuid not null,
  insight_type text not null,
  period_start date not null,
  period_end date not null,
  evidence_digest text not null,
  model text not null,
  prompt_version text not null,
  status text not null check (status in ('pending','success','error')),
  action text,
  input_tokens integer,
  output_tokens integer,
  created_at timestamptz not null default now(),
  check (period_end>=period_start)
);
create index ai_runs_sequence on quack.ai_runs(org_id,created_at desc);
create index ai_runs_evidence on quack.ai_runs(org_id,evidence_digest,status);
alter table quack.ai_runs enable row level security;
create policy scoped_ai_runs on quack.ai_runs to quack_runtime
  using (org_id=quack.scope('org_id')) with check (org_id=quack.scope('org_id'));
grant select,insert,update on quack.ai_runs to quack_runtime;
