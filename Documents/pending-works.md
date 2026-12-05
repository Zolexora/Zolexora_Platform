# Pending Works & Architecture Backlog

Tracked follow-up items deferred during active platform & FleetCores development.

---

## 1. Centralise User Profile to `myaccount.zolexora.com`
- **Status:** Done (2026-12-02 — see ADR 0006)
- **Goal:** Move the personal/central account & profile management UI into `Applications/AuthGuard/Myaccount` (`myaccount.zolexora.com`, port `3082`) with central OAuth2 PKCE SSO (`@zolexora/auth-client`) and direct product links from FleetCores, IMS, Orbit, and Marketplace.

## 2. Remove / Simplify 2-Step Login Flow
- **Status:** Done (2026-12-02 — see ADR 0006)
- **Goal:** Removed Track 2 employee login (`/api/v1/auth/employee/login`, `/org-session`) in favor of unified `zolexora_accounts` (`user`, `organisation`, scoped `member`) + Platform Admin login, streamlined signup (`user`/`organisation` + custom `@zolexora.com` handle + optional post-login KYC/KYB), and unified web/mobile login across FleetCores, IMS, Orbit, and Marketplace.

## 3. Bring `TestRunner/e2e/fleetcores/run_all.py` to 81/81 (Maintenance)
- **Status:** Pending
- **Scope:** Update the pre-existing stale assertions in `TestRunner/e2e/fleetcores/`:
  - `docker-start.sh` checks after the `CmdHelper/docker/product-stack.sh` refactor
  - Newer `infisical --help` subcommands
  - Ignoring `.venv/` CA PEMs in secret/cert scans
  - Removed `NEXT_PUBLIC_FLEETCORES_ADMIN_FIREBASE_API_KEY` check

## 4. Mobile Metro Bundler & Live Track 1 Mobile Verification
- **Status:** Pending
- **Scope:**
  - Configure `metro.config.js` in `yatraago-user` and `yatraago-capt` to exclude `.venv` and unrelated monorepo directories so `expo export` / `expo start` bundles fast.
  - Run an end-to-end login + YatraaGo / Captain ride walkthrough against live `auth-service` + `http://localhost:3090`.

## 5. Rider Receipts, Captain Earnings & Settlement Flow
- **Status:** Pending
- **Scope:**
  - Add an **Earnings / Payouts** view in `yatraago-capt` (Captain app) reading Captain payables (`CAP-*`).
  - Wire Corporate settlement recording (`POST /api/v1/payables/{id}/settle`).
  - Add optional rider fare receipt / invoice generation.
