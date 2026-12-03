# Website experience audits

The website experience audit is a standalone Quack Studios product. Prospects receive private links to the interactive report and never need a Portal account. The share page loads only the report viewer. Staff use **Agency audit desk** at `/agency/audits` to manage prospect and workspace audits in a single queue, with status filters and pagination. Staff sign in through the existing Portal.

## Review

1. Open the draft in **Agency Audit Desk** and use its chapter navigation. In **Scoring evidence**, choose an assessment category, select N/A or 0–4 directly beside the criterion, and edit its justification. Coverage and the weighted score update as you work. Field feedback identifies missing evidence, invalid quotations or a missing justification.
2. Open **Evidence and quotations** below a criterion to check existing sources, select exact wording, or add and link a manual observation in place. In **Introduction**, the evidence library also offers collected sources and manual evidence management. Attach an optional PNG up to 500 KB for agency review. The server stamps reviewer identity and time. The Make intake retains its original evidence rules.
3. In **Visual experience**, select a capture and choose a numbered finding. Edit its title, observation, recommendation and significance in the workspace. Finding details include rationale, priority, effort, validation, limitations and supporting evidence. Use **Add finding** independently of drawing. Select a rectangle to load its finding, and use **Draw rectangle**, **Select / move** or **Pan** to change canvas modes. Fit, zoom, actual size, arrow-key movement, precise coordinates, reassignment, undo and redo remain available. Confirming a finding deletion removes its linked rectangles from the draft. Deleting a rectangle leaves its written finding intact.
4. **Brand & messaging**, **Technical health** and **Your next steps** hold consultant recommendations, the customer journey, rewritten copy, technical commentary, roadmap actions and limitations. Use **Correct measured data** for reviewed provider corrections. Enter a source URL and reason for each changed measurement section. Lighthouse category scores are fractions, timing inputs use milliseconds and CLS is unitless. The published view carries correction provenance. Revision History retains the provider baseline and revisions available since editorial tracking began.
5. Save the draft and open **Open saved preview**. Use **Publication checks** to reach the approval checklist. **Start a new revision** reopens an approved audit while retaining earlier snapshots and links. New direct views and shares use the latest approval. **Verify & send** explicitly sends the approved revision.
6. Print or save a PDF from the final chapter. The report and PDF use the same finding number on each associated rectangle.

Each annotation carries an independent ID, a capture key, a finding ID, the original image SHA-256, an optional label and its four edges. Each edge is an integer in 0–1000, relative to the source image. Original image bytes are stored separately. The server verifies capture hash and finding association before saving. Legacy boxes without IDs remain readable. A report can carry up to 240 annotations, including multiple rectangles for the same finding. Whole-viewport findings are written observations.

The portal keeps draft evidence private to the agency. A newly approved prospect audit stays outside client workspaces. An agency admin can optionally choose **Client workspace association** in the approved review. This grants members of one selected workspace access to the same approved revision under **Approved reports**. Removing the association blocks subsequent report and screenshot requests from that workspace. Private share links retain their independent expiry and revocation settings. Existing workspace audits retain their original access. Agency reviewers can also create a link under **Prospective client access** after approval. Links expire after 1, 7 or 30 days and can be revoked individually. Copy the address when it is created. Anyone with it can read that exact approved revision until expiry or revocation. Share it through your normal client process. Approval and link creation send no messages.

Public links exchange the fragment secret for a secure, HTTP-only, share-scoped cookie. PostgreSQL stores a digest. Report and screenshot requests check the exact approved revision, expiry and revocation independently. The share routes use private, no-store and noindex headers and exclude raw evidence, drafts, agency tools and workspace metadata. Revocation blocks later requests. Copies already saved by a recipient remain in their possession.

## Make handoff

For prospect requests that originate on the Quack Studios website, use the [workspace CRM and audit handoff contracts](workspace-crm.md). The agency desk retains report approval, annotation editing and private share link management.

Keep the existing Firecrawl, PageSpeed, Crawly and Gemini stages. Build the delivery mapping in Make after those stages. The endpoint remains disabled until the host has an `AUDIT_INGEST_KEY` secret containing 32 random bytes encoded as 64 hexadecimal characters. Keep the same key in a server-side Make credential or protected variable. Rotate it if exposed. It can deliver drafts to registered websites within active Portal workspaces, so restrict access to the Make connection. Do not place it in browser code or payload fields.

