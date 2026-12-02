# Database and migrations

The portal uses the private `quack` schema. The migrations add organisations, memberships, agency roles, invitations, websites, enquiry notes and audit history, support requests and comments, projects and milestones, service entitlements, Google connections and encrypted refresh tokens, reports, and sync runs. IDs are UUIDs except provider and catalogue identifiers. Composite foreign keys bind enquiry notes, assignments and websites to their organisations. Deletes are restricted for customer records and cascade from a disconnected Google connection to its cached reports and sync history.

For hosted development, the [setup command](docs/hosted-development.md) applies migrations, provisions the runtime login and verifies RLS. Apply migrations on a dedicated development or staging database first. The runner takes a PostgreSQL advisory lock, applies each file in a transaction, and records a checksum. Preserve applied files and use new migrations for changes. Use a direct or session-pooled PostgreSQL connection for the migration runner.

Connect with the migration owner in the SQL editor or psql to provision a separate login. Set its generated password using a secure tool or psql’s interactive password prompt.

```sql
create role quack_login login noinherit nosuperuser nobypassrls nocreatedb nocreaterole;
grant quack_runtime to quack_login;
```

Use this login in `DATABASE_URL` and grant database CONNECT if the host restricts it. Use TLS with server verification on hosted PostgreSQL. The hosted development helper uses the downloaded Supabase CA and the session pooler on port 5432, where the usernames are `postgres.<project-ref>` and `quack_login.<project-ref>`. The runtime switches to `quack_runtime` only within a transaction. Scope is set after membership authorisation. The separate website lookup policy exposes the selected website to the application long enough to verify its signature. An invitation lookup uses the same pattern with a hashed token and verified email.

Create the first agency identity through Supabase Auth, then run the statement below with its verified Auth user UUID. Restrict who can perform this operation. Portal roles are independent of Auth user metadata.

```sql
insert into quack.agency_roles(user_id,role)
values ('00000000-0000-0000-0000-000000000000','agency_admin');
```

PostgreSQL stores event timestamps as `timestamptz`. Enquiry reporting uses the organisation’s IANA time zone. Confirmed sale values store the currency at entry. GA4 and Search Console keep their source time zones. Postgres and Supabase Auth are deployed as one environment but their migrations and backups must include both data sets.

Test forward migrations against a restored staging copy. Roll back application changes through a previous compatible build when possible. Restore destructive database changes through an approved recovery procedure with a documented data-loss window.
