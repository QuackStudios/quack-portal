alter table quack.website_audit_mail
  drop constraint website_audit_mail_mode_check,
  add constraint website_audit_mail_mode_check check (mode in ('simulate','staging-test','live'));
