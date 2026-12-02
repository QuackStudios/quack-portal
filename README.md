# Quack Portal

Quack Studios’ client portal uses the original Sites frontend with a same-origin Fastify API, PostgreSQL and Supabase Auth. Existing Sites fixtures remain available in the local demonstration. The authenticated server supplies real workspace data and serves a runtime that disables the demo adapter.

## Run on Windows

Install Node.js 24 LTS. From the workspace directory run:

```powershell
npm.cmd ci
npm.cmd run dev
```

Open [the local demo](http://127.0.0.1:4173/). Demo changes stay in that browser and are separate from the authenticated application. Stop the demo before starting the API on the same port.

For a local application backed by a separate hosted Supabase project, follow the [hosted development setup](docs/hosted-development.md). It covers dashboard setup, TLS, migration and restricted login provisioning, the agency identity, and browser verification with two tenants. For a local Supabase stack or a manually configured database, follow [deployment](DEPLOYMENT.md) and [database setup](DATABASE.md). With a manually configured `.env`, run:

```powershell
npm.cmd run migrate
npm.cmd run build
npm.cmd run build:server
npm.cmd start
```

The API serves the browser on the configured origin. `/healthz` checks the process and `/readyz` verifies database connectivity, the runtime role and expected schema access. See [implementation status](IMPLEMENTATION_STATUS.md) for verified and pending features.

## Run in GitHub Codespaces

From the GitHub repository, choose **Code → Codespaces → Create codespace**. The dev container installs the dependencies with Node.js 24. In the Codespaces terminal, run `npm run dev` and open **Quack Portal demo** on port `4173` in the **Ports** tab.

The demo runs without credentials. For authenticated development, use the separate Supabase development project described in the [hosted development setup](docs/hosted-development.md).

## Verification

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
```

The tests compile the server and run against isolated PostgreSQL via PGlite with controlled identities. Set `PLAYWRIGHT_BROWSER` to the path of a local Chrome executable to include the browser journey. For a bundled Chromium, run `npx.cmd playwright install chromium` and set `$env:PLAYWRIGHT_BROWSER='bundled'`. Build browser assets before running this test. On macOS and Linux use `npm` and `npx`.

- [Architecture](ARCHITECTURE.md)
- [Database and migrations](DATABASE.md)
- [Security and privacy](SECURITY.md)
- [Integrations](INTEGRATIONS.md)
- [API](docs/api.md)
- [Deployment](DEPLOYMENT.md)
- [Client onboarding and invitation email](docs/client-onboarding.md)
- [Production readiness](PRODUCTION_READINESS.md)
