# Portal API

The authenticated frontend uses a same-origin JSON API with HTTP-only cookies. Send the configured Origin on writes. Errors use `{ error: { code, message, requestId } }`. Access checks run on each request. Ordinary success responses use 200, created records use 201 and sessions or removals may use 204.

| Routes | Purpose |
| --- | --- |
| `POST /api/auth/{sign-in,refresh,sign-out,recover,verify}`, `PUT /api/auth/password` | Session and account recovery |
| `GET /api/me`, `PUT /api/me/preferences` | Verified user, visible workspaces and theme |
| `POST /api/agency/organisations` | Agency-admin onboarding |
| `GET /api/orgs/:org/workspace` | Scoped projects, requests, memberships’ workspace metadata, services, connections, activity and rule settings |
| `GET /api/orgs/:org/enquiries` | Enquiry list with start/end dates, search, status, service, source, grade, latest/oldest/name sort, limit and offset |
| `GET /api/orgs/:org/enquiries/:id`, `PATCH /api/orgs/:org/enquiries/:id` | Detail, status, assignment, confirmed outcomes, qualification overrides and notes |
| `POST /api/forms/:id/submissions` | Signed website form intake |
| `POST /api/orgs/:org/requests`, `PATCH /api/orgs/:org/requests/:id` | Create a request, add a message or update agency status. Requests are listed in the workspace response. |
| `PUT /api/orgs/:org/projects/:id`, `PUT /api/orgs/:org/entitlements/:service` | Agency-admin projects and services |
| `PUT /api/orgs/:org/profile`, `PUT /api/orgs/:org/insight-feedback` | Qualification criteria and personal review/dismissal |
| `GET /api/orgs/:org/members`, `PUT /api/orgs/:org/settings`, `PUT/DELETE /api/orgs/:org/members/:id`, `POST /api/orgs/:org/invitations`, `POST /api/invitations/accept` | Workspace membership |
| `POST /api/orgs/:org/onboarding/ready` | Agency-admin approval to invite clients into a draft workspace |
| `GET /api/orgs/:org/invitations`, `POST /api/orgs/:org/invitations/send`, `POST /api/orgs/:org/invitations/:id/{resend,revoke}` | Invitation status and email controls for authorised workspace administrators |
| `POST /api/invitations/{inspect,activate}` | Validate an invitation link, or choose a password, accept membership and start a verified session for a new account |
| `POST /api/orgs/:org/websites`, `POST /api/orgs/:org/websites/:id/test` | Register a site or verify a signed synthetic delivery. Signing keys are provisioned by the host CLI. |
| `POST /api/orgs/:org/insights/:insight/interpret` | Returns an optional bounded AI-selected or deterministic recommendation |
| `GET/DELETE /api/orgs/:org/agency-google`, `POST /api/orgs/:org/agency-google/start`, `POST /api/agency/google/complete` | Agency-only account state, OAuth and explicit shared revocation |
| `GET /api/orgs/:org/agency-google/:provider/properties`, `PUT/DELETE /api/orgs/:org/agency-google/:provider/property` | Agency-only discovery, assignment and unlinking |
| `POST /api/orgs/:org/google/:provider/start`, `GET /api/google/callback`, `POST /api/google/complete` | Google OAuth initiation and completion |
| `GET /api/orgs/:org/google/:provider/properties`, `PUT /api/orgs/:org/google/:provider/property`, `POST /api/orgs/:org/google/:provider/sync`, `DELETE /api/orgs/:org/google/:provider` | Google property, sync and disconnection |
| `GET /api/orgs/:org/reports?start=&end=` | Daily portal enquiry aggregates and cached Google reports for an exact inclusive reporting window |
| `GET /healthz`, `GET /readyz` | Process and DB checks |

The list endpoint returns `{items,nextOffset}` and allows 1–100 records per response. An absent `nextOffset` is represented by null. Reports accept up to 365 inclusive days per window.
