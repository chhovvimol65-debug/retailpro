# RetailPro — Enabling Supabase MFA (TOTP) for Admin Accounts

Last Updated: 2026-12-03

Because RetailPro intentionally allows active `admin` accounts to self-approve within configured governance thresholds (`migration 0014` and `migration 0018`), every Admin account should be protected by Time-based One-Time Password (TOTP) Multi-Factor Authentication (MFA) in Supabase Auth.

## 1. Enable TOTP MFA in Supabase Dashboard

1. Open your Supabase project Dashboard.
2. Navigate to **Authentication → Sign In / Providers** (or **Authentication → MFA** depending on your Supabase Dashboard version).
3. Under **Multi-Factor Authentication (MFA)**:
   - Enable **TOTP (App Authenticator)** so Admins can enroll Google Authenticator, 1Password, Authy, or Microsoft Authenticator.
   - Keep **Maximum number of enrolled factors** at `10` (or at least `2` so each Admin can pair a primary phone and a backup authenticator).

## 2. Enroll Each Admin Account

Have every active Admin enroll at least one TOTP factor before issuing production `service_role` / store operations:

1. Use an Authenticator enrollment flow (or Supabase Auth `supabase.auth.mfa.enroll({ factorType: 'totp' })` followed by `challenge()` and `verify()`).
2. Store backup recovery steps securely offline according to your company IT policy.
3. Verify in **Supabase Dashboard → Authentication → Users** that each Admin user lists an active `verified` TOTP factor.

## 3. Enforcing `aal2` Assurance Level (Recommended Production Hardening)

Once all Admin accounts have verified TOTP factors enrolled, you can enforce `aal2` (MFA-verified sessions) at the database / Row-Level Security layer or in Supabase Auth hooks:

1. **PostgreSQL / RLS Policy Check**:
   Supabase embeds the authentication assurance level (`aal1` for password-only, `aal2` for password + MFA) in `auth.jwt() ->> 'aal'`.
   For high-sensitivity direct table policies, require:
   ```sql
   (auth.jwt() ->> 'aal') = 'aal2'
   ```
2. **Supabase Auth Custom Access Token Hook (Optional)**:
   Configure an Auth hook in **Authentication → Hooks** to reject or downgrade tokens for users whose `roles.role_key = 'admin'` if `aal` is not `aal2` once enrollment is complete.

## 4. Operational Best Practices for Admin Self-Approvals

- Keep the number of active `admin` accounts strictly limited (1–2 trusted owners/managers).
- Set **Admin Self-Approval Threshold (USD)** (`system_settings.self_approval_threshold_usd`) in **System Admin → Store Settings** so high-value approvals above the cap require a second Admin.
- Review **Reports Center → Admin Self-Approved Records** (`/api/reports/admin-self-approvals`) weekly alongside Audit Logs.
