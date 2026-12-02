# Google Apps Script to Quack Portal

The existing Quack Studios contact form continues posting to its Apps Script web app. Apps Script continues sending the existing email and forwards a separate signed delivery to Quack Portal. This handoff is for the separate Apps Script implementation.

## Quack Studios settings

| Setting | Value |
| --- | --- |
| Organisation UUID | `d3e56094-f160-49fb-b9c5-8b4de3bfe11b` |
| Website UUID | `6221487e-0d34-4968-aed7-ea31c5854186` |
| Registered domain | `quackstudios.com.au` |
| Workspace time zone | `Australia/Brisbane` |
| Staging API base URL | `https://quack-portal-staging.andrew-94e.workers.dev` |
| Staging ingestion URL | `https://quack-portal-staging.andrew-94e.workers.dev/api/forms/6221487e-0d34-4968-aed7-ea31c5854186/submissions` |

## Compatibility with the prepared Apps Script

Use **Project Settings > Script properties** and limit script editor access. These property names are local to the sender. The HTTP protocol is independent of them.

| Script Property | Required value |
| --- | --- |
| `QUACK_PORTAL_ENABLED` | `false` during setup. Set to `true` for the separately approved sender test or rollout after staging health and signed intake verification. |
| `QUACK_PORTAL_BASE_URL` | `https://quack-portal-staging.andrew-94e.workers.dev` without a path or trailing slash |
| `QUACK_WEBSITE_ID` | `6221487e-0d34-4968-aed7-ea31c5854186` |
| `QUACK_SIGNING_KEY_HEX` | Copy the value named `QUACK_SIGNING_KEY` from the ignored operator file privately. It is the website-specific 64-character hex key. |
| `QUACK_TIMESTAMP_HEADER` | `X-Quack-Timestamp` |
| `QUACK_SIGNATURE_HEADER` | `X-Quack-Signature` |
| `QUACK_OUTBOX_SPREADSHEET_ID` | Retain the configured spreadsheet ID. Restrict sheet access and retain personal data only while needed for retries. |

The key is provisioned and verified in the portal operator’s ignored `.env.website-quack-studios` file. Transfer the key privately into Script Properties and keep it out of source, browser code, web app responses, screenshots and logs. Keep the existing key for this website when moving environments if the deployment uses the same database and ingestion master key. Exporting the current key through `npm.cmd run website:key` preserves it.

Ask ChatGPT to compare the separate script with the signed HTTP contract and reference sender below. It must decode the key as bytes, sign the exact UTF-8 JSON sent, append the website UUID route to the base URL, and honour the configured header names. Keep the outbox payload and `submissionId` stable, generate a fresh timestamp and HMAC per attempt, and keep the existing email delivery independent. Optional blank values such as `company` and `phone` should be omitted. Keep forwarding disabled if any of those checks fail.

## Signed HTTP contract

`POST https://<portal-origin>/api/forms/6221487e-0d34-4968-aed7-ea31c5854186/submissions`

| Header | Value |
| --- | --- |
| `Content-Type` | `application/json; charset=utf-8` |
| `X-Quack-Timestamp` | Unix epoch seconds in base 10, exactly 10 digits |
| `X-Quack-Signature` | HMAC-SHA256 digest as exactly 64 hexadecimal characters |

Decode the signing key from hex into 32 raw bytes. Sign the UTF-8 bytes of `timestamp + "." + websiteUuid + "." + rawJson`. Use the website UUID’s exact path value, and send the same UTF-8 body bytes that were signed. There is no trailing separator. Exclude HTTP headers and any extra newline from the input. Portal keys come from a server-side HMAC scoped to the site UUID and its key version. The receiver resolves the tenant from that registered, enabled site. Its signature window is ±300 seconds from server time. The maximum body is 20,000 bytes.

The endpoint validates a strict JSON object. Unknown fields are rejected. The signed website identity determines tenant ownership. The optional page or referrer never determines ownership.

