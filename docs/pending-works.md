# Pending Works & Architecture Backlog

Tracked follow-up items deferred during active platform & TMS development.

---

## 1. Centralise User Profile to `myaccount.zolexora.com`
- **Status:** Pending
- **Goal:** Move the personal/central account & profile management UI (`tms-web/src/features/profile/UserProfilePage.tsx`, `/userprofile`, 2FA/TOTP setup, active business sessions, login history, personal details & saved addresses) out of individual product apps (`tms-web`, etc.) into a dedicated unified portal at **`myaccount.zolexora.com`**.
- **Product Integration:** Product top-right profile menus (`TopRightProfileMenu`) should link **Edit Profile / Manage Account** straight to `https://myaccount.zolexora.com` (with SSO / session handoff or Auth Service cookie/token exchange), keeping product UIs strictly focused on product workflows.

## 2. Remove / Simplify 2-Step Login Flow
- **Status:** Pending
- **Goal:** Eliminate the unnecessary 2-step login ceremony (Step 1: email/phone identify or personal sign-in -> Step 2: separate password / business workspace selector) so users land directly into their workspace with minimal friction where unambiguous (e.g. single-business auto-entry or streamlined combined sign-in screen on Web & Mobile).
- **Review Areas:**
  - `apps/auth-service` (`track1-public.routes.ts`, `track2-employee.routes.ts`)
  - `apps/platform-core/zolexora-tms/apps/tms-web/src/components/authentication-form.tsx`
  - `apps/platform-core/zolexora-tms/apps/tms-mobile-u`, `tms-mobile-r`

## 3. Bring `tests/e2e/tms/run_all.py` to 81/81 (Maintenance)
- **Status:** Pending
- **Scope:** Update the pre-existing stale assertions in `tests/e2e/tms/`:
  - `docker-start.sh` checks after the `scripts/docker/product-stack.sh` refactor
  - Newer `infisical --help` subcommands
  - Ignoring `.venv/` CA PEMs in secret/cert scans
  - Removed `NEXT_PUBLIC_TMS_ADMIN_FIREBASE_API_KEY` check

## 4. Mobile Metro Bundler & Live Track 1 Mobile Verification
- **Status:** Pending
- **Scope:**
  - Configure `metro.config.js` in `tms-mobile-u` and `tms-mobile-r` to exclude `.venv` and unrelated monorepo directories so `expo export` / `expo start` bundles fast.
  - Run an end-to-end login + YatraaGo / Captain ride walkthrough against live `auth-service` + `http://localhost:3090`.

## 5. Rider Receipts, Captain Earnings & Settlement Flow
- **Status:** Pending
- **Scope:**
  - Add an **Earnings / Payouts** view in `tms-mobile-r` (Captain app) reading Captain payables (`CAP-*`).
  - Wire Corporate settlement recording (`POST /api/v1/payables/{id}/settle`).
  - Add optional rider fare receipt / invoice generation.
