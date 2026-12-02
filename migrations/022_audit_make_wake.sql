alter table quack.website_audit_requests
  add column make_wake_at timestamptz,
  add column make_wake_attempts integer not null default 0,
  add column make_wake_state text check (make_wake_state in ('sending','accepted','failed'));
