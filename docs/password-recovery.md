# Password recovery and initial setup

Quack Portal verifies invitation and recovery links server-side with Supabase `verifyOtp`. After the user selects **Continue**, the portal issues a signed, HTTP-only cookie that can only submit a password change. The cookie expires within ten minutes and cannot load a workspace or refresh a portal session. On HTTPS it uses `Secure`, `SameSite=Strict` and a `__Host-` name. Saving the password uses the verified user’s Supabase session, clears the recovery cookie and returns the user to normal sign-in.

## Supabase dashboard settings

Open the existing development project. Under **Authentication > URL Configuration**, set **Site URL** to `https://quack-portal-staging.andrew-94e.workers.dev`. Allow `https://quack-portal-staging.andrew-94e.workers.dev/` and keep `http://127.0.0.1:4173/` for local testing. Preserve other authorised redirects.

Under **Authentication > Emails > Templates**, save the following links. `.RedirectTo` uses the allowed origin chosen by the portal for password recovery. `.SiteURL` uses the staging origin for dashboard invitations.

**Invite user**

```html
<p>Set a password to accept your Quack Portal invitation.</p>
<p><a href="{{ .SiteURL }}#auth=type=invite&amp;token_hash={{ .TokenHash }}">Set your password</a></p>
```

**Reset password**

```html
<p>Use this link to set a new Quack Portal password.</p>
<p><a href="{{ .RedirectTo }}#auth=type=recovery&amp;token_hash={{ .TokenHash }}">Reset your password</a></p>
```

The browser removes the fragment before requesting verification. The token travels in the POST body, outside the request URL. Do not use the default `{{ .ConfirmationURL }}` for these two templates. It can return implicit browser session credentials, whereas Quack Portal expects the token hash and verifies it server-side. Previously sent links may use the older format. Request a fresh link after saving the templates. [Supabase email templates](https://supabase.com/docs/guides/auth/auth-email-templates)

## Email delivery

Staging reproduced the portal’s generic 503. The direct Supabase response for a verified synthetic account was HTTP 429 with `over_email_send_rate_limit`. Supabase identified the project email quota. In release `ca1729c6-b5d2-4dcb-ab5d-f149032fa09f`, the same staged request logged upstream 429 and `project_email_cap` without creating a recovery token. Email delivery outcomes that can differ by recipient receive the same public response to protect account privacy.

To restore reliable delivery, open **Authentication > Emails > SMTP Settings** in the development project. Enable an approved SMTP provider and enter its sender address, host, port, username and password directly in the dashboard. Use a sender verified with that provider and disable email link tracking if it rewrites Auth links. Then review **Authentication > Rate Limits** and keep the send limit within the SMTP provider’s allowance. If using Supabase’s built-in sender, it only delivers to the project team and allows two emails per hour across the project. Wait for that quota to recover or configure custom SMTP. [Supabase SMTP](https://supabase.com/docs/guides/auth/auth-smtp) · [Supabase Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits)

After saving the templates and confirming email delivery, request one fresh link from **Forgot password** on staging. Open it, select **Continue**, enter and confirm a password of 12 to 128 characters, then sign in normally. The business administrator should verify **Agency Admin** separately before any role cutover.
