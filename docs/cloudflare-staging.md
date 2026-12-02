# Cloudflare staging

The staging deployment uses the existing Fastify server through the Cloudflare Node HTTP adapter. It serves the authenticated frontend and API from `https://quack-portal-staging.andrew-94e.workers.dev`. The standalone Node server still supports local development. Staging uses the existing hosted Supabase development project and the existing Google agency grant.

Verified version `515f9ea6-5517-4408-a763-bc986c2da76a` passed both health endpoints, Chrome password sign-in, secure host-only session cookies, sign-out, tenant-denial checks, cached GA4 and Search Console reads, live Google property discovery and signed external HTTPS delivery checks. The test enquiry has a Unicode company name and is marked Spam. The Cloudflare adapter builds the fixed Fastify route table at module startup, where Workers permit its code generation. Request-level validation uses Zod without JIT. The Google server calls handle redirects manually and reject any non-success response so credentials cannot be forwarded by a redirect. [Cloudflare Node HTTP](https://developers.cloudflare.com/workers/runtime-apis/nodejs/http/) · [Cloudflare compatibility flags](https://developers.cloudflare.com/workers/configuration/compatibility-flags/)

## Database and request security

- `QUACK_DB` is the staging Hyperdrive binding. It connects to the existing Supabase endpoint with the restricted `quack_login` login, `verify-full` TLS and the verified Supabase root CA. Hyperdrive query caching is disabled because RLS depends on transaction context. The connection limit is configured at five.
- Each application transaction opens its own PostgreSQL client, starts `BEGIN`, runs `SET LOCAL ROLE quack_runtime`, and sets user, organisation, website or invitation context with `set_config(..., true)`. It commits or rolls back before releasing the client. Hyperdrive retains the origin connection for that transaction and resets it before reuse. The local Node server continues to use its normal connection pool. [Hyperdrive connection pooling](https://developers.cloudflare.com/hyperdrive/concepts/connection-pooling/) · [Supabase integration](https://developers.cloudflare.com/workers/databases/third-party-integrations/supabase/)
- Fastify retains same-origin checks, secure host-only Auth cookies, Supabase identity validation and role checks. Workers preview URLs are disabled. Use the exact staging origin. Cloudflare rate limits supplement the existing Fastify checks for Auth and signed intake. The database still limits accepted signed submissions to 60 per site per minute. The public form endpoint does not require an interactive login. A hostname-wide Access policy would block Apps Script and callbacks, so retain application authentication or confirm explicit path exceptions before enabling one. [Workers rate limits](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
- Built assets are restricted to the portal allowlist and served with the existing Fastify headers. `dist/` excludes the demo dataset. Wrangler stores the runtime settings as `secret_text` bindings. Migration-owner credentials stay with the operator. The optional Auth Admin key is used only for [first-time client activation](client-onboarding.md). Existing Google refresh tokens remain encrypted in PostgreSQL.
- Cloudflare Cron runs the Google scheduler once per minute in UTC. It processes one due property per invocation. The manual sync controls and local operator command are still available. [Google reporting automation](google-reporting-automation.md)

## Dashboard configuration

In the Supabase development project’s **Authentication > URL Configuration**, keep the localhost URL and add `https://quack-portal-staging.andrew-94e.workers.dev/` to **Redirect URLs**. If preparing an invite or recovery template for the staging origin, use the portal’s `token_hash` and `type` query parameters, as described in the Auth cutover guide. Preserve any working localhost flow.

In Google Cloud, open **Google Auth Platform > Clients** and edit the existing agency Web application client. Add `https://quack-portal-staging.andrew-94e.workers.dev/api/google/callback` to **Authorised redirect URIs**, preserving the current localhost entry. Do the same for a separately configured self-service OAuth client if enabled. There is no need to revoke the existing grant to serve or sync reports. [Google OAuth redirect requirements](https://developers.google.com/identity/protocols/oauth2/web-server)

## Deployment and rollback

Use Node.js 24 and the repository’s pinned Wrangler version. `wrangler.staging.jsonc` is ignored and records the staging Worker name, account ID, origin and Hyperdrive ID. `wrangler.staging.example.jsonc` supplies the structure. Keep the Worker name `quack-portal-staging` and use the existing staging resources for redeployments.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run build:server
npm.cmd exec -- wrangler login
node scripts/cloudflare-stage.mjs --dry-run
node scripts/cloudflare-stage.mjs
```

Use `node scripts/cloudflare-stage.mjs --preflight` to check required Worker secret names before a code release. Provision credentials once in the staging dashboard. Ordinary deployments keep existing secrets and dashboard variables and send no local `.env` values. Manage email and CRM modes as dashboard secrets, outside Wrangler `vars`. `PORTAL_ORIGIN` is public and `QUACK_DB` supplies the restricted database connection. Keep ingestion and token encryption keys with this database so existing website signatures and grants continue to work. Keep migration-owner credentials in the operator vault.

After deployment, record the Wrangler version ID. Run `node scripts/cloudflare-stage-check.mjs` to verify the HTTPS endpoints, Chrome sign-in, member denial, report reads, callback and invalid signature rejection. It uses the existing local verification identities in `.env.supabase-smoke`. Use `--signed-test` to create or replay one labelled staging enquiry, verify persistence and mark it Spam to keep it out of reporting. Then follow the [Apps Script handoff](../GOOGLE_APPS_SCRIPT_INTEGRATION.md) for the separate sender test.

Roll back to a known-good version with `npm.cmd exec -- wrangler rollback VERSION_ID --config wrangler.staging.jsonc`. If there is no known-good version, disable the staging Worker’s `workers.dev` route in its dashboard and leave Apps Script forwarding disabled. A Worker rollback changes traffic and code only. It leaves Supabase records, migrations and existing credentials in place.

## Costs and fallback

Workers plus Hyperdrive can run at USD 0 incremental per month within Free plan limits. Cloudflare documents 100,000 Worker requests and 100,000 Hyperdrive SQL statements per day, and 10 ms of CPU per Worker invocation on Free. Check edge resource-limit errors under representative traffic before treating staging as reliable for live form delivery. Containers keep the conventional Node runtime, but require Workers Paid, starting at USD 5 per month, plus usage beyond included allowances. No Container or plan upgrade is used by this deployment. [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) · [Hyperdrive pricing](https://developers.cloudflare.com/hyperdrive/platform/pricing/) · [Containers pricing](https://developers.cloudflare.com/containers/platform/pricing/)
