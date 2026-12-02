# Integrations

## Agency-managed onboarding

In **Agency Admin**, select the client workspace from the organisation switcher or create it with **Add workspace**. The **Client onboarding** panel brings together the assigned Google properties, signed form delivery, qualification rules and invitations. A client can use the workspace while optional integrations are still pending.

1. Connect the **Agency Google account** once with the agency's authorised Google identity.
2. Open **Manage Google Analytics 4** or **Manage Search Console** for the selected workspace. Confirm the client name, website and property ID before assigning. Select a property dedicated to that client. Each Google property can be linked to one workspace per provider. The agency assignment verifies Search Console against an enabled website domain and checks all GA4 streams against the workspace's enabled websites.
3. Sync the current and prior reporting periods. The panel shows the source, assigned property ID, latest successful sync and error code. Failed syncs preserve earlier snapshots.
4. Register the client website and send a synthetic signed delivery. Review the qualification rule, then issue the client invitation.

For existing GA4 properties, ask a property administrator to grant the agency identity Viewer access and select the property already collecting the site's traffic. For a site without GA4, create a property and install the correct tag once. [Google Analytics property access](https://support.google.com/analytics/answer/9305788) · [Set up GA4](https://support.google.com/analytics/answer/9304153)

For existing Search Console properties, ask a verified owner to grant the agency identity access. For new properties, add and verify the site first. A Domain property uses DNS verification, and a URL-prefix property can use other supported methods. [Search Console verification](https://support.google.com/webmasters/answer/9008080)

## Website enquiries

Keep the website’s normal email and CRM delivery. After form validation and abuse checks, the website server sends a separate signed delivery to `POST /api/forms/{websiteId}/submissions`. **Agency Admin > Client onboarding > Configure website forms** registers the website and shows its organisation UUID, website UUID, and endpoint. **Send signed test** exercises the portal's signing, validation and intake path and records a receipt timestamp. It leaves the enquiries list and reporting unchanged. For external server verification, send a synthetic submission from the configured website server using the sender example below.

Provision signing credentials on the trusted portal host after building the backend:

```powershell
npm.cmd run build:server
npm.cmd run website:key -- ORGANISATION_UUID WEBSITE_UUID .env.website-CLIENT
```

Transfer the generated values via your approved secret store into the website server environment. The browser receives only identifiers and the test timestamp. The command requires a new ignored output filename. For a planned rotation, append `--rotate`, choose a new output filename, and deploy the replacement key to the website server immediately.

Use [the server-side sender example](examples/signed-enquiry.mjs) or the [Google Apps Script handoff](GOOGLE_APPS_SCRIPT_INTEGRATION.md). JSON requires `formId`, `submissionId`, `name`, `message`, and an email or phone. Optional fields include `company` (up to 150 characters), `service`, `subject`, `page`, `referrer`, `submittedAt` and `utm`. UTM accepts source, medium and campaign. The signed body limit is 20 KB. Accepted requests and identical retries share a per-website limit of 60 per minute. The timestamp is Unix seconds. The signature is a hex HMAC-SHA256 of the timestamp, a dot, the website UUID, a dot, and the literal JSON bytes. Decode the hex signing key into bytes before computing it.

Keep the same raw bytes and IDs for a retry and generate a fresh timestamp and signature. HTTP 201 accepts a first delivery, 200 accepts an identical retry, and 409 indicates conflicting reuse of a submission ID. Retry transport failures, 429s and 5xx with bounded exponential backoff and jitter. Treat other 4xx as configuration or input errors. Websites with forms submitted from a browser should submit to their own server or serverless endpoint first. Apply CAPTCHA or comparable abuse controls there according to the form’s needs.

If GA4 is installed, the website can emit `generate_lead` after successful form submission. Limit the event to approved non-identifying fields and respect consent. Send the customer’s details only to the authorised form delivery services.

## GA4 and Search Console

Create a Google Cloud project for agency OAuth. Enable the Analytics Data, Analytics Admin and Search Console APIs. Create a Web application OAuth client and register the portal origin plus `/api/google/callback` as the exact authorised redirect URI. Configure consent and add authorised test accounts while the app is in testing. Set `GOOGLE_AGENCY_CLIENT_ID`, `GOOGLE_AGENCY_CLIENT_SECRET` and `GOOGLE_TOKEN_KEY` on the backend.

For optional client self-service, configure a separate Google Cloud project and OAuth client with the same callback, and set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Both modes use server-side encrypted refresh tokens, one-use state and PKCE. The agency grant requests GA4 and Search Console read-only scopes together. The client flow requests each reporting scope separately. Google revocation can affect all consent for a user in a Cloud project, which is why agency and self-service use separate projects. [Google OAuth and revocation](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke)

Client owners and admins can use **Settings & Integrations** to connect their own account for an unlinked provider. The agency can unlink a managed property before a workspace moves to self-service. GA4 uses separate reports for totals, daily sessions, acquisition channels, top landing pages and devices. Active users and engagement come from exact whole-period aggregates. The portal uses its organisation time zone for enquiries. Combined conversion requires compatible GA4 and portal time zones. Search Console reports use Pacific time and final data and show clicks, impressions, CTR and average position independently from GA4.

Sync results are cached by provider and inclusive date window. A successful matching snapshot is reused for 30 minutes and Google quota errors trigger a 15-minute backoff. Previous snapshots remain available after provider errors. Unlinking an agency-managed property removes only that workspace/provider assignment and its cached reports. The shared grant stays active for other clients. Revoking the agency account asks Google to revoke consent and removes all agency-managed assignments and caches after success. Self-service disconnection continues to revoke the workspace grant. A failed remote revocation preserves the local connection so an administrator can retry. Quarantined assignments are hidden from tenant reporting and protected from sync, replacement and single-property unlink. Keep the shared grant active while preserved reports are under review.

Apply migration `006_agency_integrations.sql` before starting this release. An existing Google property linked to more than one workspace prevents the unique index from being added. Review and resolve duplicate assignments through the existing approved disconnection workflow before applying the migration. The migration performs no automatic reassignment.

## Optional Action Centre interpretation

Set `OPENAI_API_KEY` and an `OPENAI_MODEL` supporting strict Structured Outputs after the provider is approved. Leave both unset for deterministic rules only. The model can choose from approved recommendation IDs using the observation type and aggregate counts. The application renders predefined advice, so it does not display model-generated claims or take external actions. The API records the model, prompt version, status and token usage. It reuses matching results and caps paid attempts per organisation per UTC day using `AI_ORG_DAILY_LIMIT`. Provider failure or exhausted quota falls back to a rule-based suggestion. [OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)

## Future providers and sources of truth

Keep provider connection state separate from customer-authored records. Add a read-only adapter for each external source when authorised credentials and client requirements are available. Store external record IDs scoped to the organisation and provider, and retain provenance and source timestamps. CRM-owned entities remain authoritative in the CRM. Booking or commerce systems remain authoritative for their own events and payments. Confirmed manual sale amounts are portal-entered evidence and must stay distinct from verified payments. The service catalogue and upgrades create requests and manually managed entitlements. Billing and marketing sends are outside the current workflow.
