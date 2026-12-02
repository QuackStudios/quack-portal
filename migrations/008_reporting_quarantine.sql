alter table quack.connections add column quarantined_at timestamptz;

create policy active_reporting_connection on quack.reporting_snapshots
  as restrictive to quack_runtime
  using (exists (
    select 1 from quack.connections c
    where c.org_id=reporting_snapshots.org_id and c.provider=reporting_snapshots.provider
      and c.quarantined_at is null
  ))
  with check (exists (
    select 1 from quack.connections c
    where c.org_id=reporting_snapshots.org_id and c.provider=reporting_snapshots.provider
      and c.quarantined_at is null
  ));
