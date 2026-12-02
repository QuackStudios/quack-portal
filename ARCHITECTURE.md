# Quack Portal architecture

The Sites source export has nine hash-routed screens. Overview and Analytics use frozen traffic fixtures. Enquiries, Projects & Requests, My Services, Action Centre, Settings & Integrations, Agency Admin and the conditional Bookings & Revenue screen reuse the same workspaces and shared domain formulas. Demo storage holds workspace and theme preferences, workspace creation, lead edits (status, grade, notes and sale value), qualification settings, support and upgrade requests, replies, and audit/preview events. Attachment entries are filenames. The export has no Git metadata.

The baseline frontend build and six domain tests passed with the available Node 22.16.0. The original package expects Node 24, and that remains the deployment target.

The implementation sequence is to add the PostgreSQL schema, a restricted database role and same-origin API, then Supabase sessions and membership checks, signed website intake, and an authenticated data adapter for the existing screens. Projects, services, reporting and provider jobs build on those same tenant boundaries.

The Node service serves browser assets and APIs on one origin. The demo starts through a distinct local command. Production starts with required backend configuration and never falls back to demo data. Postgres stores portal records in a private schema. Supabase manages identity and email. The API checks membership and roles and supplies transaction-local scope for RLS. Provider credentials will remain server-side.

See [implementation status](IMPLEMENTATION_STATUS.md) for verified scope and remaining milestones.
