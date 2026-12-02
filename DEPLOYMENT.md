# Development, staging and deployment

For the Cloudflare Worker authorised to use the existing hosted development project, see the [staging runbook](docs/cloudflare-staging.md).

Use independent Supabase projects and secrets for development, staging and production. For the local application backed by a hosted Supabase project, follow [hosted development](docs/hosted-development.md). For local Supabase, install Docker Desktop and the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started). Run `supabase init` from a dedicated local infrastructure directory, then `supabase start`. Use the displayed local PostgreSQL URL, Auth URL and public key. The local CLI includes a mail inbox for development. The portal migrations run through the project’s Node migration script rather than Supabase’s migration directory.

## Hosted service

1. Build frontend and backend with Node.js 24. Deploy a single Node service with the generated `dist/` and `build/` directories and production dependencies. Start with `npm start`, `NODE_ENV=production`, `HOST=0.0.0.0` and the platform port.
2. Run migrations with the separate migration owner from an approved release job. Deploy the runtime with the restricted database login configured in [database setup](DATABASE.md).
3. Point the portal DNS name at the service’s TLS proxy. Set `PORTAL_ORIGIN` to the public HTTPS origin. Keep the app and API on the same host. Protect health endpoints as applicable and route availability checks to `/readyz`.
4. Set the Supabase Auth Site URL and allowed redirects to the portal URL, disable public sign-ups, configure custom SMTP, and enable email confirmations. Follow the [password recovery runbook](docs/password-recovery.md) for the invitation and password reset templates. Test delivery, link expiry and recovery with dedicated staging identities.
5. Bootstrap an agency administrator, create pilot organisations and configure [client invitation email](docs/client-onboarding.md). Agency administrators mark each workspace ready and choose when to send the invitation.
6. Configure Google OAuth and optional model access only with approved staging credentials. Use the exact Google callback and the provider settings in [integrations](INTEGRATIONS.md).
7. Configure request, 5xx, readiness, rejected ingestion and integration failure alerts. Collect JSON logs without request bodies, query strings or secrets. Schedule `npm run sync:google` independently of the web service, for example daily. Set `GOOGLE_SYNC_ORGS` to the approved workspace UUIDs. The job syncs the current and prior 30-day windows, caches successful results and records failures.

For budget planning on 22 November 2026, one low-volume pilot environment is approximately **US$32/month** before taxes or overages. This assumes one US$7 Render web service, a US$25 Supabase Pro project within included compute and usage, and SMTP within Resend’s published free tier. Additional staging infrastructure, domains, scheduled jobs, extended retention, point-in-time recovery and model usage may add costs. [Render pricing](https://render.com/pricing) · [Supabase pricing](https://supabase.com/pricing) · [Resend pricing](https://resend.com/pricing)

## Restore and incident handling

Use managed encrypted backups and point-in-time recovery where the agreed objectives require it. Agree recovery point and recovery time targets, schedule a staging restore drill, and verify both Auth identities and the portal schema after restore. Keep recovery copies separated by environment and control access to encryption keys.

For suspected exposure or a cross-tenant incident, preserve correlation IDs and audit events, restrict the affected access, rotate credentials and signing keys as appropriate, revoke sessions or grants, and review the affected data with the incident owner. Keep a record of established impact and required notifications. For a faulty release, pause scheduled work, roll back to a compatible application artifact and forward-fix the migration or use the approved restore procedure.
