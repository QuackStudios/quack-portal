create policy editable_reporting_connection on quack.connections
  as restrictive for update to quack_runtime
  using (quarantined_at is null)
  with check (quarantined_at is null);

create policy removable_reporting_connection on quack.connections
  as restrictive for delete to quack_runtime
  using (quarantined_at is null);
