# Client onboarding and invitation email

1. Sign in with an agency administrator account. In **Agency Admin**, use **Add workspace** to register the organisation and its first website. It starts as **Draft**. Configure the relevant services, Google properties, website forms and lead qualification rules. Workspace creation and these setup actions send no mail and grant no client membership.
2. Review the onboarding panel and select **Mark ready**. The workspace must have an enabled website. Google connections and a successful form test are optional. A **Ready** workspace has no client access.
3. Open **Manage invitations**, enter the client name and email, choose their workspace role, and select **Send invitation**. The status changes to **Invited** after the email provider accepts the send and while an invitation is outstanding. It changes to **Active** when the client joins. Existing workspaces with members stay Active while additional invitations are pending.
4. The email links directly to the portal. New users choose a password and enter the intended workspace in the same browser session. Existing users sign in as the invited email address to join. Existing passwords and other memberships stay intact.

The workspace status and each invitation's status are independent. **Accepted by email provider** records Resend's acknowledgement and inbox or bounce status is available in Resend's email log. **Accepted** records the client's action. Pending and expired invitations can be resent. Resending invalidates the previous link and creates a fresh 72-hour link. Revoking invalidates the outstanding link. To remove access after acceptance, use the workspace member controls. Each workspace and recipient has a one-minute send cooldown, and requests are also rate-limited.

## Configure the existing staging services

1. In the staging Supabase project's **Settings → API Keys**, create a dedicated secret key for the portal's server-side invitation activation. Save it as `SUPABASE_AUTH_ADMIN_KEY`. Keep the existing publishable key as `SUPABASE_ANON_KEY`. [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)
2. In the existing Resend account, open **API Keys** and create a **Sending access** key for the verified transactional sending domain used by Quack Studios. Save it as `RESEND_API_KEY`. Use a legitimate address at that domain as `INVITATION_FROM`, in address-only form such as `portal@example.com`. The portal adds the **Quack Studios** display name. [Resend API key permissions](https://resend.com/changelog/new-api-key-permissions)
3. In Resend, verify that click tracking is disabled for that sending domain so the invitation URL goes directly to the portal and its fragment is preserved. Leave existing Supabase custom SMTP and its recovery and Auth invite templates in place. Automated workspace invitations use their own Quack Studios email.
4. In Cloudflare, open the existing **quack-portal-staging** Worker, then **Settings → Variables and Secrets**. Set all three values as secret bindings. From this repository, the interactive equivalent is below. Run each command and paste its value privately at the Wrangler prompt. Alternatively, add all three to the ignored local backend `.env` and deploy with `node scripts/cloudflare-stage.mjs`. The staging deployment script loads the group together.

```powershell
npx.cmd wrangler secret put SUPABASE_AUTH_ADMIN_KEY --config wrangler.staging.jsonc
npx.cmd wrangler secret put RESEND_API_KEY --config wrangler.staging.jsonc
npx.cmd wrangler secret put INVITATION_FROM --config wrangler.staging.jsonc
```

5. With a fresh inbox you control and a dedicated test workspace, send a staging invitation. Confirm Resend shows the send, the real email arrives, and the invitation opens the public staging portal. Choose a password once and verify the intended workspace opens automatically. To test the existing-user flow, invite that same test identity into a second dedicated workspace and use its existing password. Check that each access change appears only after acceptance.

With missing bindings or an incorrectly formatted sender, the portal explains the configuration issue. Ready and Active workspaces may still issue the existing manual link for a recipient who already has a confirmed account.

For a failed automated send, open **Manage invitations** and review the failure reason and last attempt time. Check **Resend → Logs** for the attempt or **Emails** for the accepted message and its delivery history. Cloudflare's **Live logs** show the portal's invitation ID, processing stage, HTTP status, and recognised provider error code or message ID where available. The portal excludes provider response messages and request bodies from its logs. [Resend API errors](https://resend.com/docs/api-reference/errors)

## How activation is protected

New-user activation uses the existing organisation invitation capability. The email link contains a random 256-bit secret in its URL fragment, the database stores its digest, and the portal removes the fragment from the address bar. Workspace membership is created only on successful acceptance. For a new user, the server verifies the invitation before creating a confirmed Supabase Auth identity for the invited email. It signs in with that user's chosen password, checks the confirmed Supabase identity, commits the correct membership, and issues the usual HTTP-only session cookies. If Auth creation succeeds but the session or membership operation is interrupted, reopen the same invitation and use the password just chosen to finish signing in and joining.

Keep public Supabase signups disabled. The Auth administrative key belongs only in the trusted server's secret bindings. Existing standalone password recovery continues to use its separate password-only session. Link values, passwords, and provider credentials are excluded from portal logs and audit records.
