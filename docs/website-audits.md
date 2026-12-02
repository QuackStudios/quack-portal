# Website experience audits

The website experience audit is a standalone Quack Studios product. Prospects receive private links to the interactive report and never need a Portal account. The share page loads only the report viewer. Staff use **Agency audit desk** at `/agency/audits` to manage prospect and workspace audits in a single queue, with status filters and pagination. Staff sign in through the existing Portal.

## Review

1. Match the 20 scores and recommendations to the supplied evidence. The review workspace includes the source packet, report scope and measured priorities. For issues that require corrected source data or a fresh analysis, send a new delivery with a new audit ID.
2. In **Screenshot annotations**, select a capture and finding. Drag to draw or move a rectangle. Drag any corner to resize. **Fit**, **Zoom in**, **Zoom out**, **Actual size** and **Pan screenshot** help position it. Pixel fields edit edges, and arrow keys move the focused box. Hold Shift for a larger step. **Undo**, **Redo** and **Remove box** work across capture tabs. Whole-viewport findings use written evidence.
3. Save your changes. Open the saved preview and confirm the intended workspace, all claims, layout, scope and any boxes. Complete the editorial checks and approve. A conflicting edit requires reloading the latest revision.
4. Print or save a PDF from the approved report’s final chapter. It uses the same scores, written reviews, original captures and approved boxes.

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

A new successful or failed delivery returns 201. An identical delivery returns 200, including after reviewer edits or approval. Retry transient failure with the same ID and unchanged body, using bounded backoff. A failed record can be replaced by a successful retry under the same ID. A different delivery to an existing draft or approved report returns 409. Invalid schema or evidence cannot replace a saved record. To publish an updated audit, deliver and approve a new report. Set up Make’s own failed-stage handling and retain compact evidence for retries. The implementation introduces no provider or billing changes.

## Verification and rollout

Local verification uses the Portal tests with isolated PostgreSQL and identity fixtures. Apply migrations 014 through 016 through the existing migration workflow before deploying the updated assets and server. Configure the ingest secret only when connecting an authorised Make scenario. Check one authorised workspace end to end before delivering live reports. Existing provider quotas, capture availability and live scenario behaviour are outside the local test environment.

## Dedicated audit hostname

The current origin can serve both the Portal and share links. To add a dedicated audit subdomain later, route the hostname to the same Cloudflare Worker with TLS and set the public `AUDIT_PUBLIC_ORIGIN` Worker variable to its bare HTTPS origin. New links use that origin. Existing share URLs on the Portal origin continue to work. The Worker allows only share pages, the share session and image APIs, and viewer assets on the dedicated origin. Portal authentication, workspace pages, agency review and Make intake stay on the existing origin. The share cookie is host-only, so opening a link on the dedicated origin establishes its own session.

The frontend uses self-hosted Instrument Serif under the SIL Open Font License. See [font licence](instrument-serif-OFL.txt).
