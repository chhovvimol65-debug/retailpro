# RetailPro — Enabling Supabase MFA (TOTP) for Admin Accounts

Last Updated: 2026-12-08

Because RetailPro intentionally allows active `admin` accounts to self-approve within configured governance thresholds (`migration 0014` and `migration 0018`), every Admin account should be protected by Time-based One-Time Password (TOTP) Multi-Factor Authentication (MFA) in Supabase Auth.

## 1. Enable TOTP MFA in Supabase Dashboard

1. Open your Supabase project Dashboard.
2. Navigate to **Authentication → Sign In / Providers** (or **Authentication → MFA** depending on your Supabase Dashboard version).
3. Under **Multi-Factor Authentication (MFA)**:
   - Enable **TOTP (App Authenticator)** so Admins can enroll Google Authenticator, 1Password, Authy, or Microsoft Authenticator.
   - Keep **Maximum number of enrolled factors** at `10` (or at least `2` so each Admin can pair a primary phone and a backup authenticator).

## 2. Enroll Each Admin Account

Have every active Admin enroll at least one TOTP factor before enforcing MFA or issuing production operations:

1. Sign in and open **Profile & Account Security** (`ProfileSecurityPanel`).
2. Click **Enable Authenticator (TOTP)** (invokes `supabase.auth.mfa.enroll({ factorType: 'totp' })`), scan the QR code with Google Authenticator, 1Password, Authy, or Microsoft Authenticator, and verify the 6-digit code (`challenge()` + `verify()`).
3. Store backup recovery steps securely offline according to your company IT policy.
4. Verify in **Supabase Dashboard → Authentication → Users** (or in **Profile & Account Security**) that each Admin user lists an active `verified` TOTP factor.

## 3. Enforcing `aal2` Assurance Level (`ENFORCE_ADMIN_MFA`)

Once all Admin accounts have verified TOTP factors enrolled, enable server-side `aal2` enforcement:

1. **Application Server Flag (`ENFORCE_ADMIN_MFA`)**:
   Set `ENFORCE_ADMIN_MFA=true` in your server / Vercel environment variables (defaults to `false` so existing Admin workflows continue functioning while admins enroll).
   When `ENFORCE_ADMIN_MFA=true`, the server reads the verified JWT `aal` claim in `requireAuthAndPermission(..., { requireAal2: true })` and `assertAal2IfEnforced(req)` and rejects non-`aal2` requests with `403 AUTH_FORBIDDEN` (bilingual English & Khmer) on:
   - Backup restore (`POST /api/backups/:id/restore`)
   - Role & permission management (`POST /api/roles`, `PUT /api/roles/:id/permissions`, `PUT /api/users/:id/overrides`, `PATCH /api/users/:id` role changes)
   - User deactivation (`PATCH /api/users/:id` with `isActive: false`)
   - All `settings.manage` configuration writes
   - Admin self-approvals (expenses, purchases, stock adjustments/counts/repairs/recoveries, sale voids) and payment reversals / admin outbound payment disbursements
2. **PostgreSQL / RLS Policy Check (Optional Defense-in-Depth)**:
   Supabase embeds the authentication assurance level (`aal1` for password-only, `aal2` for password + MFA) in `auth.jwt() ->> 'aal'`.
   For high-sensitivity direct table policies, you can also require:
   ```sql
   (auth.jwt() ->> 'aal') = 'aal2'
   ```
3. **Supabase Auth Custom Access Token Hook (Optional)**:
   Configure an Auth hook in **Authentication → Hooks** to reject or downgrade tokens for users whose `roles.role_key = 'admin'` if `aal` is not `aal2` once enrollment is complete.

## 4. Operational Best Practices for Admin Self-Approvals

- Keep the number of active `admin` accounts strictly limited (1–2 trusted owners/managers).
- Set **Admin Self-Approval Threshold (USD)** (`system_settings.self_approval_threshold_usd`) in **System Admin → Store Settings** so high-value approvals above the cap require a second Admin.
- Review **Reports Center → Admin Self-Approved Records** (`/api/reports/admin-self-approvals`) weekly alongside Audit Logs.

## 5. Rollout Checklist (`ENFORCE_ADMIN_MFA=false` -> `true`)

`ENFORCE_ADMIN_MFA` defaults to `false`. Follow these steps before flipping it in production:

1. **Enroll every active Admin:** Have each active `admin` user enroll and verify a TOTP authenticator in **Profile & Account Security** (Section 2).
2. **Verify zero unenrolled Admins via Health Telemetry:** As an Admin, call `GET /api/health/details?refresh=true` and inspect `operations`:
   - `operations.enforceAdminMfa`: confirms current flag (`false` before cutover).
   - `operations.activeAdminCount`: total active `admin` accounts.
   - `operations.adminsWithoutTotpCount`: **must be `0`** before enabling enforcement. If greater than `0`, do NOT flip `ENFORCE_ADMIN_MFA=true` yet—have the remaining Admin(s) complete TOTP enrollment first.
3. **Flip `ENFORCE_ADMIN_MFA=true` & Redeploy:** Set `ENFORCE_ADMIN_MFA=true` in Vercel / production environment variables and redeploy.
4. **Post-Cutover Smoke Check:** Confirm an Admin signing out and back in completes the TOTP step (JWT `aal: 'aal2'`), can run `POST /api/backups/:id/restore` / settings writes, and `GET /api/health/details` reports `operations.enforceAdminMfa: true` and `operations.adminsWithoutTotpCount: 0`.

## 6. Rollback & Lost-Authenticator Recovery Steps

If an Admin loses their authenticator device or an unexpected MFA incident blocks urgent operations:

1. **Immediate Rollback (Zero Data Loss):**
   - Set `ENFORCE_ADMIN_MFA=false` (or remove the override so it falls back to the `false` default) in Vercel / server environment variables and redeploy/restart the server.
   - Verify `GET /api/health/details?refresh=true` returns `operations.enforceAdminMfa: false` so `aal1` Admin sessions can operate temporarily.
2. **Reset Compromised / Lost TOTP Factor:**
   - Open **Supabase Dashboard → Authentication → Users**, select the affected Admin user, and delete/unenroll the lost TOTP factor (or use `supabase.auth.admin.mfa.deleteFactor`).
   - Do **not** deactivate the last active Admin (`protect_last_active_admin` blocks it).
3. **Re-Enroll & Re-Enable Enforcement:**
   - Have the Admin sign in, enroll a fresh TOTP authenticator in **Profile & Account Security**, and verify the 6-digit code.
   - Re-check `GET /api/health/details?refresh=true` to confirm `operations.adminsWithoutTotpCount === 0`, then restore `ENFORCE_ADMIN_MFA=true` and redeploy.

