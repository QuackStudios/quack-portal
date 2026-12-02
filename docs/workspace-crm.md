# Workspace CRM and audit handoff

The CRM lives at **CRM** in the client workspace. **Settings & Integrations → CRM connection** reuses the previous GoHighLevel tile. Agency administrators configure access and the audited stage mapping for the selected workspace. Workspace owners, administrators and members can read CRM data once that access is enabled. Viewer accounts retain aggregate Portal access and cannot read CRM contacts or opportunities.

## Transfer the existing staging audit credentials

From the Portal repository in Windows PowerShell, run the copy command for the destination you have open. The helper reads the existing local staging secret and excludes the copy from Windows clipboard history and cloud sync. Use your password manager's restricted sharing if another operator needs to enter the key.

```powershell
.\scripts\copy-staging-audit-secret.ps1 -Key AUDIT_REQUEST_KEY
.\scripts\copy-staging-audit-secret.ps1 -Key AUDIT_MAKE_KEY
.\scripts\copy-staging-audit-secret.ps1 -Key Clear
```

Run the commands one at a time. Paste the first into `AUDIT_REQUEST_KEY` in the landing page's staging server secret store. The form server adds the bearer prefix when forwarding intake. Paste the second into the **Key** field of an HTTP v4 API key keychain in Make. The helper includes the `Bearer ` prefix for Make. Set placement to **In the header**, parameter name to `Authorization` and allowed service origin to `https://quack-portal-staging.andrew-94e.workers.dev`. Select that keychain on the claim module. Keep the existing `AUDIT_INGEST_KEY` keychain for the result callback. Clear the clipboard after each paste. [Make API key setup](https://apps.make.com/api-key-authentication-type)

## Connect Quack Studios