Send JSON over HTTPS to `POST /api/orgs/{orgId}/audit-ingest/{websiteId}/{auditId}` with `Authorization: Bearer <key>` and `Content-Type: application/json`. For a workspace audit, use the existing organisation and registered website UUIDs. The report homepage hostname must match the enabled website. That includes the original staging integration endpoint in the Make handoff.

For central prospect intake, use the same route with the reserved intake identifiers below. They are seeded by migration 016. All prospect deliveries use these same identifiers, with the prospect's actual website in `report.website_url`. The internal intake record is hidden from workspace lists, membership and signed enquiry delivery. Generate a stable audit UUID once per run for either route.

```text
POST /api/orgs/ea150000-4ad1-4ea0-8902-c4952e8d1001/audit-ingest/ea150000-4ad1-4ea0-8902-c4952e8d1002/{auditId}
```

The authentication header, request contract, asset limits, idempotency and response format are identical on both intake paths.

| Delivery | JSON body |
| --- | --- |
| Successful analysis | `{"status":"draft","report":{...},"image_bytes":{"desktop":"<base64 PNG>"}}` |
| Failed stage | `{"status":"failed","failure_stage":"Gemini"}` |

The canonical input schema and validation are in [server/audit-contract.ts](../server/audit-contract.ts). Map the existing Make output to these fields.

| Field | Mapping |
| --- | --- |
| `report_version`, `methodology`, `audit_id`, `audit_date` | Use `quack-audit-v1`, `V4`, the route UUID and an ISO date. Include the client name and website URL. |
| `scope` | Include the business, offer, audience, stage, goal, positioning and context source. Mark whether service and contact are distinct from homepage or other captured pages. |
| `strategy.rubric` | Exact 20 V4 keys, each with a score of 0–4 or null, a concrete evidence line and evidence IDs. Exact quotes can be carried as `{"evidence_id":"…","text":"…"}`. The renderer calculates all category and overall scores. |
| `images`, `image_bytes` | Matching keys from `desktop/mobile/service/contact`. Preserve the PNG and include width, height, SHA-256, requested and final URLs, HTTP status, capture timestamp, viewport dimensions and DPR. Each file is limited to 2.2 MB and 32 megapixels. Omit unavailable views and describe them in the scope. |
| `evidence` | Stable IDs and labels. V references a capture and its visible text, T references a URL and extracted text, and M references an available PageSpeed or Crawly diagnostic and measurement time. Avoid unrelated or private site content. The checker resolves citations and matches quotes to the supplied source text. |
| `strategy.screenshot_reviews` | A written review for every included view. Include observation, significance, action and evidence IDs. Include structured findings when supported. Element and region findings can be annotated after delivery. Send `strategy.reviewed_annotations` as an empty array. |
| `strategy.roadmap`, `consultant_insights`, `marketing` | Use specific, source-linked actions and validation methods. Record limitations and trade-offs. Leave unsupported insight or rewrite arrays empty. A rewrite’s original wording must match its evidence. The mobile LCP investigation is added deterministically when lab LCP exceeds 4 seconds. |
| `measured_evidence` | Supply separate mobile and desktop PageSpeed records and a Crawly off-page result. Use provider status, URL and timestamp. Failed or unavailable metrics must be null. A zero-link lookup retains its coverage caveat. |

A new successful or failed delivery returns 201. An identical delivery returns 200, including after reviewer edits or approval. Retry transient failure with the same ID and unchanged body, using bounded backoff. A failed record can be replaced by a successful retry under the same ID. A different delivery to an existing draft or approved report returns 409. Invalid schema or evidence cannot replace a saved record. Publish manual updates from a new editorial revision in the Agency Audit Desk. Set up Make’s own failed-stage handling and retain compact evidence for retries. The implementation introduces no provider or billing changes.

## Verification and rollout

Local verification uses the Portal tests with isolated PostgreSQL and identity fixtures. Apply migrations through 024 through the existing migration workflow before deploying the updated assets and server. Configure the ingest secret only when connecting an authorised Make scenario. Check one authorised workspace end to end before delivering live reports. Existing provider quotas, capture availability and live scenario behaviour are outside the local test environment.

## Dedicated audit hostname

