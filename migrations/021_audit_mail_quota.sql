alter table quack.website_audit_mail
  add column retry_at timestamptz,
  add column authorised_by uuid,
  add column payload_digest text check (payload_digest ~ '^[a-f0-9]{64}$'),
  add column window_started_at timestamptz,
  add column window_attempts integer not null default 0 check (window_attempts >= 0);

update quack.website_audit_mail
  set window_started_at=created_at,window_attempts=attempts
  where state in ('sending','failed') and attempts>0;

create index website_audit_mail_recovery on quack.website_audit_mail(mode,retry_at,last_attempt_at)
  where state in ('queued','sending','failed');
