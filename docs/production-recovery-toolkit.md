# Quack Portal independent recovery drill

Use a second Windows x64 computer and sign in to Google Drive in your browser. In the private **Quack Portal Backups** folder, download the toolkit ZIP and these four encrypted files into a local folder outside Drive sync:

- `quack-production-2026-12-01T07-54-58Z.dump.age`
- `production-worker-2026-12-01T07-50-23Z.jsonc.age`
- `production-db-2026-12-01T07-50-23Z.json.age`
- `production-machine-keys-2026-12-01T07-50-23Z.json.age`

Extract the toolkit ZIP locally. Retrieve your independently stored private age identity onto an offline drive or into a private local folder. Keep it outside the backup download folder and all synced storage.

Open 64-bit PowerShell in the extracted toolkit folder and run:

```powershell
.\production-recover-from-drive.ps1 -ArchiveDirectory "C:\path\to\four-downloads" -RecoveryIdentity "D:\path\to\private-age-identity"
```

The script compares the four encrypted files with the recorded SHA-256 values. It downloads checksum-verified portable age and PostgreSQL tools as needed, verifies the encrypted Worker configuration, both DB credentials and all six machine keys in memory, and restores the database to a disposable PostgreSQL instance bound to loopback. Allow time and disk space for the PostgreSQL download and extraction. The drill sends no archive, secret or identity to a remote service.

Success reports the migration count, confirmed agency admin, Quack Studios workspace, CRM mapping, private-image controls and denial for an unscoped runtime. Share only the pass/fail summary. The database snapshot is from 1 December 2026. Changes after that snapshot would appear only in newer backups.

## If you need to recover the live service

After the local drill, choose the newest verified production archive and the recovery bundles that match its key generation. Recover access to your approved Cloudflare, Supabase, Google, HighLevel, Resend and Make accounts separately. Use a compatible Supabase database and restore the application and Auth data following the platform restore guide. Re-establish the restricted runtime role, verified TLS and Hyperdrive binding. Apply any later compatible migrations through the existing migration runner.

Restore machine keys and provider settings from the encrypted bundles and your separate operator vault. Keep audit intake, live audit email and CRM writes disabled. Verify readiness, agency authentication, authorised workspace access, tenant denial and provider settings before routing live traffic. A replacement Supabase project has its own Auth signing configuration and requires users to sign in again. [Supabase restore guidance](https://supabase.com/docs/guides/platform/backups)