1. Apply migrations 017–019 to the isolated Portal database using the existing migration runner. Publish the corresponding Portal build from the Portal repository. The landing page project only deploys its own website and server-side form adapter.
2. In the **Quack Studios** HighLevel sub-account, create a sub-account Private Integration and grant `locations.readonly`, `contacts.readonly` and `opportunities.readonly`. Copy the location ID. Keep its token in the server secret store. An agency-wide token would grant broader access than this implementation requires. [HighLevel Private Integrations](https://marketplace.gohighlevel.com/docs/Authorization/PrivateIntegrationsToken/index.html) · [HighLevel scopes](https://marketplace.gohighlevel.com/docs/Authorization/Scopes/)
3. Configure an independent 32-byte hex `CRM_TOKEN_KEY` and `CRM_HIGHLEVEL_CREDENTIALS` on the intended host. The latter is a JSON object keyed by location ID. Use a protected Worker secret or ignored local environment file and enter the real values privately. Keep the encryption key consistent across deployments of the same database.

   ```json
   {"highlevel-location-id":"private-integration-token"}
   ```

4. Sign in as an agency administrator, select **Quack Studios**, open **Settings & Integrations → Manage CRM connection**, and use **Test and connect** for that location. The Portal verifies the location and discovers pipelines. Confirm the displayed account name before enabling access, and run **Sync CRM**.
5. Check a known contact, opportunity and amount in the source CRM. Opportunity values are rendered in workspace currency. Confirm the workspace currency matches the location's deal currency before showing the amounts to clients. Enable the client access checkbox when satisfied. Map the dedicated audit pipeline and its **requested** and **sent** stages if this is the workspace that owns audit leads.

**Test and reconnect** rereads the provisioned token for the selected location. Disconnecting removes the Portal connection and its snapshot. Revoke or remove that location's token in the corresponding secret store when retiring the integration.

## Provider architecture and boundaries

`server/crm-provider.ts` defines normalised contact, company, opportunity, pipeline, stage, task, activity and capability types. The HighLevel adapter reads v3 location metadata, pipelines, contacts and opportunities. `server/crm.ts` owns agency permissions, encryption, snapshots, CRM reports and filters. A future provider can implement the adapter contract and supply its credential loader and capabilities.

A provider location can belong to one Portal organisation. The service stores the token encrypted with AES-256-GCM and authenticates its organisation, provider and location binding. Browser connection endpoints expose a selectable location ID and connection health to agency administrators. Records and connection metadata are scoped again by PostgreSQL RLS. The client endpoint never receives the token, capability secret, connection settings or another workspace's records.

Sync is agency-initiated. The adapter reads at most 40 pages of 100 contacts and 40 pages of 100 opportunities. Overlapping record IDs are deduplicated, incomplete data fails the refresh, and the last complete snapshot remains available with its timestamp and a sanitised error. Rate-limited sync attempts expose a retry time. Metrics count contacts and opportunities created in the selected period. Win rate uses the won and lost subset of those opportunities. Won value is the recorded opportunity amount. Actual receipts, standalone company records, tasks, user-name lookup, and client-side edits are currently unavailable. Contact details include company names, sources and scalar custom fields by provider ID.

## Website and Make contracts

Every path below starts at the Portal origin. For HTTPS use the Portal host itself. Keep the three machine credentials distinct. The browser sends the public form to its own trusted server, which validates it and calls the Portal. Treat the hostname as untrusted at every fetch. The audit runner must reject non-public addresses, including after DNS resolution and redirects, and must respect the crawl service's safety controls.

| Caller | Method and path | Auth and body | Result |
| --- | --- | --- | --- |
| Quack Studios form server | `POST /api/audit-workflow/requests` | Bearer `AUDIT_REQUEST_KEY`. JSON `{id,firstName,lastName,businessName,email,phone,websiteUrl,message?,consent,honeypot?}`. See the [landing-page contract](audit-landing-page-handoff.md). | 201 or 200 with `{auditId,status:"queued"}`; 409 for a conflict or recent duplicate. |
| Authorised Make wrapper | `POST /api/audit-workflow/claim` | Bearer `AUDIT_MAKE_KEY`. Pass optional `{auditId}` for a webhook event or omit the body for recovery. | `{request:null}` or `{request:{auditId,clientName,businessName,primaryGoal,websiteUrl,attempt,resultPath}}`. A claim moves the row to **Generating**. A claim expires after 30 minutes while a completed draft is missing. Five attempts are allowed before an agency retry. |
| Make result step | `POST <resultPath>` | Bearer `AUDIT_INGEST_KEY`. Send the existing draft or failure payload with the same `auditId` and hostname. | Uses the original audit ingestion contract. An identical delivery is replay-safe. The request and draft appear as one entry in the agency inbox. |
| Acknowledgement recovery | `POST /api/audit-workflow/acknowledge` | Bearer `AUDIT_MAKE_KEY`. JSON `{auditId}`. | Returns its current mail state. Existing accepted or simulated acknowledgements are reused. |
| Delivery receipt check | `POST /api/audit-workflow/delivered` | Bearer `AUDIT_MAKE_KEY`. JSON `{auditId,revision,deliveryId}`. | Returns `{status:"recorded"}` only if the Portal already recorded that provider-accepted delivery. Returns 409 otherwise. |
| Audit CRM recovery | `POST /api/audit-workflow/crm` | Bearer `AUDIT_MAKE_KEY`. Omit body. The Portal Worker schedule normally drives this queue. | Processes one eligible job and returns `disabled`, `idle`, `busy`, `linked`, `updated` or `error`. A linked request stores provider contact and opportunity identifiers. |

Set `AUDIT_CRM_ORG_ID` to the intended CRM-owning workspace UUID before accepting requests. The dedicated agency audit intake organisation remains the owner of the request and its report. Prospects can receive a private share link without a Portal account. Approval and annotation review continue in the Agency Audit Desk. The delivery receipt is separate from report approval and private link creation.

The connected [Digital Experience Audit V3 internal Make scenario](https://eu2.make.com/2326225/scenarios/10217665) is on demand. Map `request.auditId` to `audit_id`, `request.websiteUrl` to `website_url`, `request.clientName` to `client_name`, `request.businessName` to `business_name` and `request.primaryGoal` to `primary_goal`. Leave optional `client_email` unused in the analysis workflow. It returns status, PDF metadata, `analysis_json` and an error reason. In a dedicated wrapper, validate that result and adapt it to the [Portal result and screenshot contract](website-audits.md) before posting to `resultPath`. Post canonical `status:"failed"` and the appropriate `failure_stage` on a failed generation. Use the exact stable ID for retries and avoid invoking the core concurrently for the same request. An external PDF URL alone cannot substitute for the required Portal report and original review captures.

### Event-driven Make setup and recovery

Create a protected Make Custom Webhook in the wrapper, with API-key authentication. Store its URL as `AUDIT_MAKE_WAKE_URL` and protected key as `AUDIT_MAKE_WAKE_KEY` on the Portal host. Only the Portal sends `x-make-apikey` and `{"version":1,"event":"audit.requested","auditId":"<uuid>"}`. The wrapper must claim the event UUID before running analysis and stop on `request:null`. Webhook failures leave the request queued. Use a low-frequency recovery run or an agency-initiated retry to claim queued work without an ID. Keep the existing review and email Make scenarios independent of the generation wrapper.

**Current handoff for the existing scenario**

| Step | Exact contract |
| --- | --- |
| Wake | Portal sends `POST` to the configured webhook with `Content-Type: application/json`, `x-make-apikey: <AUDIT_MAKE_WAKE_KEY>` and exactly `{"version":1,"event":"audit.requested","auditId":"<uuid>"}`. There are no contact details in the event. A `2xx` records webhook acceptance. It does not claim or complete the job. Failed wake attempts stay visible on the request and remain recoverable. |
| Claim | Make sends `POST {PORTAL_ORIGIN}/api/audit-workflow/claim` with Bearer `AUDIT_MAKE_KEY` and `{"auditId":"<event uuid>"}`. Continue only if `request` is present. Fields are `auditId`, `clientName`, `businessName`, `primaryGoal`, `websiteUrl`, `attempt`, and `resultPath`. Do not reconstruct a different origin or UUID from a crawler redirect. |
| Draft callback | `POST {PORTAL_ORIGIN}{resultPath}` with Bearer `AUDIT_INGEST_KEY` and `{"status":"draft","report":{...},"image_bytes":{...}}`. See the [canonical report and screenshot contract](website-audits.md). The route UUID must match the report, the hostname must match the stored website, and the report must contain no pre-approved annotations. Production prospect callbacks require a previously claimed request. |
| Failure callback | Use the same origin, path and bearer key. Send `{"status":"failed","failure_stage":"validation"}`. Valid stages are `Firecrawl`, `PageSpeed`, `Crawly`, `Gemini`, `validation`, and `delivery`. Keep raw exception text and credentials in Make's restricted run record. |
| Retry and recovery | An identical callback receives HTTP 200. New accepted delivery receives HTTP 201. A changed callback cannot replace a saved draft or approved report. A successful retry may replace a failed draft. To recover unattended work, periodically claim with `{}` on the same origin. The Portal serializes claims and allows replay after a 30-minute lease, up to five claims. Make must deduplicate by audit UUID and prevent concurrent analysis past the lease. Agency review can re-wake an unclaimed request or explicitly retry a failed or expired one. |

Pin `PORTAL_ORIGIN` to `https://quack-portal-staging.andrew-94e.workers.dev` in the staging scenario. Use `https://portal.quackstudios.com.au` in production, with its own webhook endpoint and production-only claim and ingestion keys. Consume only the relative path returned by the same environment's claim response. Do not send audit emails from Make. Keep the existing stage wiring and credentials while the scenario is completed separately.

**Crawler release gate.** The Portal validates HTTPS homepage syntax and report-to-request hostname binding. Make's crawling boundary must independently resolve all A and AAAA addresses, allow only globally routable destinations, connect only to an address that was validated, and repeat that check for redirects and additional URLs before fetching. Block loopback, private, link-local, metadata and other non-public ranges. Use the provider's documented DNS and redirect protection or enforce these controls in the crawling service. Checking the hostname or resolving it once in the Portal does not cover DNS changes between checks and fetches. Verify this against the chosen provider before opening production intake.

### Acknowledgement and approved delivery

Intake atomically creates a single acknowledgement job in the configured mail mode. The Portal tries it immediately and its Worker schedule recovers interrupted acknowledgements. The authorised recovery endpoint can also retry a known UUID. The branded HTML has a plain-text alternative. Optional marketing consent is recorded without enrolling the prospect in a campaign.

**Verify & send** is available for an approved prospect revision. The agency user previews the recipient and branded email, confirms the review, and submits that revision. Real delivery creates a private seven-day share and records provider acceptance and the Resend ID in delivery history. The Worker resumes quota-deferred reports under the saved agency approval. Other report retries require agency confirmation. To retry a potentially accepted send, keep the template, sender and reply-to stable. The guard stops after five attempts or 23 hours in the provider idempotency window. A simulation records its own history row and leaves the audit **Approved · awaiting send**. Only a provider-accepted report can reach **Sent** or qualify for a configured CRM move. Confirm inbox delivery separately. [Resend idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys)

#### Restricted staging email test

1. In Resend **Domains**, verify `quackstudios.com.au` for sending using the DNS records Resend lists. Create a dedicated key with **Sending access** scoped to that domain. Keep click tracking off for the audit sender domain so the private report URL opens directly on the Portal. [Resend domain verification](https://resend.com/docs/dashboard/domains/introduction) · [Resend API keys](https://resend.com/docs/dashboard/api-keys/introduction) · [Tracking configuration](https://resend.com/blog/open-and-click-tracking)
2. In Cloudflare **Workers & Pages → quack-portal-staging → Settings → Variables and Secrets**, confirm `AUDIT_EMAIL_FROM` is `audits@quackstudios.com.au`. The Portal supplies the Quack Studios display name. Add the dedicated key as the `AUDIT_RESEND_API_KEY` Secret. The existing `RESEND_API_KEY` is used for invitation email. Optionally set `AUDIT_EMAIL_REPLY_TO` to a single monitored inbox address. With that setting omitted, replies go to the sender address. Keep `AUDIT_PUBLIC_ORIGIN` unset or equal to `PORTAL_ORIGIN` and leave live CRM writes disabled. [Cloudflare Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
3. Add `AUDIT_EMAIL_TEST_ALLOWLIST` as a Secret with the exact addresses you own, separated by commas. Plus aliases must be listed individually. Use plain email addresses. Once the sender, dedicated key and allowlist are deployed, change the existing `AUDIT_EMAIL_MODE` Secret from `simulate` to `staging-test`. This mode is accepted only on the Portal staging origin. Requests outside the allowlist are simulated.
4. Submit a fresh request from the [staging landing page](https://quack-audit-landing-staging.andrew-94e.workers.dev/) using one allowlisted inbox. Use a website you control and a new email-and-website combination if the same pair was submitted in the past day. The Portal sends **We received your website audit request** automatically. Previous simulated acknowledgements stay in history without being sent when you enable the test.
5. In the Agency Audit Desk, open the new request once its draft is ready and approve the saved revision. Under **Verify & send**, preview the message, check the confirmation, and select **Send test email**. Look for **Your Quack Studios website audit is ready** in the inbox. Open the private link in a signed-out browser to verify the interactive report. Check delivery history for two `accepted · staging-test` entries and compare their Resend IDs with the sending logs. An accepted entry confirms Resend accepted the request. The inbox and Resend delivery status confirm delivery. [Resend sent email status](https://resend.com/docs/api-reference/emails/retrieve-email)
6. To test the simulated path, submit with an address you control that is outside the allowlist. Both acknowledgement and report record `simulated` without a Resend ID. After testing, return `AUDIT_EMAIL_MODE` to `simulate`.

`AUDIT_EMAIL_MODE=live` is reserved for a separately authorised production rollout. `AUDIT_PUBLIC_ORIGIN` must serve the report viewer over HTTPS and defaults to `PORTAL_ORIGIN`.

### Audit CRM pipeline and isolated write test

1. In a separate HighLevel test sub-account with customer automations disabled, create a **Website Audits** pipeline with **Audit requested** and **Audit sent** stages. Confirm duplicate contacts and duplicate opportunities are disabled in that location. The Portal checks both settings before it creates or matches audit records.
2. Give the test sub-account token `locations.readonly`, `contacts.readonly`, `opportunities.readonly`, `contacts.write`, and `opportunities.write`. Connect it through **Settings & Integrations → Manage CRM connection** in a dedicated Portal test workspace and database. Configure `AUDIT_CRM_ORG_ID` and `CRM_TEST_WRITE_ORG` to that workspace UUID and `CRM_TEST_WRITE_LOCATION` to the test location. Keep live mode disabled. Select the audit pipeline and its two stages, then **Save CRM settings**.
3. Submit a synthetic request and invoke the authorised CRM recovery endpoint on the isolated Node host. Check for exactly one contact and opportunity in **Audit requested**. Retry with the same request and a second audit for that same contact. Both should reuse the same records. Run the provider-mock regression to exercise accepted report delivery, simulated delivery, provider failures and stage movement without sending any customer email.
4. Prepare the corresponding pipeline and stage mapping in Quack Studios. Run **Sync CRM** to discover the pipeline before mapping it. Review existing HighLevel workflows and verify approval using the [production release checklist](../PRODUCTION_READINESS.md). Live mode requires the dedicated `CRM_AUDIT_HIGHLEVEL_TOKEN`, the pinned `CRM_AUDIT_WRITE_LOCATION` and `CRM_AUDIT_WRITE_PIPELINE` and the connected production workspace. The dashboard credential in `CRM_HIGHLEVEL_CREDENTIALS` remains read-only.

CRM matches exact email and one opportunity per contact in the configured pipeline. It refuses ambiguous matches. New contacts receive the submitted name, business name, phone and website. A match preserves the existing HighLevel contact's fields. The linked Portal request retains the submitted details and enquiry message for each audit. After provider acceptance the Portal marks the audit **Sent** and independently retries the CRM move. It can advance an open opportunity in the original requested stage or recognise an already-completed move. A stage changed by staff is left alone and shown as a CRM error. [HighLevel contact creation](https://marketplace.gohighlevel.com/docs/ghl/contacts/create-contact/) · [HighLevel duplicate settings](https://help.gohighlevel.com/support/solutions/articles/155000006221-business-profile-settings-general)

### Restricted HighLevel test in Quack Studios

1. Keep `CRM_AUDIT_WRITE_MODE` unset or `disabled` during setup. In the Quack Studios HighLevel sub-account, create a separate Private Integration with `locations.readonly`, `contacts.readonly`, `contacts.write`, `opportunities.readonly`, and `opportunities.write`. In **Cloudflare → Workers & Pages → quack-portal-staging → Settings → Variables and Secrets**, save the token as the `CRM_AUDIT_HIGHLEVEL_TOKEN` Secret. The dashboard uses the separate read-only connection. [HighLevel Private Integrations](https://marketplace.gohighlevel.com/docs/Authorization/PrivateIntegrationsToken/) · [Cloudflare Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
2. In the Portal's Quack Studios CRM connection settings, add **Audit in preparation** as the optional preparation stage if the test will verify that transition. Keep the existing pipeline and other stage selections. Add `CRM_AUDIT_TEST_TARGET` as a Cloudflare Secret. Use the audit request UUID and the same email and phone submitted on that request. The phone must match the saved submission exactly. Use your international-format number on a fresh submission if HighLevel stores your number in that form. The optional `preparationStageId` must match the Portal mapping or be omitted from both.

   ```json
   {
     "auditRequestId": "<approved-test-request-uuid>",
     "email": "<your-test-email>",
     "phone": "<exact-submitted-phone>",
     "locationId": "tZqhmNcSa2i0bB2xhIpw",
     "pipelineId": "PuAFZJ4FJaJGnIWQMWnK",
     "requestedStageId": "4968b097-eee8-4705-9288-998fe73c3d45",
     "preparationStageId": "870b00be-0d9c-4fc6-8207-60dc4da41c06",
     "sentStageId": "9f75fade-252d-4bb5-83ff-f132f898b36e"
   }
   ```

3. Review **Automation → Workflows** in the Quack Studios location. Inspect published contact-created or contact-changed triggers and opportunity-created, opportunity-changed and pipeline-stage-changed triggers. Confirm the test contact and test pipeline or stages are excluded where relevant. For broad triggers, check the first branch exits for the test before any email, SMS, webhook, assignment, task, or chained workflow. Review any enabled Managed Agents that listen to those events, and confirm a matching contact is free of active customer sequences. Do not start the CRM test while a relevant automation can act on it. [Contact Created trigger](https://help.gohighlevel.com/support/solutions/articles/155000002486-workflow-trigger-contact-created) · [Opportunity workflow triggers](https://help.gohighlevel.com/support/solutions/articles/155000002048-automating-opportunities) · [Managed Agent triggers](https://help.gohighlevel.com/support/solutions/articles/155000009265-how-to-set-up-contact-and-opportunity-triggers-for-managed-agents-in-highlevel)
4. Run the protected `POST /api/audit-workflow/crm-preflight` with the existing `AUDIT_MAKE_KEY` in the server-side Authorization header. Expect `status: ready`, `writeEnabled: false` and `reportRecipientAllowed: true`. Preflight reads the saved request, mapped stages and HighLevel location settings and confirms the staging mail allowlist. Verify workflow exclusions in HighLevel separately. Once the operator has explicitly approved the test, activate `CRM_AUDIT_WRITE_MODE=staging-test`. The scheduled Worker then acts only on the configured request. An approved report must have a matching Resend-accepted `staging-test` delivery record before the linked opportunity can move. Both the initial and later opportunity stages are checked against HighLevel. Return `CRM_AUDIT_WRITE_MODE` to `disabled` after the test.
