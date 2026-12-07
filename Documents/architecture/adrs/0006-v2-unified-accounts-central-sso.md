# 6. Unified Zolexora Accounts (`zolexora_accounts`), Scoped Members, and Central `myaccount.zolexora.com` SSO

Date: 2026-12-02

## Status
Accepted (2026-12-02). Supersedes Track 2 login and multi-table identity sections of [ADR 0004](0004-shared-identity-org-profile-kyc.md) and [ADR 0005](0005-roles-permissions-engine.md).

## Context

Previously, identity and login were fragmented across three tracks (`Track 1` public users, `Track 2` organization employees, `Track 3` platform admins), separate tables (`zolexora_auth_users` + `zolexora_organizations`), multi-step workspace pickers (`/api/v1/auth/org-session`), and duplicated login/profile UIs in every product app. Business onboarding also required lengthy PAN/KYC checks upfront before workspace creation.

## Decision

1. **Unified Identity Table (`zolexora_accounts`)**:
   - Store personal accounts, organisations, and organisation-provisioned members in one PostgreSQL table (`zolexora_accounts`) with `account_type IN ('user', 'organisation', 'member')`.
   - Accounts use custom human-readable handles (`<userid>@zolexora.com`) alongside optional verified email and phone number.
   - Canonical SQL schemas live in [auth-service-schema.sql](../../../CmdHelper/db/auth-service-schema.sql) and [auth-service-upgrade-identity.sql](../../../CmdHelper/db/auth-service-upgrade-identity.sql).

2. **Two Tracks Only (User/Business + Platform Admin)**:
   - Remove standalone Track 2 login (`/api/v1/auth/employee/login`, `/api/v1/auth/employee/mfa`) and `/api/v1/auth/org-session`.
   - Every `user`, `organisation`, and `member` authenticates via unified Track 1 (`/api/v1/auth/identify`, `/api/v1/auth/login`, `/api/v1/auth/mfa/verify`, or central OAuth2 PKCE).
   - Platform administrators use the separate Admin Track (`/api/v1/auth/admin/login`); public account tokens never grant platform-admin access.

3. **Streamlined Onboarding & Optional Post-Login KYC/KYB**:
   - `POST /api/v1/auth/identify` looks up email, mobile phone, or `@zolexora.com` handle: existing accounts enter password/MFA; unknown accounts go through email + mobile verification and select `user` (personal) or `organisation` (business), custom `@zolexora.com` ID, legal/display name, and password without upfront PAN/KYB gates.
   - KYC/KYB and verification remain available post-login centrally on `myaccount.zolexora.com`.

4. **Strict Scoped Member Isolation**:
   - Members (`account_type = 'member'`) belong to one `parent_org_id` and carry a strict `product_scope` (for example, drivers/vendors provisioned in Zolexora FleetCores with `product_scope = 'fleetcores'`).
   - Authentication and introspection enforce `product_scope`, rejecting cross-product token issuance or usage (`AUTH_PRODUCT_SCOPE_FORBIDDEN`).

5. **Central Account Portal & OAuth2 PKCE SSO (`Applications/AuthGuard/Myaccount`)**:
   - `myaccount.zolexora.com` (`Applications/AuthGuard/Myaccount`, port `3082`) is the single portal for sign-in, signup, custom `@zolexora.com` handle management, KYC/KYB verification, MFA security, and organization member management.
   - Product web apps redirect sign-in to `myaccount.zolexora.com` using `@zolexora/auth-client` OAuth2 PKCE (`startOAuthSignIn` / `completeOAuthSignIn` against `POST /api/v1/oauth/authorize` and `POST /api/v1/oauth/token`) and link profile/account management out to `myaccount.zolexora.com`.
   - Admincore uses a separate `/admin-authentication` page in the same portal, with email/password sign-in and no password-reset flow. MyAccount calls the existing isolated admin login endpoint, then AuthService issues a short-lived, one-time PKCE code restricted to `zolexora-admincore` and its `/auth/callback` URI. The admin bearer token is never placed in a URL or stored in MyAccount's public account session.
   - AuthService keeps admin OAuth codes in `zolexora_admin_oauth_codes`, rechecks admin status and token revocation during exchange, and mints a fresh platform-admin token. Apply [admin-oauth.sql](../../../CmdHelper/db/admin-oauth.sql) to the existing `AUTH_DATABASE_URL` database, set `MYACCOUNT_PUBLIC_URL` in Admincore's `/AdminCore` Infisical path, and add Admincore callback origins to `OAUTH_ALLOWED_REDIRECT_ORIGINS`.
