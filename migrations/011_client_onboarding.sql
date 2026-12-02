alter table quack.organisations add column onboarding_ready_at timestamptz;

-- Preserve readiness for accessible workspaces and valid invitations issued before onboarding.
update quack.organisations o set onboarding_ready_at=now()
where exists (select 1 from quack.memberships m where m.org_id=o.id)
  or exists (select 1 from quack.invitations i where i.org_id=o.id and i.expires_at>now());

alter table quack.invitations
  add column recipient_name text,
  add column revoked_at timestamptz,
  add column delivery_status text not null default 'manual'
    check (delivery_status in ('manual','sending','sent','failed')),
  add column delivery_error text check (delivery_error in ('rate_limited','unavailable')),
  add column last_delivery_attempt_at timestamptz,
  add column sent_at timestamptz;
create index invitations_org_recipient on quack.invitations(org_id,email);

-- Expose only an existence check for a valid emailed invitation. The runtime
-- role receives no direct access to Auth tables.
create function quack.invitation_account_exists(invite uuid, digest text) returns boolean
language sql stable security definer set search_path=pg_catalog,quack as $$
  select exists (
    select 1 from quack.invitations i join auth.users u on lower(u.email)=i.email
    where i.lookup_id=invite and i.lookup_id=quack.scope('invitation_id') and i.token_digest=digest
      and i.delivery_status='sent' and i.revoked_at is null and i.accepted_at is null and i.expires_at>statement_timestamp()
  );
$$;
revoke all on function quack.invitation_account_exists(uuid,text) from public;
grant execute on function quack.invitation_account_exists(uuid,text) to quack_runtime;
