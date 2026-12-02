# Frontend baseline and domain behavior

See [production architecture](../ARCHITECTURE.md) for the authenticated system and [API contracts](api.md) for current endpoints.

The original Quack Studios Sites release uses browser ES modules, CSS, hash navigation and local storage. Its demonstration records are fixed through 21 November 2026, with workspace-specific fixtures for Northline Plumbing, Willow & Stone, and Form & Field. Starting the demo server loads those local fixtures. Building the production browser assets excludes them.

| Source | Role |
| --- | --- |
| `src/app.mjs` | Shell, hash navigation, forms, actions, authentication and organisation switching |
| `src/screens.mjs` | Overview, Website Analytics, Enquiries, Action Centre, Projects & Requests, My Services, Settings & Integrations, Agency Admin and conditional commercial outcomes |
| `src/ui.mjs`, `src/charts.mjs`, `src/styles.css` | Accessible controls, chart components, theme and responsive layout |
| `src/demo.mjs`, `src/api.mjs` | Browser-local demonstration and authenticated data adapters |
| `src/domain.mjs` | Inclusive reporting dates, metric formulas, deterministic qualification and observation thresholds |
| `contracts/portal.d.ts`, `contracts/api.d.ts` | Legacy frontend shapes and authenticated API contracts |

Reporting periods are inclusive and compared with the immediately preceding equal-length window. The enquiries figure counts distinct captured submissions with genuine qualification and non-Spam status. Qualified enquiries are genuine High Potential or Medium Potential records including overrides. The aggregate enquiry rate uses captured enquiries divided by corresponding GA4 sessions when the sources have compatible time zones. A missing source yields an unavailable metric. Manual won amounts and independently verified payments are separate evidence types. Booking and orders screens are conditional in the demo while live providers remain pending.