| JSON field | Apps Script input and storage |
| --- | --- |
| `formId` | Required. Use `quack-contact` for this form, up to 100 characters. |
| `submissionId` | Required. Generate a UUID once per original submission, up to 150 characters. Keep it with the serialised payload for every retry. |
| `name` | Required. Trim the submitted name. Maximum 150 characters. |
| `email` | Required by this contact form. Send the trimmed valid email, maximum 254 characters. The general API accepts email and/or phone. |
| `phone` | Optional. Trim and omit if blank. Maximum 60 characters. |
| `company` | Optional. Trim and omit if blank. Maximum 150 characters. Stored in a separate nullable column and shown in the enquiry drawer. |
| `message` | Required. Trim surrounding whitespace. Maximum 5,000 characters. |
| `submittedAt` | Optional. Use `new Date().toISOString()` once for the original event. Defaults to receipt time. The server rejects a value more than five minutes in the future. |
| `subject`, `service` | Optional. Maximum 150 and 100 characters respectively. Service defaults to `General enquiry`. |
| `page`, `referrer` | Optional HTTP(S) URLs, up to 1,500 characters. The backend stores origin and path. Provide the contact page URL if known. |
| `utm` | Optional object with `source`, `medium`, and `campaign`, each up to 120 characters. Omit personal information from attribution. |

The receipt is `{"id":"<enquiry UUID>","duplicate":false}` with HTTP 201 for the first delivery. The same website, form and submission ID with byte-identical JSON returns HTTP 200 and the original ID with `duplicate:true`. Reusing that tuple with any changed bytes returns HTTP 409. A fresh signature and timestamp are required when retrying beyond the signature window. Keep `submittedAt` and the JSON unchanged.

| Response | Handling |
| --- | --- |
| 200 or 201 | Confirm the receipt and retain only the submission ID and portal enquiry ID as delivery metadata |
| 400 | Check JSON, validation, or the submission date |
| 401 | Check the site UUID, key, clock, signature or whether the site is enabled |
| 409 | Compare the stored original payload and ID. Avoid inventing an ID to bypass the conflict. |
| 413 or 415 | Check byte length or JSON content type |
| 429 | The signed endpoint has a 120-request-per-minute IP limit and the site has a shared 60-delivery-per-minute window, including identical retries |
| 5xx or timeout | Retry the same saved delivery with a fresh timestamp and signature |

## Apps Script reference implementation

This sender receives the exact JSON string saved for the original submission. Create the payload separately with `Utilities.getUuid()` and retain the serialised object before delivery. Use a server-side store with access controls and a defined expiry for undelivered payloads because they contain personal data.

```javascript
function sendQuackPortalDelivery(rawJson) {
  const properties = PropertiesService.getScriptProperties();
  const origin = properties.getProperty('QUACK_PORTAL_BASE_URL');
  const websiteId = properties.getProperty('QUACK_WEBSITE_ID');
  const hexKey = properties.getProperty('QUACK_SIGNING_KEY_HEX');
  const timestampHeader = properties.getProperty('QUACK_TIMESTAMP_HEADER');
  const signatureHeader = properties.getProperty('QUACK_SIGNATURE_HEADER');
  if (!/^https:\/\/[^/?#]+$/.test(origin || '') ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(websiteId || '') ||
      !/^[0-9a-f]{64}$/i.test(hexKey || '') ||
      timestampHeader !== 'X-Quack-Timestamp' || signatureHeader !== 'X-Quack-Signature') {
    throw new Error('Portal delivery configuration is invalid');
  }

  const utf8 = value => Utilities.newBlob('').setDataFromString(value, 'UTF-8').getBytes();
  const keyBytes = hexKey.match(/../g).map(pair => {
    const octet = parseInt(pair, 16);
    return octet > 127 ? octet - 256 : octet;
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const bytes = utf8(rawJson);
  if (bytes.length > 20000) throw new Error('Portal delivery body is too large');
  const canonical = utf8(timestamp + '.' + websiteId + '.' + rawJson);
  const signature = Utilities.computeHmacSha256Signature(canonical, keyBytes)
    .map(octet => (octet & 255).toString(16).padStart(2, '0')).join('');

  const response = UrlFetchApp.fetch(origin + '/api/forms/' + websiteId + '/submissions', {
    method: 'post',
    contentType: 'application/json; charset=utf-8',
    headers: {[timestampHeader]: timestamp, [signatureHeader]: signature},
    payload: bytes,
    followRedirects: false,
    muteHttpExceptions: true,
    validateHttpsCertificates: true,
    timeoutSeconds: 10
  });
  const status = response.getResponseCode();
  if (status === 200 || status === 201) {
    const receipt = JSON.parse(response.getContentText());
    if (typeof receipt.id !== 'string' || typeof receipt.duplicate !== 'boolean') {
      throw new Error('Portal delivery response was invalid');
    }
    return {status, id: receipt.id, duplicate: receipt.duplicate};
  }
  return {status, retryable: status === 429 || status >= 500};
}
```

