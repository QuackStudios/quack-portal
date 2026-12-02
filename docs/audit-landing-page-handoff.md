# Quack Studios audit landing-page handoff

The landing page owns its public form and server-side submission adapter. Deploy the Portal backend from the Portal repository.

## Production site and intake

Host the public form at `https://quackstudios.com.au/website-audit`. The browser posts to a same-origin handler on the main site. That handler checks the browser origin, rate limits by visitor IP, verifies a server-side bot challenge for the expected hostname and action, and forwards the validated body to `POST https://portal.quackstudios.com.au/api/audit-workflow/requests`. Keep `AUDIT_REQUEST_KEY` in the main site's server-side secret store. The browser receives the receipt only. The Portal API does not require cross-origin browser access. Private report links use `https://portal.quackstudios.com.au/audit/shared/...`.

The Portal keeps production intake closed until `AUDIT_INTAKE_ENABLED=true` and production email, CRM and Make delivery are configured. Keep the public landing form disabled until the production Portal and provider checks pass. An authenticated request against closed intake receives HTTP 503 `audit_intake_closed` and creates no audit. A browser should see a generic availability message.

The production Cloudflare relay is attached only to `https://quackstudios.com.au/api/audit-requests`. Its own gate remains `AUDIT_LANDING_OPEN=false`, and a same-origin POST returns `503 intake_unavailable`. The existing bearer and Turnstile secret are bound on the Worker. The future main-site form renders Turnstile with public site key `0x4AAAAAAGa-AQdDfPFMxYVg` and action `website-audit`, and sends the token as `turnstileToken` on the existing JSON form request. The relay checks the hostname and action and strips the token before forwarding. Keep all layout and artwork in the main-site project and keep the contract independent of its design.

## Staging endpoint

`POST https://quack-portal-staging.andrew-94e.workers.dev/api/audit-workflow/requests`

Send `Content-Type: application/json` and `Authorization: Bearer <AUDIT_REQUEST_KEY>` from the landing page **server only**. Keep the key in that host's secret store. Use your own public form endpoint, rate-limit by sender IP, and verify the anti-bot challenge server-side before forwarding. Do not forward browser headers, challenge tokens or marketing cookies. Generate a submission UUID once and keep it with the unchanged payload on network retries.

```json
{
  "id": "2b9862a5-3445-4628-89b8-0449deda5805",
  "firstName": "Sample",
  "lastName": "Prospect",
  "businessName": "Example Business",
  "email": "prospect@example.invalid",
  "phone": "+61 400 000 000",
  "websiteUrl": "https://example.com/",
  "message": "Improve service enquiries",
  "consent": {"auditContact": true, "privacyNoticeVersion": "2026-11-25", "marketing": false},
  "honeypot": ""
}
```

Required names are 1–60 characters each. Business name is 1–120. Email is a valid address up to 254 characters. Phone is 7–35 characters with at least seven digits and optional spaces, parentheses, periods, hyphens or a leading plus. Website must be a public-looking HTTPS homepage up to 300 characters with no subpath, query, fragment, user credentials, explicit non-default port, IP literal or reserved name. The optional message is 1–1,500 characters. Consent requires `auditContact:true` and a `privacyNoticeVersion` of 1–40 characters. Marketing defaults to false and triggers no marketing action. Optional honeypot must be empty. Extra fields are rejected.

| HTTP | Portal response and landing-page behaviour |
| --- | --- |
| 201 | `{"auditId":"<uuid>","status":"queued"}`. Show receipt confirmation. |
| 200 | Same JSON for an identical replay. Show the same confirmation. |
| 400 | Invalid payload, missing consent or honeypot filled. Ask the visitor to check their details. |
| 409 | `audit_request_conflict` for changed data under the same ID or `audit_duplicate_request` for the same email and website within a day. Show a friendly recent-request message for the latter. |
| 429 | Route or email rate limit. Retry later. The Portal allows up to three accepted requests per email per hour across sites. |
| 403 / 404 | Missing, invalid or unconfigured integration credentials. Log a redacted server-side error and show a generic error to the visitor. |
| 5xx / network | Keep the same UUID and payload for retry. Show a temporary failure message. |

Portal errors use `{"error":{"code":"…","message":"…","requestId":"…"}}`. Return only the visitor-friendly status and their public reference. Never return a CRM ID, bearer credential, raw provider error or agency URL. Quack Portal owns acknowledgement and report email delivery. The landing page forwards requests and displays the Portal receipt. Keep its own acknowledgement disabled. Staging simulates audit email by default and can send to an explicit allowlist in `staging-test` mode. The prospect does not need to create an account. [Portal delivery runbook](workspace-crm.md#restricted-staging-email-test)