The current origin can serve both the Portal and share links. To add a dedicated audit subdomain later, route the hostname to the same Cloudflare Worker with TLS and set the public `AUDIT_PUBLIC_ORIGIN` Worker variable to its bare HTTPS origin. New links use that origin. Existing share URLs on the Portal origin continue to work. The Worker allows only share pages, the share session, screenshot and Pro enquiry APIs, and viewer assets on the dedicated origin. Portal authentication, workspace pages, agency review and Make intake stay on the existing origin. The share cookie is host-only, so opening a link on the dedicated origin establishes its own session.

The frontend uses self-hosted Instrument Serif under the SIL Open Font License. See [font licence](instrument-serif-OFL.txt).

## Metric interpretation

- V4 category scores are out of 100. An editorial category needs at least two assessed criteria. Its score is the mean grade multiplied by 25. Mobile Lighthouse contributes 10% and the overall score is weighted across available categories. V4 report bands are strong from 85, good from 70, opportunity from 50 and priority review below 50. Grades 3–4 are green, grade 2 amber, grades 0–1 red and N/A neutral. Coverage reports the count out of 20 and the sum of included category weights.
- Lighthouse categories use 90–100 green, 50–89 amber and 0–49 red. Provider fractions are converted once for display. Lighthouse measurements here describe a controlled lab run. [Lighthouse scoring](https://developer.chrome.com/docs/lighthouse/performance/performance-scoring)
- General experience benchmarks mark LCP up to 2.5 s good and above 4 s poor, FCP up to 1.8 s good and above 3 s poor, and CLS up to 0.10 good and above 0.25 poor. In-between values are amber. [Web Vitals](https://web.dev/articles/vitals) · [FCP](https://web.dev/articles/fcp)
- Lab TBT uses good/poor cut-offs of 200/600 ms on mobile and 150/350 ms on desktop. Speed Index uses 3.4/5.8 s on mobile and 1.3/2.3 s on desktop. The poor result starts above the second threshold. Historical TTI retains its duration with a neutral label. [TBT](https://developer.chrome.com/docs/lighthouse/performance/lighthouse-total-blocking-time) · [Speed Index](https://developer.chrome.com/docs/lighthouse/performance/speed-index)
- Crawly authority and spam scores use 0–100. Authority uses Crawly's five published bands starting at 0, 10, 30, 50 and 70. Spam uses the provider's risk label when supplied, with green for low, amber for medium and red for high. Historical scores without a risk label are shown neutrally. PageRank and harmonic ranks are ordinal signals. [Authority bands](https://www.getcrawly.com/tools/domain-authority-checker) · [Crawly API](https://www.getcrawly.com/api)

## Make handoff for referring domains

Keep production wrapper **10262767**, generator **10266476**, the current claims, callback, report version and delivery validation. Use the existing outputs from Crawly modules **10** (backlinks) and **9** (spam). The most recent retained successful execution inspected on 3 December 2026 returned 11 links from 11 domains, authority 18, and spam 4 with risk “Very Low”. The rows contained source-domain names, counts, harmonic rank, categorical domain rating and suspicious/toxic flags. They lacked source-page URLs and PageRank rank. The provider's public API examples show a different response structure. Confirm the response variant before switching endpoints.

In the report assembly step, map these captured provider outputs directly to `report.measured_evidence.offpage`. Apply it after Gemini and before module 25 serializes the final JSON for the module 22 delivery callback. Keep the structured records out of the Gemini prompt and response.

| Portal field | Actual Make module output | Type and mapping |
| --- | --- | --- |
| `total_links`, `referring_domains` | `10.data.total_links`, `10.data.referring_domains` | Non-negative safe integers or null. Preserve zero. |
| `authority_score` | `10.data.authority_score` | Number 0–100 or null. Reuse module 10 without calling the separate authority endpoint. |
| `spam_score`, `spam_risk` | `9.data.spam_score`, `9.data.risk` | Number 0–100 or null. Risk is an optional string of up to 80 characters. |
| `http_status` | `10.statusCode` | HTTP status integer or null. An available off-page packet requires a 2xx result. |
| `backlink_records` | `10.data.backlinks.rows` | Optional array of up to 100 distinct records. Keep `domains` as an empty array for the existing legacy field when using structured records. |
| `source_domain` | Row `source_domain` | Required lowercased DNS hostname, up to 253 characters. |
| `link_count`, `harmonic_rank` | Row `link_count`, `harmonic_rank` | Optional non-negative safe integers or null. |
| `quality_rating` | Row `domain_rating` | Optional string of up to 80 characters. The observed response supplies categorical labels such as “High” and “Low”. |
| `is_suspicious`, `is_toxic` | Row fields of the same name | Optional booleans. |
| `pagerank_rank`, `domain_rating`, `source_url` | Supply only when actually present in a provider response | Optional ordinal integer, numeric 0–100 rating, and absolute HTTP(S) source-page URL respectively. The URL must match the reported source hostname, ignoring a leading `www.`, with no URL credentials or fragment. Omit unknown properties. |

**Check the projection before enabling the callback.** The isolated 3 December 2026 execution of generator `10266476` reached module `25` without invoking callback module `22`. In the retained module `35` output, 11 real referring domains were followed by null placeholders. Module `34` should project one typed object per actual item in `10.data.backlinks.rows`. Filter out objects with missing, null or blank `source_domain` before passing the array to module `25`. Trim and lowercase hostnames, deduplicate, cap the filtered array at 100 and preserve an empty array when the index supplies no rows. Omit absent `quality_rating`, `is_suspicious` and `is_toxic`. Send those properties as a non-empty string and booleans respectively whenever Crawly supplies them. Omit an unavailable source-page URL. Nullable numeric fields may retain null when Crawly supplies no value. Module `25` must serialize the result as a JSON array. The production contract rejects placeholder rows.

Existing draft reports can supplement their referring records through **Technical health → Correct measured data → Backlink index → Import historical referring domains**. Upload the verified Crawly export or a report JSON with records, review the count and top sources, and apply the import. Record the correction reason and source before saving. This replaces the draft's detailed records while retaining its aggregates, and revision history preserves the previous values.

Keep the measured website URL, ISO timestamp, availability and coverage note. If module 10 fails, preserve the existing unavailable handling with null measurements and empty domain data. If only module 9 fails, preserve the available backlink packet and send null for spam score. Deduplicate by source URL or by domain for domain-level rows. The Portal ranks by provider quality, numeric authority when available, ascending PageRank and harmonic rank, descending link count, then alphabetically. Keep legitimate rows for the extended research. Production reports assembled before this mapping may have aggregate scores and no domain detail.

Valid example of the off-page object with illustrative domains and measurements:

```json
{
  "url": "https://example.com/",
  "measured_at": "2026-12-03T08:20:44Z",
  "status": "available",
  "coverage": "Crawly independent index, current sample of referring domains.",
  "http_status": 200,
  "total_links": 21,
  "referring_domains": 4,
  "authority_score": 18,
  "spam_score": 4,
  "spam_risk": "Very Low",
  "domains": [],
  "backlink_records": [
    {"source_domain":"first.example","link_count":9,"quality_rating":"High","harmonic_rank":15},
    {"source_domain":"second.example","link_count":5,"quality_rating":"Medium","harmonic_rank":120},
    {"source_domain":"third.example","link_count":4,"quality_rating":"Low","harmonic_rank":510},
    {"source_domain":"fourth.example","link_count":3,"quality_rating":"Low","harmonic_rank":620}
  ]
}
```

Full records stay with the authorised draft, revision history and published snapshot. Free reports receive up to three real rows plus a locked preview count capped at five. The preview uses placeholders. Agency reviewers can access the complete data in **Correct measured data**. Additional paid research is commissioned through the enquiry process.

## Pro audit enquiries

**Request a Pro Audit** in Backlinks and Your Next Steps opens the same form. The report supplies the business and website. The viewer supplies contact details, objectives, optional focus and message, and consent. Signed-out viewers can submit with a valid private report session. Workspace viewers use their existing report access. Submissions are linked to the exact published revision, use route and per-audit rate limits, and deduplicate by audit and normalized email. The report never supplies the original requester's personal details to the share viewer.

**Agency Audit Desk → Pro audit enquiries** lists received submissions and links to the associated published revision. Agency staff can edit private notes and manage New, Contacted, In discussion, Accepted, Completed and Closed stages. The queue and original audit review show the enquiry count. This workflow stores enquiries in the Portal and uses the existing agency access model.

A future payment workflow can attach a server-created Stripe Checkout session to an accepted enquiry ID. A verified, idempotent webhook should record payment and control fulfilment separately from the enquiry lifecycle. The current workflow has no payment, automatic entitlement, CRM outreach or automatic notification.
