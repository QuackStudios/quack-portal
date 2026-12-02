# Quack Studios transactional email review

Open [the preview gallery](review/index.html) in a browser. Desktop and Mobile switch the entire collection between 760 px and 390 px. Each email also has a plain-text preview. All names and link values in the gallery are fictional.

All six templates share the completed audit’s textured paper, layered folds, serif headlines and shadowed buttons through `server/audit-ready-email.mjs`. The report includes its findings and priorities rows. The gallery uses local copies of the decorative assets. The Supabase HTML uses absolute URLs on the public portal, with inline background colours and live HTML text for clients that suppress images.

## Delivery paths

| Email | Source and provider | Trigger |
| --- | --- | --- |
| Website audit acknowledgement | `server/portal-email-messages.mjs`, audit Resend credential | Accepted audit intake. A retry with an existing provider payload can still use its original HTML and text. |
| Completed website audit | `server/audit-ready-email.mjs` and audit Resend credential | An authorised agency user selects Verify & Send. The renderer uses the existing recipient fields and private report link. An in-flight delivery can still retry with its original payload. |
| Client Portal invitation | `server/portal-email-messages.mjs`, Portal invitation Resend credential | An authorised administrator sends a workspace invitation. Its link expires in 72 hours. Portal activation provisions a confirmed Auth user directly. |
| Account setup invitation | Supabase Auth, sent over configured SMTP | Supabase **Authentication → Users → Invite user**. The link uses `SiteURL` and the one-time `TokenHash`. Use this for standalone Auth invitations. |
| Password recovery | Supabase Auth, sent over configured SMTP | Portal **Forgot password**. The link uses `RedirectTo` and the one-time `TokenHash`. |
| Account confirmation | Supabase Auth, sent over configured SMTP | Supabase signup confirmation for an unconfirmed Auth user. The link uses `ConfirmationURL`. Public signup remains disabled. |

There are no Portal magic-link, self-service email-change, or password-change notification events in the customer-facing flow. Operational monitoring is separate and remains unchanged.

## Review and release

All three Portal delivery paths share their renderers with the gallery. Run `node email-design/build-review.mjs` to regenerate the gallery and Supabase files. Run `node email-design/render-previews.mjs` to capture desktop and mobile renders and check the gallery.

Before installing the Supabase HTML, verify that the deployed portal serves `/audit-ready-paper.jpg` and `/audit-ready-arrow.png` publicly. Those files supply the folds and button arrow in the light theme.

The HTML has a table-based layout with inline critical styles, an Outlook fixed-width fallback, accessible text contrast and web-safe font fallbacks. Mobile width and dark-mode enhancements use inline fallbacks where clients remove media queries. The screenshots show actual Chromium renders at both widths. They do not represent native inbox certification. [Gmail CSS support](https://developers.google.com/workspace/gmail/design/css)

### Install the Supabase Auth templates

In the selected project, open **Authentication → Emails → Templates**. Paste the full HTML into **Message body**, enter the exact subject, and save each template. Use the staging files in the staging project. Install the production files after the six staging deliveries have been verified and the production portal serves the email assets. [Supabase Email Templates dashboard](https://supabase.com/dashboard/project/_/auth/templates) · [Supabase Auth email templates](https://supabase.com/docs/guides/auth/auth-email-templates)

| Dashboard template | Subject | Staging HTML | Production HTML |
| --- | --- | --- | --- |
| Invite user | Your Quack Portal invitation | [invite.html](supabase/staging/invite.html) | [invite.html](supabase/invite.html) |
| Reset password | Reset your Quack Portal password | [recovery.html](supabase/staging/recovery.html) | [recovery.html](supabase/recovery.html) |
| Confirm signup | Confirm your Quack Portal email | [confirmation.html](supabase/staging/confirmation.html) | [confirmation.html](supabase/confirmation.html) |

With a locally supplied `SUPABASE_ACCESS_TOKEN`, run `node email-design/configure-supabase.mjs staging --apply`. The script sends only the three subject fields and three HTML fields to the Management API and reads them back. Use `--check` for a read-only comparison. The companion `.txt` files document the equivalent text. Supabase controls MIME generation and exposes the template body and subject fields. [Supabase Management API](https://supabase.com/docs/reference/api/v1-update-auth-service-config)

### Staging signup confirmation

Use a dedicated, unconfirmed staging identity with an authorised inbox. An Auth administrator can create that identity using `auth.admin.createUser` with `email_confirm: false`. Then request the signup confirmation using `auth.resend` with `type: 'signup'` and the staging portal redirect. Verify that the email arrives and the confirmation link confirms that identity. Use separate identities for the workspace invitation and the standalone Auth invitation so each path’s delivery can be checked independently. [Supabase create user](https://supabase.com/docs/reference/javascript/auth-admin-createuser) · [Supabase resend](https://supabase.com/docs/reference/javascript/auth-resend)