Use the byte-array overload for HMAC. A String key would sign with the literal hex text and produce a different digest. A Script Properties value never crosses into the browser. Apps Script needs the `script.external_request` scope for URL Fetch. [Apps Script Utilities](https://developers.google.com/apps-script/reference/utilities/utilities) · [URL Fetch parameters and authorisation](https://developers.google.com/apps-script/reference/url-fetch/url-fetch-app) · [Script Properties](https://developers.google.com/apps-script/guides/properties)

Send email independently according to the existing behaviour. Store portal delivery state separately, with a stable submission ID, attempt count, next retry time and final outcome. Retry timeouts, 429 and 5xx with bounded exponential backoff and jitter, honouring a valid `Retry-After` when present. Use a time-driven recovery queue instead of long sleeps inside `doPost`. A portal retry must never resend an already sent email. Log IDs, response codes, retry status and the portal request ID when available. Keep form contents, HMAC headers, signing keys and raw errors out of logs.

## Deployment and external verification

The Cloudflare staging Worker serves the existing Fastify API and built frontend on the same HTTPS origin. Hyperdrive connects to the existing development database with the restricted login. [Cloudflare staging runbook](docs/cloudflare-staging.md)

1. Verify both staging health endpoints before configuring the sender and set `QUACK_PORTAL_BASE_URL` to the staging origin.
2. Copy the website UUID and signing key into the Apps Script project’s Script Properties privately. Update the separate Apps Script project with the sender and recovery queue. Deploy a new web app version after testing email and authorisation.
3. From Apps Script send one labelled test with `formId: "quack-contact-external-test"`, a unique ID, an `example.invalid` email, company text, and a message containing the workspace qualification keyword. The normal external endpoint persists it. The portal’s internal **Send signed test** instead returns a test timestamp and never creates an enquiry.
4. Replay the same test bytes and ID with a fresh timestamp and signature. Expect HTTP 200 and the first receipt ID. Change a byte without resigning and expect HTTP 401. Re-sign changed bytes with the same ID and expect 409. Check that none created an extra record.
5. In the verified regular client session, open Quack Studios’ enquiry drawer and check name, email, phone, company, message, website association, local date and qualification. Keep the test labelled and mark it Spam after verification if you want it excluded from reporting without deleting the audit trail.
6. Submit a genuine enquiry through the live website after the synthetic test passes. Verify the existing email and the portal receipt independently. Classify any issue by those two delivery outcomes.

An external synthetic HTTPS test from the operator passed against Cloudflare staging. The signed submission retained its company and phone, the identical retry returned the same receipt, a conflicting retry returned 409, and an invalid signature returned 401. The synthetic enquiry is marked Spam. Delivery from the separate Apps Script runtime and the live website remains pending.
