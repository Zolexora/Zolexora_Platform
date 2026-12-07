# Codebase Deep-Scan Issue Ledger

Generated: `2026-12-07`
Scope: Multi-pass static scan across `Applications/`, `WorkSpace/`, `CmdHelper/`, `SystemOps/`, `TestRunner/`, `Documents/`, `.github/`, `.agents/`, and root configuration.  
Purpose: Track **every verified issue—from critical security/CI defects down to minor config, naming, and doc drift**—for systematic remediation.

> **Remediation Status (2026-12-07)**:
> - **Resolved**: Critical auth/security bypasses (`16.1–16.4`, `20.1`, `20.2`, `22.1–22.3`, `23.1`, `23.2`, `24.3`), High security/runtime bugs (`1.1`, `9.1`, `9.2`, `14.1`, `14.5`, `14.6`, `15.1`, `15.2`, `16.6`, `16.13`, `17.1`, `23.3`, `23.4`, `24.1`), Repo-rename & doc drift (`2.1`, `2.2`, `2.3`, `2.4`, `2.5`, `2.10`, `4.1`, `4.2`, `4.3`, `4.4`, `4.6`, `4.7` partial, `8.1`, `8.2`, `8.3`, `8.4`, `8.6`), Compose ports (`3.1`, `3.2`), Dev Container port registry (`3.8`), Metro monorepo exclusion (`3.10`), Medium/Low hardening (`1.2`, `1.3` partial, `1.4`, `1.5`, `1.6` partial, `6.2` for Admincore, `6.3`, `6.6`, `9.3`, `10.4`, `10.5`, `11.2`, `11.3`, `12.1` partial, `12.2` partial, `13.1` for Node/Python app Dockerfiles, `13.2`, `13.3`, `14.4`, `14.7`, `14.10`, `15.7`, `16.5`, `16.7`, `16.8`, `16.9`, `16.10`, `16.11`, `16.12`, `16.15`, `17.2`, `17.3`, `17.4`, `17.5`, `17.6`, `17.7`, `17.8`, `17.9`, `17.10`, `17.11`, `17.12`, `17.13`, `17.14`, `17.15`, `17.16`, `17.17`, `17.18`, `17.19`, `17.20`, `17.21`, `17.22`, `17.23`, `17.24`, `17.25`, `17.26`, `17.27`, `17.28`, `17.29`, `17.30`, `17.31`, `17.32`, `17.33`, `17.34`, `17.35`, `17.36`, `17.37`, `17.38`, `17.39`, `17.40`, `17.41`, `17.42`, `17.43`, `17.44`, `17.45`, `17.46`, `17.47`, `18.1`, `18.2`, `18.3`, `19.1`, `19.2`, `19.3`, `20.4`, `21.1`, `23.5`, `23.6`, `24.4`, `24.6`, `25.3`), Dockerfile multi-stage/`pnpm` upgrades (`3.4`, `3.5` for CoreOrbit, Maunguard, POSLedger, Shreemati), and baseline unit tests for `api-contracts`, `user-auth-zolexora`, `auth-functions`, and `AuthGuard/Myaccount` (`7.1` partial).
> - **Resolved in follow-up review**: Admincore dashboard now describes port `3095` as the web entry point in both local and Compose modes, without claiming Docker is live during local development (`17.48`).
> - **Resolved in follow-up review**: Admincore now bootstraps local and container Python environments with hash-pinned pip `26.2` before installing application dependencies (`17.49`).
> - **Resolved in follow-up review**: Admincore's sensitive verification proxy now suppresses malformed and error response bodies before they can bypass identifier redaction (`17.50`).
> - **Resolved in follow-up review**: Admincore rejects non-HTTPS Infisical endpoints except loopback development URLs before sending machine-identity credentials (`17.51`).
> - **Resolved in follow-up review**: Admincore's API wrapper reads the tab-scoped admin session token, matching the auth provider (`17.52`).
> - **Resolved in follow-up review**: Admincore's local Next.js API proxy now requires its loopback target from Infisical rather than hardcoding an address (`17.53`); the dev value is configured.
> - **Resolved in follow-up review**: Expired one-time Admincore OAuth codes are pruned when new codes are issued, bounding database retention (`17.54`).
> - **Resolved in follow-up review**: Admincore rejects insecure remote AuthService URLs before forwarding administrator bearer tokens (`17.55`).
> - **Resolved in follow-up review**: Admincore now projects verification queue responses onto the fields used by the review UI, excludes unused payout-account IDs and unexpected upstream data, and rejects malformed identity-service success responses (`17.56`).
> - **Resolved in follow-up review**: Admincore propagates the selected Infisical environment through local, CI, and Docker startup, requires it for secret reads, and permits HTTP loopback identity/Infisical URLs only in `dev` (`17.58`).
> - **Resolved in follow-up review**: AuthService requires a dedicated validated OAuth redirect allowlist instead of falling back to CORS origins (`17.57`); duplicate staging entries were removed, and the allowlist loads in dev, staging, and production.
> - **Resolved in follow-up review**: Admincore's required Infisical keys and identity endpoints are configured for all environments, the unused `INVITE_ACCEPT_URL` requirement was removed, and local startup plus both health endpoints were verified (`17.58`).
> - **Resolved in follow-up review**: Admincore's direct Next.js server now applies the same baseline browser security headers as its Nginx gateway (`17.59`).
> - **Resolved in follow-up review**: All Admincore frontend color utilities now use shared design-system semantic tokens, and the local palette adapter is removed (`17.60`).
> - **Resolved in follow-up review**: The shared OAuth client now expires a pending PKCE verifier/state after ten minutes instead of retaining it indefinitely in tab storage (`17.61`).
> - **Resolved in follow-up review**: Admincore now rejects missing or root-scoped Infisical project paths instead of defaulting secret reads to `/` (`17.62`).
> - **Resolved in follow-up review**: AuthService's direct Resend path now logs only status/error type instead of provider response bodies or raw exception messages (`17.63`).
> - **Resolved in follow-up review**: AuthService's existing lint command now has its declared ESLint/TypeScript tooling and local shared-config setup; typecheck passes and lint reports no errors (`17.64`).
> - **Resolved in follow-up review**: Admincore validates and projects signed document URLs before browser navigation, and the identity proxy suppresses upstream error bodies and rejects malformed success payloads (`17.65`).
> - **Resolved in follow-up review**: Admincore preserves administrator sessions during AuthService outages by mapping upstream failures to service errors instead of `401` (`17.66`).
> - **Resolved in follow-up review**: Admincore's test-email UI now waits beyond the API's 30-second provider failover deadline, avoiding false client-side timeouts (`17.67`).
> - **Resolved in follow-up review**: AuthGuard OTP codes no longer appear in email subjects retained by Admincore's delivery logs (`17.68`).
> - **Resolved in follow-up review**: Admincore health reports the validated Infisical environment instead of defaulting to `development` (`17.69`).
> - **Resolved in follow-up review**: MyAccount validates the Admincore callback with AuthService's exact origin allowlist before enabling administrator credentials (`17.70`).
> - **Resolved in follow-up review**: Product email callers require the HTTPS Admincore dispatch endpoint and reject redirects before sending product keys (`17.71`).
> - **Resolved in follow-up review**: AuthService rejects insecure or decorated direct Resend URLs before sending its provider API key (`17.72`).
> - **Resolved in follow-up review**: Admincore product email dispatch now replays completed results by idempotency key, rejects changed payloads, and reserves quota atomically with a new claim (`17.73`).
> - **Resolved in follow-up review**: AuthService now rechecks current platform-admin account status on every authenticated request, so suspension or deactivation invalidates existing tokens immediately (`17.74`).
> - **Resolved in follow-up review**: Admincore writes its connection, archive-exclusion, archive-target, and email-alert registries through one private, fsynced atomic JSON writer (`17.75`).
> - **Resolved in follow-up review**: Admincore validates Supabase project URLs before storing a connection and before sending its API key; remote HTTP, URL credentials, query strings, and fragments are rejected (`17.76`).
> - **Resolved in follow-up review**: Admincore now requires verified TLS for network PostgreSQL connections, remote MongoDB URIs, and archive-destination probes; non-TLS MongoDB is limited to loopback in Infisical `dev` (`17.77`).
> - **Resolved in follow-up review**: Admincore enforces the approved platform-admin role matrix against current AuthService permissions and filters navigation from live effective grants (`17.78`).
> - **External configuration completed**: Admincore's required Infisical keys and AuthGuard identity URLs are configured for dev, staging, and production; OAuth allowlists now pass AuthService configuration validation in all three environments (`17.57`, `17.58`).
> - **Remaining / Tracking**: Admincore durable backup/restore policy, product email key provisioning and live delivery cutover (`17.36`), broader architectural consolidations (`5.1–5.5`, `10.1–10.3`), React 18/19 alignment (`4.5`), 0-test package coverage (`7.1`), real Android Firebase PNV integration (`16.14`), remaining `catch {}` / `except: pass` / `console.log` / `print` cleanups (`6.1`, `6.2`, `12.1`, `12.2`), and live-infra items (`1.7`, `14.8`, `21.2`).

---

## Summary Counts

| Category | Issues Logged |
| :--- | :--- |
| 1. Security, Secrets & Infisical Policy (ADR 0003) | 7 |
| 2. Broken Scripts, Stale Repo-Rename Paths & E2E Drift | 11 |
| 3. Docker, Compose, Ports & Infrastructure | 10 |
| 4. Workspace Tooling, `tsconfig`, Dependencies & Root Scripts | 8 |
| 5. Incomplete / Stub / Hybrid Product Implementations | 5 |
| 6. Code Quality & Static Smells (Empty Catches, Localhost URLs, Suppressions) | 7 |
| 7. Test Coverage Gaps | 2 |
| 8. Documentation & Registry Drift | 6 |
| 9. Deep Security & Auth Boundary Scan (Pass 2) | 3 |
| 10. Dead Code, Duplication & Orphan Files (Pass 2) | 5 |
| 11. Database, Migrations & Data Integrity (Pass 2) | 3 |
| 12. Frontend & Backend Hygiene (Pass 2) | 3 |
| 13. Container, Nginx & CI/CD Hardening (Pass 2) | 3 |
| 14. Phase 1A Line-by-Line: `WorkSpace/{utils,api-shield,api-contracts}` | 10 |
| 15. Phase 1B Line-by-Line: `WorkSpace/auth-client` | 7 |
| 16. Phase 1C Line-by-Line: `WorkSpace/{auth-functions,user-auth-zolexora,user-auth-firebase}` | 15 |
| 17. Phase 2 Line-by-Line: `Applications/{Authguard,Myaccount,Admincore}` | 77 |
| 18. Phase 3 Line-by-Line: `Applications/FleetCores` (Zolexora FleetCores) | 3 |
| 19. Phase 4 Line-by-Line: `Applications/ShopCraft` (Zolexora Shop) | 3 |
| 20. Phase 5 Line-by-Line: `Applications/CleanWave` (The Textile Care) | 4 |
| 21. Phase 6 Line-by-Line: `Applications/{POSLedger,ERPengine}` | 3 |
| 22. Phase 7 Line-by-Line: `Applications/{Shreemati,CoreOrbit}` | 6 |
| 23. Phase 8 Line-by-Line: `Applications/{RentoEasy,LaunchPad}` | 6 |
| 24. Phase 9 Line-by-Line: `Applications/{Maunguard,MoneyCore,Engagehub,Postcread}` | 6 |
| 25. Phase 10 Line-by-Line: `CmdHelper/`, `SystemOps/`, `.github/` | 3 |

---

## 1. Security, Secrets & Infisical Policy (ADR 0003)

### 1.1 Hardcoded Fallback Secrets & Wildcard CORS in IronClub Backend (`High`)
- **Location**: `Applications/CoreOrbit/services/backend/app/core/config.py:11-36`, `Applications/CoreOrbit/services/backend/app/main.py:38`
- **Issue**:
  - `SECRET_KEY` defaults to `"ironclub-super-secret-jwt-key-2026-secure"` (`os.getenv("IRONCLUB_SECRET_KEY", ...)`).
  - `GATE_HARDWARE_API_KEY` defaults to `"ironclub-iot-gate-secret-key-9981"`.
  - `DATABASE_URL` defaults to `"postgresql+asyncpg://ironclub:ironclubpass@localhost:5452/ironclub_db"`.
  - `CORS_ORIGINS` includes `"*"` and `app/main.py:38` sets `allow_origins=["*"]`.
  - Also note env var name mismatch: `compose.yaml` passes `SECRET_KEY=${SECRET_KEY}` while `config.py` reads `IRONCLUB_SECRET_KEY` via `os.getenv(...)` as default.
- **Fix**: Remove all hardcoded secret/password defaults (require from Infisical `/IronClub`), align env var names, and replace `allow_origins=["*"]` with explicit allowlisted origins.

### 1.2 Direct `dotenv/config` Import in `CoreOrbit/orbit` API (`Medium`)
- **Location**: `Applications/CoreOrbit/orbit/services/api/src/index.ts:1`
- **Issue**: `import "dotenv/config"; // only for local dev outside infisical` violates ADR 0003 (Infisical is the only secret source; no `dotenv`).
- **Fix**: Remove `dotenv/config` import and `dotenv` dependency; run via `CmdHelper/setup/with-infisical.sh`.

### 1.3 Shell Scripts Writing or Sourcing `.env` Files (`Medium`)
- **Locations**:
  - `Applications/Shreemati/scripts/setup-azure-resources.sh:188-189,262-267` (writes `.env` and instructs `docker-compose up`)
  - `Applications/Shreemati/scripts/seed-ai-memory.sh:14` (loads `.env`)
  - `Applications/Shreemati/scripts/deploy-azure.sh:23-29,43` (sources `.env`)
  - `CmdHelper/dev/setup-cli-ecosystem.sh:15` (`DOT_ENV="${WORKSPACE_ROOT}/.env"`)
  - `Applications/POSLedger/scripts/menu.sh:35` (menu text references `.env.local`)
  - `CmdHelper/auth/assign-admin.py:67` (help text tells users to set URL in `.env`)
- **Fix**: Migrate these scripts and prompts to Infisical (`with-infisical.sh` / machine identity) and remove `.env` generation/sourcing.

### 1.4 CORS Wildcards (`*` / `origin: true`) Across Backends (`Medium`)
- **Locations**:
  - `Applications/RentoEasy/services/api/src/modules/chat/chat.gateway.ts:14` (`cors: { origin: '*', credentials: true }` — invalid/insecure CORS pairing)
  - `Applications/Maunguard/services/backend/server.js:80` (`res.setHeader("Access-Control-Allow-Origin", "*")`)
  - `Applications/CoreOrbit/services/backend/app/main.py:38` (`allow_origins=["*"]`)
  - `WorkSpace/auth-functions/src/index.ts:16` (`cors({ origin: true })`)
- **Fix**: Replace wildcard origins with explicit environment-configured allowlists.

### 1.5 TLS Certificate Verification Disabled (`rejectUnauthorized: false`) (`Medium`)
- **Locations**:
  - `Applications/LaunchPad/services/backend/src/db.ts:25`
  - `Applications/LaunchPad/apps/client/lib/db.ts:32`
  - `Applications/LaunchPad/apps/dev-team/lib/db.ts:31`
  - `Applications/Maunguard/services/backend/db.js:9`
  - `WorkSpace/user-auth-zolexora/src/index.ts:102`
- **Issue**: Disables PostgreSQL TLS certificate chain verification, exposing DB traffic to MitM on untrusted networks.
- **Fix**: Supply the Supabase/Postgres CA certificate via `ssl.ca` (from Infisical or mounted CA bundle) instead of `rejectUnauthorized: false`.

### 1.6 Secret / Connection String Defaults in Compose Files (`Low–Medium`)
- **Locations**:
  - `Applications/LaunchPad/compose.yaml:40-41,46,75-76,81,115-116,121` (fallback chains for `ZOLEXORA_AUTHENTICATION_DATABASE_URL`, `DATABASE_URL`, and `NEXT_PUBLIC_FIREBASE_API_KEY` fallbacks)
  - `Applications/RentoEasy/compose.yaml:34` (`DATABASE_URL=${DATABASE_URL:-postgresql://postgres:${POSTGRES_PASSWORD}@postgres:5432/rento}`)
- **Fix**: Use `${VAR:?...}` or bare `${VAR}` per ADR 0003 so Compose fails fast if Infisical keys are missing.

### 1.7 Historical `erp.env.keys` Compromise Note (`Tracking`)
- **Location**: `Documents/architecture/adrs/0003-secrets-management-infisical.md:14,33`
- **Issue**: ADR 0003 notes `config/envs/zolexora-erp/erp.env.keys` was previously committed with a `DOTENV_PRIVATE_KEY` and flagged for rotation/history purge. Confirm rotation/scrubbing is complete and close the note if done.

---

## 2. Broken Scripts, Stale Repo-Rename Paths & E2E Drift

Following the top-level directory rename (`apps/` → `Applications/`, `packages/` → `WorkSpace/`, `scripts/` → `CmdHelper/`, `infrastructure/` → `SystemOps/`, `tests/` → `TestRunner/`, `docs/` → `Documents/`), several executable scripts and E2E suites still target old paths and fail when run.

### 2.1 `CmdHelper/dev/scaffold-product-docker.sh` Targets Non-Existent `apps/` & `packages/` (`High`)
- **Location**: `CmdHelper/dev/scaffold-product-docker.sh:35,82,91,157`
- **Issue**:
  - `--check` loops over `apps/platform-core/*/ apps/platform-apps/*/` (prints nothing / empty audit).
  - Scaffolder sets `PRODUCT_DIR="apps/$1"` and emits workflow path trigger `'packages/**'`.
- **Fix**: Update to `Applications/<Product>` and `'WorkSpace/**'`.

### 2.2 `CmdHelper/audits/codebase-audit.sh` Targets Non-Existent Directories (`Medium`)
- **Location**: `CmdHelper/audits/codebase-audit.sh:5,39,42`
- **Issue**: Checks `apps/`, `scripts/`, and `apps/core-platform/* apps/standalone-apps/* apps/zolexora-*`.
- **Fix**: Update to `Applications/`, `WorkSpace/`, `CmdHelper/`, `Documents/`, `TestRunner/`.

### 2.3 `CmdHelper/dev/setup-devcontainer.sh` Maintains Legacy `scripts/.venv` Symlink (`Low`)
- **Location**: `CmdHelper/dev/setup-devcontainer.sh:77-81,226`
- **Issue**: Creates/cleans `scripts/.venv` symlink inside a deleted `scripts/` directory (creating a stray `scripts/` folder at repo root if run).
- **Fix**: Remove the `scripts/.venv` legacy symlink block or point to `CmdHelper/.venv` only if needed.

### 2.4 `TestRunner/e2e/fleetcores/` Contains Stale Pre-Rename Assertions (`High`)
- **Locations**:
  - `TestRunner/e2e/fleetcores/helpers.py:38`
  - `TestRunner/e2e/fleetcores/test_tier1_features.py:150,157,166`
  - `TestRunner/e2e/fleetcores/test_tier2_boundaries.py:40,56,65,79,156,168,198,205,215,227,240`
  - `TestRunner/e2e/fleetcores/test_tier3_combinations.py:176,197` (also asserts removed `NEXT_PUBLIC_FLEETCORES_ADMIN_FIREBASE_API_KEY`)
  - `TestRunner/e2e/fleetcores/test_tier4_workloads.py:47,145,160`
  - `TestRunner/e2e/fleetcores/test_tier5_adversarial.py:490,554`
- **Issue**: Some stale assertions reference the retired `apps/platform-core` layout instead of `Applications/FleetCores/CmdHelper/docker-run.sh` (also noted in `Documents/pending-works.md:15-21`).
- **Fix**: Update paths to `Applications/FleetCores/CmdHelper/docker-run.sh`, update `product-stack.sh` / `infisical --help` checks, exclude `.venv/` PEMs, and remove `NEXT_PUBLIC_FLEETCORES_ADMIN_FIREBASE_API_KEY` assertion.

### 2.5 `CoreOrbit/Dockerfile.vite-app` Has Stale Relative `COPY` & `npm install` (`High`)
- **Location**: `Applications/CoreOrbit/Dockerfile.vite-app:12,23`
- **Issue**: Line 12 runs `COPY packages/ ./packages/` (assumes product root instead of monorepo root context per `docker-product-standards.md`), and line 23 runs `RUN npm install` instead of `pnpm`.
- **Fix**: Rewrite to use repo root context (`COPY Applications/CoreOrbit/...` and `COPY WorkSpace/...`) with `pnpm install --frozen-lockfile`.

### 2.6 `SystemOps/cloud/render.yaml` References Missing Dockerfile (`Medium`)
- **Location**: `SystemOps/cloud/render.yaml:5`
- **Issue**: `dockerfilePath: ./SystemOps/containers/docker/Dockerfile.api-node` does not exist (`SystemOps/containers/docker/` only contains `Dockerfile`, `Dockerfile.api-python`, `Dockerfile.cra`, `Dockerfile.nextjs`).
- **Fix**: Create `Dockerfile.api-node` or point `render.yaml` to the actual service Dockerfile.

### 2.7 `CleanWave/scripts/start-docker.sh` Duplicates `docker-start.sh` & References Non-Existent Services (`Medium`)
- **Location**: `Applications/CleanWave/scripts/start-docker.sh:1-60`
- **Issue**: Coexists alongside standard `Applications/CleanWave/scripts/docker-start.sh`, invokes `docker compose` without `pull` first, and references compose services/profiles (`marketplace-mobile-dev`, `mobile-build-apk`, etc.) absent from `Applications/CleanWave/compose.yaml`.
- **Fix**: Remove or update `start-docker.sh` to avoid drift from `docker-start.sh` / `CmdHelper/docker/product-stack.sh`.

### 2.8 `CoreOrbit` README & `package.json` References Stale Paths (`Low`)
- **Location**: `Applications/CoreOrbit/README.md:45,48,67,74`
- **Issue**: Documents `apps/platform-apps/ironclub` instead of `Applications/CoreOrbit` and shows `backend/` under `apps/` instead of `services/`.

### 2.9 `ERPengine` Git Submodules Uninitialized in Workspace (`Info/Setup`)
- **Locations**: `.gitmodules:1-12`, `Applications/ERPengine/services/frappe/{frappe,erpnext,payments}`
- **Issue**: All 3 submodules show `-` (uninitialized) in `git submodule status`.
- **Fix**: Run `git submodule update --init --recursive` during workspace setup.

### 2.10 `CmdHelper/dev/project-tree.py` Header Table Still Lists Old Directory Names (`Low`)
- **Location**: `CmdHelper/dev/project-tree.py:44-48`
- **Issue**: Generated `Documents/project-tree.md` header still describes `apps/<category>/<product>/`, `packages/`, and `scripts/`.

### 2.11 `Postcread` Undocumented Placeholder (`Low`)
- **Location**: `Applications/Postcread/README.md`
- **Issue**: Exists in `Applications/Postcread/` with 0 code files, no `.infisical.json`, no `compose.yaml`, and is missing from root `README.md`, `Documents/ports.md`, and `.agents/rules/products.md`.

---

## 3. Docker, Compose, Ports & Infrastructure

### 3.1 `LaunchPad/compose.yaml` Defaults Postgres Host Port to `5432` (`Medium`)
- **Location**: `Applications/LaunchPad/compose.yaml:15`
- **Issue**: `- "${POSTGRES_BIND_IP:-127.0.0.1}:${POSTGRES_PORT:-5432}:5432"` violates the rule in `AGENTS.md` and `Documents/ports.md` ("never bind host `5432`").
- **Fix**: Change default fallback to an allocated free offset in the `5433–5451` range (e.g., `5433`) and register it in `Documents/ports.md`.

### 3.2 Hardcoded Host Ports in 6 `compose.yaml` Files (`Medium`)
- **Locations**:
  - `Applications/CleanWave/compose.yaml:142` (`"3080:80"`)
  - `Applications/CoreOrbit/compose.yaml:48,67` (`"4060:4060"`, `"8085:80"`)
  - `Applications/Engagehub/compose.yaml:44` (`"3077:80"`)
  - `Applications/RentoEasy/compose.yaml:143` (`"3076:80"`)
  - `Applications/ShopCraft/compose.yaml:190` (`"3079:80"`)
  - `Applications/Shreemati/compose.yaml:25,165` (`4090:4090`, `3091:80`)
- **Issue**: Violates `.agents/rules/docker-product-standards.md` §2.4 & §5 (`${<PRODUCT>_PORT:-<PORT>}:80` env-overridable ports).

### 3.3 `CoreOrbit` Compose Uses Stock `nginx:alpine` & Omits Web Apps (`Medium`)
- **Location**: `Applications/CoreOrbit/compose.yaml:63`, `.github/workflows/ironclub-docker.yml`
- **Issue**: Uses `image: nginx:alpine` with bind mounts instead of a GHCR-built `ghcr.io/zolexora/zolexora-ironclub-nginx:latest` image, and neither `compose.yaml` nor `ironclub-docker.yml` builds/runs `admin-web`, `manager-web`, or `marketing-web`.

### 3.4 Single-Stage Dockerfiles Violating Multi-Stage Standard (`Medium`)
- **Locations**:
  - `Applications/CoreOrbit/services/backend/Dockerfile` (`FROM python:3.12-slim`)
  - `Applications/Maunguard/Dockerfile.api` (`FROM node:22-alpine`)
  - `Applications/POSLedger/services/user-api/Dockerfile` (`FROM python:3.11-slim AS runtime`)
  - `Applications/MoneyCore/Dockerfile.web` (`FROM nginx:alpine`)
- **Issue**: Violates `.agents/rules/docker-product-standards.md` §3 (separate builder and runner stages for lean runtime images).

### 3.5 Dockerfiles Using `npm install` Instead of `pnpm` (`Medium`)
- **Locations**:
  - `Applications/CleanWave/apps/driver-mobile/Dockerfile:19` (`npm install -g eas-cli@latest`)
  - `Applications/CleanWave/apps/marketplace-mobile/Dockerfile:19` (`npm install -g eas-cli@latest`)
  - `Applications/CleanWave/apps/seller-mobile/Dockerfile:19` (`npm install -g eas-cli@latest`)
  - `Applications/CoreOrbit/Dockerfile.vite-app:23` (`RUN npm install`)
  - `Applications/Maunguard/Dockerfile.api:4` (`RUN npm install --omit=dev`)
  - `Applications/Maunguard/Dockerfile.web:4` (`RUN npm install`)
  - `Applications/Shreemati/apps/web/Dockerfile:10` (`RUN npm install --legacy-peer-deps`)
  - `Applications/Shreemati/services/api/Dockerfile:11` (`RUN npm install --silent`)
- **Issue**: Bypasses root `pnpm-lock.yaml` and pnpm workspace resolution.

### 3.6 Unpinned `:latest` Base Images in CleanWave Mobile Dockerfiles (`Low`)
- **Locations**:
  - `Applications/CleanWave/apps/driver-mobile/Dockerfile:17`
  - `Applications/CleanWave/apps/marketplace-mobile/Dockerfile:17`
  - `Applications/CleanWave/apps/seller-mobile/Dockerfile:17`
- **Issue**: `FROM reactnativecommunity/react-native-android:latest AS android-base` can break builds unpredictably.

### 3.7 `CoreOrbit/orbit` Default CORS Origin Collides with `Myaccount` Port `3082` (`Low`)
- **Location**: `Applications/CoreOrbit/orbit/services/api/src/config/env.ts:34`
- **Issue**: Defaults CORS origins to `"http://localhost:3082,http://localhost:3083,http://localhost:3084"`, while `:3082` is registered to `Myaccount` in `Documents/ports.md`.

### 3.8 `.devcontainer/devcontainer.json` `forwardPorts` Out of Sync with `Documents/ports.md` (`Resolved`)
- **Location**: `.devcontainer/devcontainer.json` vs `Documents/ports.md`
- **Issue**: Admincore's `3092` frontend and `4041` API, plus `3091`, `3110`, `8085`, `5452`, `6382`, and `5434` from the host port registry, were not forwarded. Port `3082` was mislabeled as Admincore even though it belongs to MyAccount; PostgreSQL labels also assigned free ports to unrelated products.
- **Resolution**: Added the missing forwards and labels, corrected the MyAccount, AppSuite, and ShopCraft test-database labels, marked free PostgreSQL offsets unassigned, and removed the stale Dev Container warning from `Documents/ports.md`.

### 3.9 Root `node_modules` / `.venv` Not Bootstrapped in Fresh DevContainer (`Info`)
- **Location**: Root `/workspaces/Zolexora_Platform`
- **Issue**: Root `node_modules/.bin` does not exist yet and `.venv/bin` only contains `pip`/`python`, so `pnpm test`, `pnpm typecheck`, and `pytest` cannot execute until `pnpm install` and Python venv setups are run.

### 3.10 `Applications/FleetCores` Mobile Metro Bundlers Need Monorepo Exclusion (`Low`)
- **Location**: `Applications/FleetCores/applications/yatraago-user/metro.config.js`, `yatraago-capt/metro.config.js` (also tracked in `Documents/pending-works.md:23-27`)
- **Issue**: Metro bundler scans `.venv` and unrelated monorepo folders, slowing `expo start`/`expo export`.

---

## 4. Workspace Tooling, `tsconfig`, Dependencies & Root Scripts

### 4.1 Root `package.json` `test` Script Omits Tested Packages & Includes Untested Ones (`Medium`)
- **Location**: `package.json:7`
- **Issue**: `"test": "vitest run WorkSpace/api-shield WorkSpace/auth-functions WorkSpace/user-auth-firebase WorkSpace/user-auth-zolexora"` omits `WorkSpace/auth-client` (9 test files) and `WorkSpace/utils` (4 test files), while targeting `auth-functions` and `user-auth-zolexora` which have 0 test files.

### 4.2 Root `package.json` `build`/`lint`/`typecheck` Filter Missed `Admincore/frontend` (`Resolved`)
- **Location**: `package.json:6,8,9`
- **Issue**: `--filter='./Applications/Admincore*'` only matches depth-2 directory `Applications/Admincore` (which has no `package.json`), missing `@zolexora/admincore-frontend` at `Applications/Admincore/frontend/package.json`.
- **Resolution**: Root scripts now target `./Applications/Admincore/frontend`.

### 4.3 `WorkSpace/auth-client` Missing from Root `tsconfig.json` References (`Low`)
- **Location**: `tsconfig.json:9-22`
- **Issue**: `WorkSpace/auth-client` is omitted from root TypeScript project `references`.

### 4.4 `vitest.workspace.ts` Glob Misses Nested Sub-Apps (`Low`)
- **Location**: `vitest.workspace.ts:3-10`
- **Issue**: Globs cover `Applications/*/*` and `Applications/*/apps/*`, missing 3-level nested packages in `Applications/CoreOrbit/orbit/{apps,packages,services}/*`, `Applications/ShopCraft/apps/*/*`, and `Applications/POSLedger/apps/*/frontend`.

### 4.5 React Version Drift Across 17 Packages vs `pnpm-workspace.yaml` Override (`Low–Medium`)
- **Location**: `pnpm-workspace.yaml:36` (`overrides: react: 19.1.0, react-dom: 19.1.0`) vs package manifests:
  - `18.2.0` in `Applications/CleanWave/apps/{driver-mobile,marketplace-mobile,seller-mobile}/package.json`
  - `18.3.0` / `^18.3.0` / `^18.3.1` in `Applications/CleanWave/apps/{admin-web,marketplace-web,seller-web}`, `Applications/CleanWave/packages/ui`, `Applications/CoreOrbit/apps/{manager-mobile,member-mobile}`, `Applications/RentoEasy/apps/{web-admin,web-owner,web-tenant}`, `Applications/Shreemati/apps/web`
  - `19.0.0` in `Applications/ShopCraft/apps/admin/package.json`
  - `^19.1.0` in `Applications/LaunchPad/apps/{client,dev-team}/package.json`
- **Issue**: Root override forces React `19.1.0` across packages built/typed against React 18 APIs & `@types/react@18` (notably Expo SDK 52 apps).

### 4.6 5 `tsconfig.json` Files Do Not Extend `@zolexora/tsconfig/base.json` (`Low`)
- **Locations**:
  - `Applications/AuthGuard/Myaccount/tsconfig.json`
  - `WorkSpace/api-shield/tsconfig.json`
  - `WorkSpace/auth-functions/tsconfig.json`
  - `WorkSpace/user-auth-firebase/tsconfig.json`
  - `WorkSpace/user-auth-zolexora/tsconfig.json`
- **Issue**: Violates `AGENTS.md` / `Documents/architecture.md` tooling standard.

### 4.7 Missing `typecheck` / `test` Scripts in Shared `WorkSpace/` Packages (`Low`)
- **Locations**:
  - `WorkSpace/api-contracts/package.json` (no `test` script)
  - `WorkSpace/auth-functions/package.json` (no `typecheck` or `test` script)

### 4.8 Root `package.json` `dev:*` Python Scripts Point to Uncreated Local `.venv` Paths (`Info`)
- **Locations**: `package.json:32-33,109,123-124,128` (`Applications/FleetCores/fleet-services/backend/.venv/bin/python`, `Applications/CoreOrbit/services/backend/.venv/bin/python`).
- **Issue**: FleetCores and IronClub lack root `setup:*:api` scripts to create their venvs. Admincore's `dev:admincore:api` now delegates to `scripts/local-start.sh`, which prepares Python 3.12 and installs pinned requirements.

---

## 5. Incomplete / Stub / Hybrid Product Implementations

### 5.1 `CoreOrbit` Contains Two Competing Architectures (`High`)
- **Location**: `Applications/CoreOrbit/` vs `Applications/CoreOrbit/orbit/`
- **Issue**: `CoreOrbit` houses both:
  1. Legacy/demo Python FastAPI (`services/backend`, backed by in-memory `app/services/mock_data.py`!) + 3 Vite web apps + 2 Expo apps.
  2. Newer TypeScript/Fastify sub-monorepo (`Applications/CoreOrbit/orbit/{services/api, apps/business-manager, apps/customer-app, packages/*}`) wired to `@zolexora/auth-client` and `@zolexora/api-contracts`.
- **Fix**: Decide whether `orbit/` replaces `CoreOrbit`'s FastAPI stack or should be split/cleaned up, and eliminate `mock_data.py` in production endpoints.

### 5.2 `MoneyCore` (ClarityFi) Backend & DB Are Skeleton Templates (`Medium`)
- **Locations**:
  - `Applications/MoneyCore/services/api/src/routes/index.ts` (mounts only `/health`)
  - `Applications/MoneyCore/packages/db/src/schema/index.ts` (`export {}` Replit Drizzle template)
  - `Applications/MoneyCore/apps/web/` (contains only `index.html`, `nginx.conf`, `package.json`)
- **Issue**: Business logic exists only in `apps/mobile` (Expo); server API & DB schema are stubs.

### 5.3 `Engagehub` (Zolexora Engage) `packages/db` Schema Is an Empty Template (`Low–Medium`)
- **Location**: `Applications/Engagehub/packages/db/src/schema/index.ts` (`export {}`)
- **Issue**: Drizzle package is an unused Replit template while `apps/web` talks directly to Supabase (`src/lib/Supabase.ts`) and `services/api` handles `WhatsApp.ts`.

### 5.4 `LaunchPad` (AppSuite) Still Uses Legacy Auth Packages Instead of `@zolexora/auth-client` (`Low–Medium`)
- **Locations**: `Applications/LaunchPad/apps/client/package.json`, `Applications/LaunchPad/apps/dev-team/package.json`, `Applications/LaunchPad/services/backend/package.json`
- **Issue**: Uses `@zolexora/user-auth-zolexora` and `@zolexora/user-auth-firebase` instead of the unified `Authguard` / `Myaccount` OAuth2 PKCE SSO (`ADR 0006`).

### 5.5 `CleanWave` Uses Local `packages/auth` Instead of `@zolexora/auth-client` (`Low`)
- **Location**: `Applications/CleanWave/packages/auth/package.json`, `Applications/CleanWave/apps/marketplace-web/package.json`
- **Issue**: Maintains product-local auth package rather than unified `@zolexora/auth-client`.

---

## 6. Code Quality & Static Smells

### 6.1 82 Empty JS/TS `catch {}` Blocks Swallowing Errors (`Medium`)
- **Breakdown** (after resolved Admincore catch):
  - `Applications/POSLedger`: 27 (heavy concentration in `apps/ims-user/frontend/src/pages/{pos-pages,inv-pages,cmd-panal-pages}/`)
  - `WorkSpace/auth-client`: 16
  - `Applications/ShopCraft`: 15
  - `Applications/MoneyCore`: 11
  - `WorkSpace/user-auth-firebase`: 8
  - `Applications/RentoEasy`: 3
  - `Applications/FleetCores`, `Applications/CoreOrbit`: 1 each
- **Fix**: Log/report unexpected failures or annotate intentional fallback catches (e.g., `localStorage` unavailable in SSR).

### 6.2 31 Python `except ...: pass` Silent Exception Handlers (`Medium`)
- **Locations** (sample verified):
  - `Applications/POSLedger/services/user-api/{main.py:419, backup_lock.py:104}`
  - `Applications/FleetCores/fleet-services/backend/app/cli/data_reset.py:56`
  - `Applications/FleetCores/fleet-services/backend/app/modules/fleet/vehicles/service.py:264`
  - `Applications/FleetCores/fleet-services/backend/app/modules/operations/trips/service.py:489`
  - `Applications/FleetCores/fleet-services/backend/app/modules/operations/booking_field_schemas/master_sheet.py:748`
  - `Applications/FleetCores/fleet-services/backend/app/modules/operations/bookings/service.py:652,661,969`
  - `Applications/Admincore/backend/app/{connections.py, services/telemetry.py, services/email.py}` (resolved: malformed records are skipped with safe logging, and unexpected failures are surfaced)
  - `Applications/CleanWave/services/backend/app/services/{pickup.py:315, priority_engine.py:221, driver_assignment.py:106}`
  - `Applications/Shreemati/services/api/backend/{celery_app.py:163, memory/session_store.py:84, memory/compressor.py:258, project_history/store.py:65}`
- **Fix**: Catch specific exceptions and log at `warning`/`debug` level.

### 6.3 Hardcoded `http://localhost:*` URLs in Frontend UIs & Non-Dev Code (`Medium`)
- **Locations**:
  - `Applications/LaunchPad/apps/dev-team/components/dashboard/team-sidebar.tsx:80` (`href="http://localhost:3070"`)
  - `Applications/LaunchPad/apps/dev-team/app/(dashboard)/contracts/[id]/page.tsx:88` (`href={\`http://localhost:3070/api/contracts/${contract.id}/document\`}`)
  - `Applications/CoreOrbit/apps/admin-web/src/App.tsx:247,251` (`http://localhost:3042`, `http://localhost:3043`)
  - `Applications/CoreOrbit/apps/marketing-web/src/App.tsx:424-425` (`http://localhost:3040`, `http://localhost:3042`)
  - `Applications/CoreOrbit/apps/manager-web/src/App.tsx:271` (`http://localhost:3040`)
  - `Applications/AuthGuard/Myaccount/src/lib/env.ts:28` (fallback `'http://localhost:3081'`)
  - `Applications/CleanWave/packages/config/src/constants.ts:1` (`DEFAULT_API_BASE_URL = 'http://localhost:4010'`)
- **Fix**: Use relative paths (`/api/...`) or environment-injected portal URLs (`NEXT_PUBLIC_*` / `VITE_*`) so production deployments do not link to `localhost`.

### 6.4 Duplicate CORS Origin Entries in `RentoEasy` (`Low`)
- **Location**: `Applications/RentoEasy/services/api/src/main.ts:15-28`
- **Issue**: `http://localhost:3000..3003` and `http://127.0.0.1:3000..3003` are each listed twice consecutively.

### 6.5 Dynamic SQL Table/Column String Interpolation Audit (`Low / Review`)
- **Locations**:
  - `Applications/POSLedger/services/user-api/main.py:204,1137` (`f"UPDATE products SET {', '.join(clauses)} ..."`, `f"SELECT * FROM selling_point_sales WHERE org_id = ? AND {date_cond};"`)
  - `Applications/ShopCraft/services/marketplace-api/catalog/store.py:309`, `shipping/store.py:114,187`
- **Note**: Values use parameterized placeholders (`?` / `$1`), and clause lists come from code, but keeping explicit column allowlists/static queries reduces future SQLi surface.

### 6.6 TypeScript `@ts-ignore` Suppressions (`Low`)
- **Location**: `WorkSpace/user-auth-firebase/src/web.ts:35,37,67` (`window.__ENV__` access).
- **Fix**: Declare `interface Window { __ENV__?: Record<string, string>; }` and remove `@ts-ignore`.

### 6.7 Typo in POSLedger Frontend Folder Name (`Low`)
- **Location**: `Applications/POSLedger/apps/ims-user/frontend/src/pages/cmd-panal-pages/`
- **Issue**: Directory named `cmd-panal-pages` (misspelling of `panel`).

---

## 7. Test Coverage Gaps

### 7.1 Zero Automated Test Files in 5 Active Apps & 3 Shared Packages (`High`)
- **Applications with 0 test files**:
  - `Applications/RentoEasy` (108 source files)
  - `Applications/LaunchPad` (90 source files)
  - `Applications/MoneyCore` (61 source files)
  - `Applications/Engagehub` (50 source files)
  - `Applications/AuthGuard/Myaccount` (12 source files — central SSO portal!)
- **WorkSpace packages with 0 test files**:
  - `WorkSpace/api-contracts` (2 source files)
  - `WorkSpace/auth-functions` (2 source files)
  - `WorkSpace/user-auth-zolexora` (11 source files)
- **Minimal coverage (1 test file each)**:
  - `Applications/CoreOrbit` (78 source files, 1 test file)
  - `Applications/Maunguard` (119 source files, 1 test file)

### 7.2 Unverified Pending FleetCores Product Features (`Tracking`)
- **Location**: `Documents/pending-works.md:29-34`
- **Issue**: Rider receipts, Captain (`yatraago-capt`) Earnings/Payouts view, and Corporate settlement wiring (`POST /api/v1/payables/{id}/settle`) remain pending.

---

## 8. Documentation & Registry Drift

### 8.1 Core Governance Docs Still Reference Pre-Rename Paths (`Medium`)
- **Locations**:
  - `AGENTS.md:12,35` (`apps/platform-core/...`, `scripts/`)
  - `README.md:22,65,72` (`packages/*`, `apps/README.md`, `apps/<category>/<product>/`)
  - `.agents/rules/products.md:3,30` (`apps/<category>/<product>/`, `packages/...`, broken link to `apps/README.md`)
  - `.agents/rules/docker-product-standards.md:9,86,136-153` (`apps/<category>/<product>/`, `scripts/docker-start.sh`, `packages/**`)
  - `.agents/rules/antigravity.md:6` (`bash scripts/...`)
  - `Documents/architecture.md:7-64` (`apps/`, `packages/`, `infrastructure/`, `scripts/`, `tests/e2e/`)
  - `Documents/architecture/adrs/{0003,0004,0006}*.md` (`scripts/setup/`, `apps/zolexora-auth-service`, `apps/myaccount`, `scripts/db/`)
  - `Documents/pending-works.md:9,15-18` (retired `apps/myaccount`, `tests/e2e/fleetcores/`, and `scripts/docker/product-stack.sh` paths)

### 8.2 `Documents/ports.md` Contains Stale Paths & Missing Entries (`Low`)
- **Location**: `Documents/ports.md:15-30`
- **Issue**: `Defined in` column uses old `apps/platform-*` paths instead of `Applications/*`, and omits `Postcread` (if/when assigned) and `CoreOrbit/orbit` dev ports (`4082`, `3083–3084`).

### 8.3 `Documents/secrets.md` Missing 3 Active Product Entries (`Medium`)
- **Location**: `Documents/secrets.md`
- **Issue**: Missing documentation sections for:
  - `CoreOrbit` (`/IronClub`)
  - `Engagehub` (`/Zolexora_Engage`)
  - `Myaccount` (shares `188824cd /` with `Authguard`)
  - Also line 8 still references `CmdHelper/setup/with-infisical.sh`.

### 8.4 `CmdHelper/README.md` Mixed Old/New Path References (`Low`)
- **Location**: `CmdHelper/README.md:10,42,55`
- **Issue**: References `scripts/` and `apps/<category>/<product>/scripts/` in prose while table links point to `Applications/*`.

### 8.5 `Documents/architecture/infrastructure/05` & `07` Contain Superseded/Old Path Examples (`Low`)
- **Locations**: `Documents/architecture/infrastructure/05-database-cluster-strategy.md:95,288-290`, `07-implementation-plan.md:22,83`
- **Issue**: References `scripts/db/migrate-schemas.sql`, `apps/platform-core/.../.env`, and `scripts/email/backup_logs.py`.

### 8.6 `WorkSpace/user-auth-zolexora/README.md` Shows `.env` Example Block (`Low`)
- **Location**: `WorkSpace/user-auth-zolexora/README.md:9-14`
- **Issue**: Uses `.env`-styled example snippet without mentioning Infisical (`with-infisical.sh`).

---

## 9. Deep Security & Auth Boundary Scan (Pass 2)

### 9.1 Non-Cryptographic `Math.random()` Used for OTP Generation (`High`)
- **Location**: `Applications/RentoEasy/services/api/src/modules/auth/auth.service.ts:231-233`
- **Issue**: `generateOTP()` computes `String(Math.floor(Math.random() * 900000) + 100000)` using `Math.random()`, which is not cryptographically secure.
- **Fix**: Replace with `crypto.randomInt(100000, 1000000)`.

### 9.2 No-Op `sanitizeUser()` Method in `RentoEasy` Auth Service (`High`)
- **Location**: `Applications/RentoEasy/services/api/src/modules/auth/auth.service.ts:243-245`
- **Issue**: `private sanitizeUser(user: User) { const { ...safe } = user; return safe }` performs a full shallow copy without stripping sensitive fields.
- **Fix**: Explicitly omit sensitive columns (or return an explicit allowlisted DTO).

### 9.3 Non-Cryptographic `Math.random()` in `WorkSpace/auth-functions` & `WorkSpace/utils` (`Low–Medium`)
- **Locations**:
  - `WorkSpace/auth-functions/src/index.ts:20-25` (`generateZolexoraId()` uses `Math.random()` instead of `crypto.randomBytes`)
  - `WorkSpace/utils/src/zolexora-id.ts:46` (`Math.floor(Math.random() * 256)` fallback)
- **Fix**: Use Node `crypto.randomBytes` / Web Crypto `crypto.getRandomValues` unconditionally in `auth-functions`, and reuse `@zolexora/utils` instead of duplicating `generateZolexoraId`.

---

## 10. Dead Code, Duplication & Orphan Files (Pass 2)

### 10.1 17+ Files Copy-Pasted 3× Across FleetCores Mobile Apps (`Medium`)
- **Locations**: `Applications/FleetCores/applications/{fleet-corporate,yatraago-capt,yatraago-user}/src/`
- **Issue**: Identical copies exist across all 3 Expo apps for `src/types/fleetcores.ts`, `src/services/dutiesService.ts`, `src/lib/{useOpsWebSocket,theme,storage,config,authApi,api}.ts`, `src/components/{TurnstileWebView,StatusBadge,OpsToastBanner,OfflineBanner,MilestoneTracker,Input,ErrorBoundary,Card,Button}.tsx`, and `metro.config.js` (violates `Documents/architecture.md` shared-package rule).
- **Fix**: Extract shared FleetCores mobile code into `Applications/FleetCores/packages/`.

### 10.2 Duplicated `metro.config.js` & `app.config.js` Across ShopCraft & MoneyCore (`Low`)
- **Locations**:
  - `Applications/ShopCraft/apps/mobile/{zolexora-seller,mahila-madel,zolexora-shop}/metro.config.js` and `Applications/MoneyCore/apps/mobile/metro.config.js` (4 identical copies)
  - `Applications/ShopCraft/apps/mobile/{zolexora-seller,mahila-madel,zolexora-shop}/app.config.js` (3 identical copies)

### 10.3 Duplicated `generateZolexoraId()` Implementation (`Low`)
- **Location**: `WorkSpace/auth-functions/src/index.ts:20-25` vs `WorkSpace/utils/src/zolexora-id.ts`
- **Issue**: Reimplements ID generation locally instead of importing `@zolexora/utils`.

### 10.4 Archived SQL Script Retained in `CmdHelper/db/` (`Low`)
- **Location**: `CmdHelper/db/auth-service-upgrade-users.ARCHIVED.sql`
- **Issue**: Archived migration script kept in active `CmdHelper/db/` directory.

### 10.5 Unused Archive Exclusions JSON Copied into the Admincore Image (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/archive_exclusions.json`
- **Issue**: The file duplicated the default table pin already defined in telemetry code, but runtime reads and writes pins only under `ADMIN_DATA_DIR`; the Dockerfile copied the unused file into the image.
- **Resolution**: Removed the duplicate artifact. Runtime defaults and persisted pins continue to use the data directory.

---

## 11. Database, Migrations & Data Integrity (Pass 2)

### 11.1 Multiple Alembic Heads in `ShopCraft` Legacy `migrations/versions/` (`Medium`)
- **Location**: `Applications/ShopCraft/services/marketplace-api/migrations/versions/`
- **Issue**: Contains 2 divergent Alembic heads (`0001_oracle_foundation` and `0004_seller_orgs_and_grants`) alongside the active `migrations/postgresql_versions/` chain (`0026_drop_reels_coins_subscriptions`).
- **Fix**: Retire/archive or merge the legacy `migrations/versions/` branch if `postgresql_versions/` is now canonical.

### 11.2 SQLite `PRAGMA foreign_keys` Not Enabled in `POSLedger` (`Medium`)
- **Location**: `Applications/POSLedger/services/user-api/database.py`
- **Issue**: No `PRAGMA foreign_keys = ON` is executed on `aiosqlite` connections, leaving SQLite foreign-key constraints unenforced at runtime.

### 11.3 Duplicate SQL Migrations Between `SystemOps/database` and `SystemOps/supabase` (`Low`)
- **Locations**: `SystemOps/database/migrations/` vs `SystemOps/supabase/migrations/`
- **Issue**: Both directories contain identical copies of `001_auth_migration.sql`, `002_migrate_legacy_zx_ids_to_handles.sql`, `20260530151849_init_schema.sql`, and `202609100001_phase1_foundation.sql`.
- **Fix**: Keep one canonical source or symlink/document which directory is authoritative.

---

## 12. Frontend & Backend Hygiene (Pass 2)

### 12.1 `console.log()` Used in Production Backend Services (`Low`)
- **Locations**: `Applications/RentoEasy/services/api/src/` (34 occurrences), `Applications/LaunchPad/services/backend/src/` (2), `Applications/Maunguard/services/backend/` (2).
- **Fix**: Replace with structured loggers (`Logger` in NestJS, `pino`/structured logger in Node).

### 12.2 `print()` Used in Python Backend Services (`Low`)
- **Locations**: `Applications/FleetCores/fleet-services/backend/app/` (11 occurrences), `Applications/CleanWave/services/backend/app/` (2), `Applications/POSLedger/services/user-api/` (1), `Applications/Shreemati/services/api/backend/` (1).
- **Fix**: Replace with `logging.getLogger(...)`.

### 12.3 `eslint-disable` Suppressions (`Low`)
- **Locations**: `Applications/CleanWave` (4), `Applications/FleetCores` (1), `Applications/Shreemati` (1).

---

## 13. Container, Nginx & CI/CD Hardening (Pass 2)

### 13.1 21 Non-Nginx Dockerfiles Run as `root` (Missing `USER` Directive) (`Medium`)
- **Locations**:
  - `Applications/CleanWave/{Dockerfile.web,apps/driver-mobile/Dockerfile,apps/marketplace-mobile/Dockerfile,apps/seller-mobile/Dockerfile}`
  - `Applications/CoreOrbit/{Dockerfile.vite-app,services/backend/Dockerfile}`
  - `Applications/Engagehub/{Dockerfile.api,Dockerfile.web}`
  - `Applications/FleetCores/Dockerfile.web`
  - `Applications/LaunchPad/{Dockerfile.backend,Dockerfile.client,Dockerfile.devteam}`
  - `Applications/Maunguard/{Dockerfile.api,Dockerfile.web}`
  - `Applications/MoneyCore/{Dockerfile.api,Dockerfile.web}`
  - `Applications/AuthGuard/Myaccount/Dockerfile`
  - `Applications/POSLedger/apps/ims-user/frontend/Dockerfile`
  - `Applications/RentoEasy/{Dockerfile.api,Dockerfile.web}`
  - `Applications/Shreemati/apps/web/Dockerfile`
- **Fix**: Add a non-root `USER` in the final runner stage.

### 13.2 Missing `server_tokens off` and `X-Content-Type-Options` in Nginx Configs (`Low`)
- **Missing `server_tokens off` (`nginx.conf`)**: `CleanWave`, `CoreOrbit`, `Engagehub`, `Maunguard`, `Myaccount`, `RentoEasy`, `ShopCraft`, `Shreemati`.
- **Missing `X-Content-Type-Options` (`nginx-conf.d/default.conf`)**: `CleanWave`, `Engagehub`, `FleetCores`, `Maunguard`, `RentoEasy`, `ShopCraft`, `Shreemati`. Admincore is resolved.

### 13.3 All 38 GitHub Actions Workflows Lack `concurrency:` Groups (`Low`)
- **Location**: `.github/workflows/*.yml` (38/38 workflows)
- **Issue**: Rapid pushes to `main` or PRs do not cancel superseded workflow runs, increasing CI queue/minute usage.
- **Fix**: Add `concurrency: { group: "${{ github.workflow }}-${{ github.ref }}", cancel-in-progress: true }` (with `cancel-in-progress: false` for release/deploy jobs).

---

## 14. Phase 1A Line-by-Line: `WorkSpace/{utils,api-shield,api-contracts}`

### 14.1 `WorkSpace/utils/src/validation.ts` Uses Node-Only `Buffer.byteLength` (`Medium`)
- **Location**: `WorkSpace/utils/src/validation.ts:47,60`
- **Issue**: `validatePassword` and `isValidPassword` call `Buffer.byteLength(password, "utf8")` unconditionally. Since `@zolexora/utils` is imported by browser/edge/mobile packages (`@zolexora/auth-client`, `Myaccount`), calling password validation in non-Node runtimes throws `ReferenceError: Buffer is not defined`.
- **Fix**: Use `new TextEncoder().encode(password).length`.

### 14.2 `WorkSpace/utils/src/crypto.ts` Does Not Validate Numeric Bounds on Parsed Hash Params (`Low`)
- **Location**: `WorkSpace/utils/src/crypto.ts:214-216,296-305`
- **Issue**: `Number(nStr)` / `Number(v.trim())` in `verifyPasswordScrypt` and `parseArgon2idHash` do not check `Number.isFinite` / positive integer bounds before passing to `scryptAsync` / `argon2Async` (relying on downstream runtime exception catch).

### 14.3 `WorkSpace/utils/src/zolexora-id.ts` Skips Reserved-Handle Check & Has Modulo Bias (`Low`)
- **Location**: `WorkSpace/utils/src/zolexora-id.ts:56-72`
- **Issue**: `formatZolexoraHandle()` and `normalizeZolexoraId()` do not reject `isReservedZolexoraHandle()` handles (`admin@zolexora.com`, `root@zolexora.com`). `generateZolexoraHandle()` (`bytes[i]! % 10`) has slight modulo bias (`256 % 10 = 6`).

### 14.4 `WorkSpace/api-shield/src/proxy.ts` Leaks Upstream Origin on 502 (`Medium`)
- **Location**: `WorkSpace/api-shield/src/proxy.ts:106-116`
- **Issue**: On upstream connection failure, the `502 Bad Gateway` JSON response includes `target: targetUrl.origin`, exposing internal origin hosts/ports to external callers.

### 14.5 `WorkSpace/api-shield/src/rate-limiter.ts` Allows Client IP Spoofing & Division by Zero (`High`)
- **Location**: `WorkSpace/api-shield/src/rate-limiter.ts:38-56,95,145`
- **Issue**: `extractClientIp` falls back to trusting `X-Forwarded-For` and `X-Real-IP` when `cf-connecting-ip` is missing, enabling rate-limit bypass via header spoofing. Also `parseInt(env.RATE_LIMIT_WINDOW_SECONDS || '60', 10)` has no `> 0` / `isFinite` guard (0 or invalid value produces `NaN` in `nowSeconds % windowSeconds`).

### 14.6 `WorkSpace/api-shield/src/threat-filter.ts` Blocks Valid Query URLs Containing `//` (`Medium`)
- **Location**: `WorkSpace/api-shield/src/threat-filter.ts:33,69-72`
- **Issue**: `TRAVERSAL_PATTERNS` includes `/\/{2,}/` and tests it against `${url.pathname}${url.search}`, causing any query parameter with `https://` (e.g., OAuth `redirect_uri=https://...`) to be rejected with `400 Bad Request`.

### 14.7 `WorkSpace/api-shield/src/proxy.ts` Uses Loose Substring Host Matching (`Low`)
- **Location**: `WorkSpace/api-shield/src/proxy.ts:29-37`
- **Issue**: `hostname.includes('admin.')` matches any hostname containing `admin.` as a substring (e.g., `shop-admin.zolexora.com`) rather than checking exact subdomain label prefixes.

### 14.8 `WorkSpace/api-shield/wrangler.jsonc` Contains `127.0.0.1` Origins & Placeholder KV IDs in Production (`High`)
- **Location**: `WorkSpace/api-shield/wrangler.jsonc:20-36`
- **Issue**: Production `vars` point `FLEETCORES_ORIGIN`, `MARKETPLACE_ORIGIN`, `ADMIN_ORIGIN`, and `DEFAULT_ORIGIN` to `http://127.0.0.1:*` (with `4000`/`4030` instead of `4041`/`4031`), and `kv_namespaces` uses placeholder `"rate_limit_kv_prod"` / `"rate_limit_kv_preview"`.

### 14.9 `WorkSpace/api-contracts/src/auth.ts` Has Status Enum Drift & Pre-ADR-0006 Schema (`Low`)
- **Location**: `WorkSpace/api-contracts/src/auth.ts:44,145`
- **Issue**: `AuthenticatedUser.status` allows `'active' | 'suspended' | 'pending'` while `UserProfileDocument.status` only allows `'active' | 'suspended'`; contracts do not yet model ADR 0006 `zolexora_accounts` / `account_type`.

### 14.10 `WorkSpace/api-shield/src/index.ts` & `proxy.ts` Default Ports Mismatch `Documents/ports.md` (`Low`)
- **Location**: `WorkSpace/api-shield/src/proxy.ts:19-40`
- **Issue**: Hardcoded fallback ports (`4000` for Admin, `4030` for FleetCores) differ from `Documents/ports.md` (`4041` for Admincore, `4031` for FleetCores).

---

## 15. Phase 1B Line-by-Line: `WorkSpace/auth-client`

### 15.1 `completeOAuthSignIn` Skips State Verification When `opts.state` Is Empty (`High`)
- **Location**: `WorkSpace/auth-client/src/oauth/index.ts:132-138`
- **Issue**: `if (opts.state && parsed.state !== opts.state)` silently skips OAuth2 PKCE `state` verification if `opts.state` is `null`, `undefined`, or `""`, weakening CSRF protection on callback pages. Also `JSON.parse(raw)` is unguarded and `PKCE_STORAGE_KEY` is not cleared on state mismatch.
- **Fix**: Require `if (!opts.state || parsed.state !== opts.state)` and clear `PKCE_STORAGE_KEY` in a `finally`/failure path.

### 15.2 `TokenManager.setToken()` Fails to Decode Base64URL JWT Payloads in Browsers (`Medium`)
- **Location**: `WorkSpace/auth-client/src/client/token-manager.ts:18-28`
- **Issue**: Calls `atob(parts[1]!)` directly without converting Base64URL (`-`, `_`) to Base64 (`+`, `/`). In browsers, `atob()` throws on `-` or `_`, silently setting `this.expiresAt = null` and disabling `isExpired()` checks.
- **Fix**: Normalize `parts[1].replace(/-/g, "+").replace(/_/g, "/")` (matching `provider.tsx:78`).

### 15.3 `SingleFlightRefreshMutex` 60-Second `lastRefreshedToken` Reuse Window Too Broad (`Low–Medium`)
- **Location**: `WorkSpace/auth-client/src/client/mutex.ts:25-32`
- **Issue**: Reuses `lastRefreshedToken` for up to `60000` ms whenever `usedToken !== lastRefreshedToken`, which can return a stale/revoked token if a new 401 happens within 60 seconds rather than only coalescing concurrent in-flight requests.

### 15.4 `createZolexoraFetch` 401 Retry Does Not Guard One-Shot Stream Bodies (`Low`)
- **Location**: `WorkSpace/auth-client/src/client/fetch.ts:98-117`
- **Issue**: Retrying `fetchFn(url, { ...standardInit, headers })` after a 401 will fail if `standardInit.body` is a consumed `ReadableStream`.

### 15.5 Legacy Removed ADR 0006 Endpoints Still Exposed in `auth-client` (`Medium`)
- **Locations**:
  - `WorkSpace/auth-client/src/react/provider.tsx:340-419` (`orgSignIn` -> `/api/v1/auth/employee/login`)
  - `WorkSpace/auth-client/src/business-session/index.ts:208-242` (`openBusinessSession` -> `/api/v1/auth/org-session`, `employeeSignIn` -> `/api/v1/auth/employee/login`, `employeeVerifyMfa` -> `/api/v1/auth/employee/mfa`)
- **Issue**: These endpoints were removed in ADR 0006 (`zolexora_accounts` + OAuth2 PKCE) and will 404 against `Authguard`.

### 15.6 `ZolexoraAuthProvider` Hydration Ignores Fresh `/api/v1/auth/me` Payload (`Low–Medium`)
- **Location**: `WorkSpace/auth-client/src/react/provider.tsx:180-193`
- **Issue**: On mount, `hydrate()` fetches `/api/v1/auth/me` to validate the token, but ignores the response body and re-hydrates `stored.user`, `stored.org`, and `stored.role` from `localStorage`, leaving stale role/profile/permissions until re-login.

### 15.7 `loadTurnstileScript()` Does Not Reset `scriptPromise` on `existingScript` Error (`Low`)
- **Location**: `WorkSpace/auth-client/src/turnstile/loader.ts:26-39`
- **Issue**: Unlike the newly-created script branch (`line 54`), the `existingScript` error listener never resets `scriptPromise = null`, permanently preventing retries after a transient script load failure.

---

## 16. Phase 1C Line-by-Line: `WorkSpace/{auth-functions,user-auth-zolexora,user-auth-firebase}`

### 16.1 `/login/mobile-password` Never Verified the Password (`Critical`, Resolved)
- **Location**: `WorkSpace/auth-functions/src/index.ts`
- **Issue**: The original route issued a custom token after looking up the phone number and active profile, without checking the submitted password.
- **Resolution**: The route now checks the password with Firebase Identity Toolkit using the account's linked email and issues a custom token only after a successful credential response. It fails closed when the account email or Firebase API key is unavailable.

### 16.2 `/registration/pnv/verify` Accepted Unverified PNV Tokens (`Critical`, Resolved)
- **Location**: `WorkSpace/auth-functions/src/index.ts`
- **Issue**: The original check accepted any arbitrary string starting with `pnv_` or at least 32 characters as a valid carrier Phone Number Verification token, allowing unverified phone takeover.
- **Resolution**: The backend now verifies the supplied token as a Firebase Auth ID token and requires its verified `phone_number` claim to exactly match the requested number. Fabricated PNV strings fail verification. The Android PNV client remains a separate tracked feature gap because it currently supplies placeholders and safely falls back to SMS.

### 16.3 `/registration/email/verify-otp` Had a Raceable OTP Attempt Lockout (`High`, Resolved)
- **Location**: `WorkSpace/auth-functions/src/index.ts`
- **Issue**: The original retry cap read and rewrote the counter outside a transaction, so parallel guesses could overwrite increments and avoid the five-attempt lockout.
- **Resolution**: Verification and counter updates now run in a Firestore transaction. Invalid inputs count toward the five-attempt cap, and the active OTP hash is deleted when the cap is reached; a locked-out attempt must request a new code.

### 16.4 Registration Could Bind a Caller-Supplied UID Without Ownership Proof (`High`, Resolved)
- **Location**: `WorkSpace/auth-functions/src/index.ts`, `WorkSpace/user-auth-firebase/native/{android,ios}`
- **Issue**: Google registration trusted a UID from the request body, loaded that user's verified email, and later finalized the attempt as that user. A caller could target a victim UID, verify a phone they control, set a password, and receive a custom token. The prior collision handler also attempted to bind existing Firebase accounts.
- **Resolution**: Google registration now requires a non-revoked Firebase ID token with the `google.com` sign-in provider and a verified email; the server derives UID and email from the token and rejects a mismatched supplied UID. Android and iOS clients send the Firebase token. Email/phone conflicts return `409` instead of binding to an existing account.

### 16.5 `auth-functions` Password Policy Mismatch & Silent Email Failures (`Low–Medium`, Resolved)
- **Location**: `WorkSpace/auth-functions/src/index.ts`
- **Issue**: Password setup allowed fewer than the platform's minimum 12 characters, and email delivery failures were swallowed while returning success.
- **Resolution**: Password setup now enforces a 12-character minimum and 1024-byte maximum. Email sends require a configured sender, and provider rejection, network failure, or unconfirmed delivery returns an error.

### 16.6 `user-auth-zolexora` Email OTP Collision, Cross-User Deletion & Brute Force (`High`, Resolved)
- **Locations**: `WorkSpace/user-auth-zolexora/src/index.ts:128-136,189-197`, `WorkSpace/user-auth-zolexora/schema.sql:13`, `WorkSpace/user-auth-zolexora/src/postgres.ts:109-117`
- **Issue**:
  - OTP hashes shared the token table's global primary key and could collide across users.
  - OTP verification deleted by hash without scoping the operation to the account.
  - No failed-attempt limit existed on `verifyEmailOtp`.
- **Resolution**: OTP hashes now live on the owning user row, replacing the active code on resend. Verification locks that row in a short Postgres transaction, increments failures atomically, invalidates the code after five guesses, and marks the account verified only when the hash matches. Existing databases must apply `WorkSpace/user-auth-zolexora/migrations/001_email_otp.sql` before rollout.

### 16.7 `user-auth-zolexora` Email Template Omitted HTML Escaping (`Low`, Resolved)
- **Location**: `WorkSpace/user-auth-zolexora/src/index.ts:160`
- **Issue**: The original email HTML interpolated the account's Zolexora ID without escaping it.
- **Resolution**: The displayed ID and generated action URL are HTML-escaped before insertion into the template.

### 16.8 `user-auth-zolexora` OTP Modulo Bias & Localhost Rejection (`Low`, Resolved)
- **Location**: `WorkSpace/user-auth-zolexora/src/index.ts:89,112`
- **Issue**: OTP generation used modulo reduction, and the app URL check rejected the loopback IP address in local development.
- **Resolution**: OTPs use `crypto.randomInt`; HTTP is allowed only for `localhost` and `127.0.0.1`.

### 16.9 `user-auth-zolexora` Duplicated Password/Scrypt/Email Logic (`Low`, Resolved)
- **Location**: `WorkSpace/user-auth-zolexora/src/index.ts`
- **Issue**: The module reimplemented email normalization, password validation, and Scrypt hashing locally instead of using `@zolexora/utils`.
- **Resolution**: It now uses the shared normalization, password policy, Scrypt hashing, and verification helpers. A small format guard preserves this package's existing persisted Scrypt parameters.

### 16.10 `user-auth-firebase` Duplicated the Server Registration State Machine (`Medium`, Resolved)
- **Location**: `WorkSpace/user-auth-firebase/src/state-machine.ts`, `WorkSpace/user-auth-firebase/tests/unified-auth-state-machine.test.ts`
- **Issue**: A duplicate server state machine imported Node-only `crypto` inside the browser/React Native package.
- **Resolution**: Removed the unused client copy; its unit test now imports the canonical server implementation directly. The public client entrypoints do not import the server-only state machine.

### 16.11 `user-auth-firebase/src/client.ts` URL Check & Extra `RequestInit` Properties (`Low`, Resolved)
- **Location**: `WorkSpace/user-auth-firebase/src/client.ts`
- **Issue**: `!input.startsWith("http")` skipped `baseUrl` for relative paths starting with `http` (e.g. `http-logs`); custom auth options were spread onto `fetch` `RequestInit`.
- **Resolution**: The client now recognizes absolute HTTP(S) URLs by scheme and strips its custom options before passing the remaining request settings to `fetch`.

### 16.12 `auth-functions` Zolexora ID Generation (`Low`, Resolved)
- **Location**: `WorkSpace/auth-functions/src/index.ts`
- **Issue**: The original generator used non-cryptographic randomness. The suggested `@zolexora/utils` handle format does not match the canonical `ZX-XXXX-XXXX-XXXX` ID documented for Firebase profiles.
- **Resolution**: The generator now uses `crypto.randomInt` for each character and preserves the documented canonical profile ID format.

### 16.13 Registration OTP Was Printed to Function Logs Without a Mail Provider (`High`, `Resolved`)
- **Location**: `WorkSpace/auth-functions/src/index.ts`
- **Issue**: When Resend was unconfigured, the function logged the recipient's six-digit OTP and returned success, allowing anyone with log access to bypass email verification.
- **Resolution**: The function no longer logs OTPs or reports a send when delivery is unavailable. It supports the `authguard`-scoped Admincore route, requires a complete central pair or a complete direct Resend pair, and returns `503` before creating an OTP when configuration is missing. Runtime product-key provisioning remains required before centralized delivery is usable.

### 16.14 Android Firebase PNV Client Uses Placeholder Tokens (`Medium`)
- **Location**: `WorkSpace/user-auth-firebase/native/android/src/main/java/com/zolexora/auth/FirebasePnvManager.kt`
- **Issue**: The test and production branches return fabricated strings instead of invoking the Firebase Phone Number Verification SDK. The trusted backend rejects these values, so this path always falls back to Firebase SMS OTP; it does not perform carrier-backed verification.
- **Fix**: Integrate the Firebase PNV Android flow and verify its signed, project-scoped token on the backend with replay protection, or remove the PNV option until that integration is ready.

### 16.15 Native Clients Read `attemptId` at the Wrong Response Level (`Medium`, Resolved)
- **Location**: `WorkSpace/user-auth-firebase/native/{android,ios}`
- **Issue**: Registration start returns `data.attemptId`, but both native clients looked for a root-level `attemptId`, leaving Google signup with an empty registration identifier.
- **Resolution**: Android and iOS now read and validate `data.attemptId` before entering the pending-verification state.

---

## 17. Phase 2 Line-by-Line: `Applications/{Authguard,Myaccount,Admincore}`

### 17.1 Unvalidated `return_to` Query Param Allows `javascript:` XSS & Open Redirect in `Myaccount` (`Resolved`)
- **Location**: `Applications/AuthGuard/Myaccount/src/pages/AuthPage.tsx`, `src/components/AccountShell.tsx`
- **Issue**: The sign-in back link and authenticated account shell could bind attacker-controlled `return_to` values directly to an anchor `href`, enabling script-scheme execution or an external redirect.
- **Resolution**: Both surfaces use a shared validator that allows same-origin single-slash paths and HTTP(S) URLs only on approved Zolexora/localhost hosts, rejecting protocol-relative and external destinations.

### 17.2 `Admincore` CORS Middleware Missing `allow_credentials` & `PATCH` Method (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/main.py:45-51`
- **Resolution**: Explicit origins enable credentialed CORS for GET/POST/PUT/PATCH/DELETE/OPTIONS; wildcard origins fail at startup.

### 17.3 Mail Gateway Fails Over After Ambiguous Provider Outcomes (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/services/email.py`
- **Issue**: Timeouts, malformed success responses, and server errors were treated as definite failures, so the same email could be sent through another provider after the first provider had accepted it.
- **Resolution**: Definite rejections and connection-establishment failures may fail over. A timeout after submission, HTTP 408/5xx, or malformed success response is recorded as `unknown`, consumes quota conservatively, and stops failover with instructions to check provider activity before retrying.

### 17.4 Existing Admincore Data Directories Could Keep Broad Permissions (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/connections.py`, `Applications/Admincore/backend/Dockerfile`, and `Applications/Admincore/scripts/local-start.sh`
- **Issue**: `mkdir(..., mode=0o700, exist_ok=True)` does not tighten permissions on an existing local directory or mounted volume, which stores Admincore connection metadata and operational logs.
- **Resolution**: The shared data-directory helper enforces mode `0700`; local startup and the container image also create the directory with restrictive permissions.

### 17.5 Resend Webhook Size Limit Was Checked After Buffering (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/routers/email.py`
- **Issue**: Requests without a `Content-Length` header were fully buffered before the 1 MB limit was checked.
- **Resolution**: The handler now counts streamed bytes and stops as soon as the limit is exceeded; the gateway also keeps its matching request-size limit.

### 17.6 Email Log Viewer Did Not Apply Background Refreshes (`Resolved`)
- **Location**: `Applications/Admincore/frontend/src/components/EmailLogViewer.tsx`
- **Issue**: The parent refreshed email logs, but the viewer retained only its initial props and could show stale results.
- **Resolution**: The viewer syncs refreshed props while on its unfiltered first page and preserves filtered or paginated results.

### 17.7 Account Latency Column Was Never Populated (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/services/accounts.py` and `Applications/Admincore/frontend/src/components/AccountTable.tsx`
- **Issue**: Account rows exposed a latency column but the API never probed providers or populated it, and provider failures remained labeled `ACTIVE`.
- **Resolution**: Account list and sync responses now reuse provider probes, report latency, classify failed probes as `DEGRADED`, and show safe failure details. Explicit draining and missing-key states retain precedence.

### 17.8 Verification Detail Proxy Could Expose Full Financial Identifiers (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/routers/identity.py`
- **Issue**: AuthGuard's platform-admin detail response includes decrypted verification and payout values. Forwarding that response unchanged exposed full identifiers in the Admincore browser.
- **Resolution**: The proxy now masks sensitive identifiers recursively, including PAN, GSTIN, Aadhaar, bank-account, IFSC, card, IBAN, tax, and UPI values, while retaining last-four fields; verification responses are marked `private, no-store`.

### 17.9 Capacity UI Referenced a Stale Infisical Secret Path (`Resolved`)
- **Location**: `Applications/Admincore/frontend/src/components/HotTableTable.tsx`
- **Issue**: The empty state instructed operators to configure `/shared/database-pool/SUPABASE_*_URL`, which did not match Admincore's configured Infisical scope or its connection key-reference model.
- **Resolution**: The guidance now explains that the Supabase connection's optional PostgreSQL URL key is configured in Infisical and that Admincore stores only its key name.

### 17.10 Admincore Fleet Probes Used Stale Local Ports (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/services/telemetry.py`
- **Issue**: Local fleet telemetry probed the old host backend port `8000`, a frontend port that is not used by the local start helper, and Docker-only service names. A healthy local Admincore instance could therefore appear degraded.
- **Resolution**: Local mode now probes ports `3095` and `4041`; Docker mode uses Admincore's Compose service names and container ports.

### 17.11 Concurrent Capacity Requests Could Leak Postgres Pools (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/clients.py`
- **Issue**: Concurrent requests could race while creating a pool for the same connection, overwrite one pool in the cache, and leave the overwritten pool open.
- **Resolution**: Postgres pool creation, credential-change replacement, and close now use a shared async lock per process.

### 17.12 Expired Email Quota Reservations Could Free Ambiguous Sends (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/services/email.py`
- **Issue**: A process crash after provider submission but before quota finalization could leave a reservation that was deleted after five minutes, allowing the same daily quota slots to be reused.
- **Resolution**: Expired reservations for the current UTC day now count as accepted usage before they are removed; reservations from prior days are discarded with the daily reset.

### 17.13 Admincore Fleet View Omitted Product Applications (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/services/telemetry.py`, `Applications/Admincore/compose.yaml`
- **Issue**: The fleet view showed Admincore and manually registered provider connections, but did not report availability for the platform's product entrypoints or shared AuthGuard services.
- **Resolution**: The dashboard probes all published product entrypoints, distinct routed frontends, and backend health routes documented by product Compose checks, plus both AuthGuard services. It shows unfinished Postcread as unconfigured. Optional full health URLs in Admincore's Infisical path support deployments on other hosts. Private workers and credential bindings for other services remain separate capabilities; AuthGuard, RentoEasy, FleetCores, and LaunchPad now have email dispatch client support, pending per-product Infisical provisioning.

### 17.14 Connection Docs Misstated Where Provider Metadata Is Stored (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/routers/connections.py`, `Applications/Admincore/backend/app/services/accounts.py`, `Applications/Admincore/frontend/src/lib/types.ts`
- **Issue**: API comments described connection records as being saved to Infisical, even though Admincore persists key names and connection metadata in its protected data volume and only reads secret values from Infisical.
- **Resolution**: Backend and frontend comments now describe the actual storage boundary.

### 17.15 Fleet Health Probes Buffered Full Responses (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/services/telemetry.py`
- **Issue**: Fleet checks downloaded the entire response body from each application entrypoint just to read its HTTP status, allowing a faulty endpoint to consume unnecessary memory.
- **Resolution**: Health checks now stream and close responses after receiving headers.

### 17.16 Fleet Dashboard Coupled Health and Connection Diagnostics (`Resolved`)
- **Location**: `Applications/Admincore/frontend/src/app/page.tsx`
- **Issue**: `Promise.all` made the whole fleet overview fail when either the product-health endpoint or the Infisical-backed account diagnostics endpoint failed. The 30-second refresh could also overlap a slow previous request.
- **Resolution**: Each result now updates independently, each failure has a separate message, and the page skips a refresh while one is already in flight. Fleet summary cards also count degraded services as degraded/offline instead of hiding them in the unconfigured total.

### 17.17 Provider Probe Cache Lock Covered Network I/O (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/clients.py`
- **Issue**: The shared probe-cache lock was held while provider network checks ran, so one slow provider could make unrelated concurrent requests wait.
- **Resolution**: Cache reads, pruning, and writes now hold the lock briefly; probes run outside it. Simultaneous cold requests may duplicate safe health checks.

### 17.18 Fleet Dashboard Had No Aggregate Product Health Alert (`Resolved`)
- **Location**: `Applications/Admincore/frontend/src/app/page.tsx`
- **Issue**: Degraded product checks appeared in individual cards and counts but did not produce a top-level in-app warning.
- **Resolution**: The overview now summarizes degraded product checks and names the first five affected targets. External notifications remain dependent on a configured destination and delivery policy.

### 17.19 Connection Registry Could Hide Unexpected Errors as Malformed Records (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/connections.py`
- **Issue**: Registry loading caught every exception while constructing a connection, so programming errors could be silently treated like hand-edited invalid records. A valid JSON value with a non-object top level could also fail later with an unhandled attribute error.
- **Resolution**: The registry now rejects a non-object root with a clear `InfisicalError`, validates record shapes explicitly, and catches only Pydantic validation errors for malformed records.

### 17.20 Admin Activity Audit Did Not Identify Identity Actions or Targets (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/main.py`, `Applications/Admincore/backend/app/routers/identity.py`
- **Issue**: The audit recorded only HTTP methods and generic route templates, so verification decisions, permission-catalog actions, and signed-document URL issuance could not be distinguished or tied to their target.
- **Resolution**: Identity mutations now record an allowlisted target path and safe action label. Decision reasons, request bodies, and verification values remain excluded.

### 17.21 Email and Audit Pagination Accepted Unbounded Page Numbers (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/routers/{email.py,auditlog.py}`
- **Issue**: Positive page numbers had no upper bound; an extremely large page could overflow SQLite's signed integer offset parameter and return an internal error.
- **Resolution**: Page numbers are now bounded by the maximum retained records for each log.

### 17.22 Local Launcher Could Leave Next.js Running After Shutdown (`Resolved`)
- **Location**: `Applications/Admincore/scripts/local-start.sh`
- **Issue**: Launching Next.js through `pnpm exec` created nested process groups outside the launcher's tracked group. Ctrl+C stopped the API but could leave the frontend and launcher waiting.
- **Resolution**: The launcher now runs the installed Next.js binary directly from the frontend directory inside its managed process group. Runtime verification confirmed both services stop on Ctrl+C.

### 17.23 PostgreSQL Pool Setup Serialized Unrelated Connections (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/clients.py`
- **Issue**: A single global lock covered pool creation and close operations. A slow or unreachable database could hold it for up to five seconds and delay pool setup for every other connection.
- **Resolution**: Pool creation, credential rotation, and close now serialize per connection ID. The short global lock only manages keyed-lock references and removes idle entries afterward.

### 17.24 Concurrent Registry Mutations Could Restore Deleted Connections (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/connections.py`
- **Issue**: The record file serialized each write, but create/status/delete operations updated the shared cache after separate awaits. A status update racing a delete could therefore write a stale record after the delete and restore it in memory and on disk.
- **Resolution**: Registry reloads and mutations now share a lock across the file write and cache update; connection secret resolution stays outside that critical section.

### 17.25 Fleet Telemetry Referenced Missing `asyncio` and Had Unbounded/Serial Database Work (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/services/telemetry.py`
- **Issue**: `fleet()` called `asyncio.gather` without importing `asyncio`, so the fleet endpoint failed at runtime. App health checks also launched in one unbounded wave, while capacity and table metrics queried databases serially.
- **Resolution**: Imported `asyncio` and bounded fleet probes and database telemetry to eight concurrent operations, allowing telemetry to scale across the registered app suite without overwhelming local resources.

### 17.26 Fleet Refresh Could Exceed the Frontend Request Timeout (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/services/telemetry.py`, `Applications/Admincore/backend/app/clients.py`
- **Issue**: Product, Admincore, and provider probes ran in serial phases; the frontend aborts API requests after 10 seconds. A suite-wide outage or a large connection registry could make a valid fleet refresh time out.
- **Resolution**: Admincore, product, and connection probes now run concurrently. Product endpoint checks are capped at 16 concurrent requests, and provider checks are capped at eight; database telemetry remains capped at eight.

### 17.27 An In-Flight Infisical Read Could Undo a Secret Cache Reload (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/connections.py`
- **Issue**: `reload()` clears the five-minute secret cache, but an older folder read already in flight could complete afterward and repopulate it with stale values. Concurrent cache misses could also race for the same folder.
- **Resolution**: Infisical reads now serialize per folder and recheck the cache after acquiring the lock. Cache invalidation advances a generation; reads started before invalidation retry instead of writing stale values.

### 17.28 PostgreSQL Telemetry Could Wait Indefinitely for a Query (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/services/telemetry.py`, `Applications/Admincore/backend/app/clients.py`
- **Issue**: Pool creation had a connection timeout, but capacity, table metrics, and archive-preview queries had no acquisition or execution deadline. A stalled database could leave those admin requests waiting indefinitely.
- **Resolution**: PostgreSQL pool acquisition and telemetry queries now use a shared three-second deadline; existing error handling reports unreachable telemetry or an unavailable estimate.

### 17.29 Admincore App Shell Set Unused Mount State (`Resolved`)
- **Location**: `Applications/Admincore/frontend/src/components/AppShell.tsx`
- **Issue**: The shell set `mounted` to true after hydration but never read the value, causing an unnecessary state update and render.
- **Resolution**: Removed the unused state and update; sidebar preferences still load after mount.

### 17.30 Email Control Center Had No Per-Product Delivery Health Summary (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/{routers/email.py,services/email.py,schemas/email.py}`, `Applications/Admincore/frontend/src/{app/email/page.tsx,components/EmailStats.tsx}`
- **Issue**: Delivery, bounce, open, and click data existed in email logs, but operators could only see aggregate rates for the latest 20 records and had no product-level summary.
- **Resolution**: Added an authenticated endpoint that aggregates the configured MongoDB mirror by product, with a clearly labeled fallback over locally retained logs. It displays sent/failed/unknown counts, provider-reported recipient outcomes, and delivery/open/click rates.

### 17.31 Database Capacity Refresh Serialized Independent Work and Mongo Stats Had No Deadline (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/services/telemetry.py`, `Applications/Admincore/backend/app/clients.py`
- **Issue**: Capacity metrics completed before table profiling began, increasing response time. MongoDB server selection was bounded, but database stats commands and established socket reads could wait indefinitely.
- **Resolution**: Capacity metrics and table profiling now run concurrently. MongoDB clients use five-second connect/socket timeouts, and `dbStats` has a five-second operation deadline.

### 17.32 Resend Events Stopped Updating MongoDB After Local Log Eviction (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/services/email.py`
- **Issue**: The local webhook handler returns no log record when a message has aged out of the 10,000-row SQLite window, so its delivery, bounce, open, or click event was never applied to the longer-lived MongoDB mirror.
- **Resolution**: MongoDB webhook updates now apply independently of local row presence, record event IDs for idempotency, and use version checks to avoid losing concurrent event updates. Events received before or during initial log mirroring are reconciled from the local event ledger.

### 17.33 MongoDB Email Mirror Failures Could Lose Logs After SQLite Retention (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/services/email.py`, `frontend/src/components/EmailStats.tsx`
- **Issue**: A failed initial MongoDB mirror write was logged and forgotten. After the corresponding SQLite log aged out, delivery analytics could permanently omit it; webhook mirror failures could also leave stale history.
- **Resolution**: Added a transactional SQLite outbox for configured mirror writes and locally applied webhook updates. The mirror retries queued changes on new writes and health refreshes, uses compare-and-set updates to avoid overwriting concurrent webhook changes, and exposes the pending count in the Email Control Center.

### 17.34 Email Log Search Could Not Reach MongoDB History (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/services/email.py`, `frontend/src/{app/email/page.tsx,components/EmailLogViewer.tsx}`
- **Issue**: Search, filters, and pagination queried SQLite first, limiting operators to the latest 10,000 logs even when an all-history MongoDB mirror was configured.
- **Resolution**: Search now uses the configured MongoDB mirror with bounded query deadlines and the existing escaped text/date/product/provider/status filters. If MongoDB is unavailable, the API falls back to local retention and returns the source and pending mirror count for the UI.

### 17.35 Email Provider and Product Alert Thresholds Were Not Configurable (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/{routers/email.py,schemas/email.py,services/email_alerts.py}`, `frontend/src/components/EmailAlertSettings.tsx`
- **Issue**: The Email Control Center showed quota and delivery metrics but did not let platform admins set alert thresholds for provider usage or product bounce rates.
- **Resolution**: Added admin-only read/update endpoints and a validated settings panel. Rules are atomically persisted with restrictive permissions in Admincore's data directory and active alerts are calculated from the already-loaded provider quota and delivery-health metrics.

### 17.36 Central Email Dispatch Had No Product-Scoped Machine Authentication (`Implemented; rollout pending`)
- **Location**: `Applications/Admincore/backend/app/{mailkeys.py,routers/email.py,main.py}`, `Applications/AuthGuard/Authservice/src/services/mail.service.ts`, `Applications/RentoEasy/services/api/src/modules/notifications/notifications.service.ts`, `Applications/FleetCores/fleet-services/backend/app/core/passenger_notify.py`, `Applications/LaunchPad/services/backend/src/routes/auth.ts`, `WorkSpace/user-auth-zolexora/src/index.ts`, `WorkSpace/auth-functions/src/index.ts`
- **Issue**: The email gateway's send endpoint was available only to platform admins, so product backends could not use it without receiving broad admin access or provider credentials.
- **Resolution**: Added `POST /api/email/dispatch` with a dedicated per-product key and daily recipient cap from Infisical, constant-time comparison, product-to-key matching, provider-configured sender identity, and content-free service audit records. AuthGuard and its registration functions share the `authguard` slug; RentoEasy, FleetCores, and LaunchPad use their own slugs. Product caps reserve atomically and appear in the Email Control Center. Admincore provider attempts have a 30-second deadline, with timeout recorded as an ambiguous send. AuthGuard catalog keys are not reused.
- **Rollout pending**: Current Infisical scans found no `EMAIL_PRODUCT_KEYS`, product router URLs, or product keys in dev, staging, or production. Enabling all environments requires the Admincore dispatch URL per environment and an approved daily cap for each product.

### 17.37 Admincore Frontend Image Activated a Different pnpm Version (`Resolved`)
- **Location**: `Applications/Admincore/frontend/Dockerfile`
- **Issue**: The image activated pnpm 9.12.3 while the repository declares pnpm 12.23.0, so the image build relied on Corepack automatically switching package-manager versions before installing the root workspace lockfile.
- **Resolution**: The image now activates the exact pnpm version declared by the root package manifest.

### 17.38 Infisical Connection Values Were Resolved Sequentially (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/connections.py`
- **Issue**: Startup reloads and connection listings resolved every record one at a time. Distinct Infisical folders can each require a network request, so a larger registry could add one request timeout per connection to admin refreshes.
- **Resolution**: Reloads and listings now resolve records concurrently with an eight-operation limit. Existing per-folder locking and value caching remain in effect.

### 17.39 Connection Registry Reads Could Race with Mutations (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/connections.py`
- **Issue**: Create, delete, and status changes mutate the in-memory registry under `_registry_lock`, but initialized-cache reads returned the live dictionary without the lock. A concurrent list or read could see a stale value or fail while iterating a dictionary changed by another request.
- **Resolution**: Registry reads now use the same short lock and return a shallow snapshot before sorting or resolving connection records.

### 17.40 Verification Document Popup Could Be Blocked (`Resolved`)
- **Location**: `Applications/Admincore/frontend/src/app/verifications/page.tsx`
- **Issue**: The verification queue requested a signed document URL and only then opened a new browser tab. Popup blockers may reject a tab opened after the asynchronous request returns.
- **Resolution**: The click handler now opens an empty tab immediately, removes its opener reference, and navigates it after the signed URL arrives. It reports blocked popups and closes the temporary tab if the request fails.

### 17.41 Product Email Keys Could Be Reused Across Product Slugs (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/mailkeys.py`
- **Issue**: The environment parser rejected duplicate product slugs but allowed the same machine key to be assigned to multiple slugs. A service holding that key could then authenticate as any of those products by changing the request's `product` field.
- **Resolution**: Startup now rejects repeated key values across product entries without printing the key.

### 17.42 Admincore Docker Commands Used Inconsistent Product Names (`Resolved`)
- **Location**: `package.json`, `Applications/Admincore/compose.yaml`, `.github/workflows/admincore-docker.yml`, `Documents/secrets.md`
- **Issue**: Root Docker commands were duplicated across `admin`, `platform-admin`, and `admincore` aliases, making the canonical product command unclear.
- **Resolution**: The product now uses only `docker:admincore:{start,stop,restart,pull,logs,status}` commands, matching its folder and GHCR image namespace.

### 17.43 `pnpm run start:admincore` Could Leave Services Running After Ctrl+C (`Resolved`)
- **Location**: `package.json`, `Applications/Admincore/scripts/local-start.sh`
- **Issue**: When started through pnpm and stopped with Ctrl+C, the package-manager shell exited while the launcher and its detached API/frontend process groups survived, leaving ports 3095 and 4041 occupied.
- **Resolution**: `pnpm run start:admincore` uses `exec`, and the launcher treats hangup as a shutdown signal so Infisical/pnpm wrapper teardown still stops both service process groups.

### 17.44 Admincore Did Not Audit Access to Verification Records (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/{main.py,routers/identity.py}`, `frontend/src/app/admin-audit/page.tsx`
- **Issue**: The audit trail recorded verification decisions and signed-document URL requests, but not when an administrator opened the verification queue or a sensitive record detail.
- **Resolution**: Admincore now records content-free `verify.queue` and `verify.detail` events with the actor, resource path, response status, and timestamp. No verification values or response bodies are stored.

### 17.45 Concurrent Infisical Reads Could Duplicate Login and Invalidate a Fresh Token (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/connections.py`
- **Issue**: Concurrent folder misses could all request Universal Auth tokens, and a late 401 response from an older token could clear a token refreshed by another request.
- **Resolution**: Token acquisition is serialized with a per-store lock, and a 401 clears the cached token only when it matches the token used by that request.

### 17.46 Persisted Connection Records Could Bypass Infisical Key-Path Validation (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/connections.py`
- **Issue**: The create endpoint rejected invalid key references, but records loaded from the local JSON registry were checked only against the basic Pydantic shape. An edited record could introduce unknown provider fields or path segments that were never accepted by the API.
- **Resolution**: `Connection` now validates required and provider-specific fields plus every Infisical reference, including length and path traversal segments, on every construction. Invalid persisted entries are skipped by the existing validation-error handler.

### 17.47 Dev Container Floated pnpm Despite the Workspace Pin (`Resolved`)
- **Location**: `.devcontainer/devcontainer.json`, `package.json`
- **Issue**: The workspace pins pnpm 12.23.0, but the Dev Container feature installed `latest`, allowing new containers to use a different package-manager version.
- **Resolution**: The Dev Container now installs pnpm 12.23.0, matching the workspace and Admincore frontend image.

### 17.48 Admincore Dashboard Labeled Its Local Frontend as a Docker/Nginx Gateway (`Resolved`)
- **Location**: `Applications/Admincore/frontend/src/components/{AppShell,Sidebar,TopBar,Header}.tsx`
- **Issue**: Local startup serves Next.js directly on port 3095, while Compose serves the frontend directly on 3092 and Nginx on 3095. The dashboard described the local Next.js endpoint as a Docker/Nginx gateway and displayed a static “Docker Live” status.
- **Resolution**: The dashboard now uses the environment-neutral “Web Entry” label and no longer claims Docker is live. Dev Container port 3092 is labeled as the Compose frontend, distinct from the local 3095 entry point.

### 17.49 Admincore Python Environments Used Vulnerable pip 25.0.1 (`Resolved`)
- **Location**: `Applications/Admincore/backend/installer.txt`, `scripts/api-setup.sh`, `backend/Dockerfile`, `package.json`
- **Issue**: OSV matched 12 advisories against pip 25.0.1 in the Admincore virtualenv, including archive/path handling and package URL parsing vulnerabilities. The local launcher, root setup command, and Docker build all used the Python image's seeded pip before installing dependencies.
- **Resolution**: Added a hash-pinned pip 26.2 installer requirement and bootstrap it before application dependencies in local setup and both Docker stages. Root setup uses the same API setup helper. OSV reports no advisories for pip 26.2.

### 17.50 Admincore Verification Proxy Could Pass Through Unredacted Error Text (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/routers/identity.py`
- **Issue**: Verification detail responses contain decrypted identity and payout data. If AuthGuard returned a non-JSON body, non-object JSON, or an error response containing sensitive data, the proxy could return its raw text or payload because the field-based redactor did not cover that shape.
- **Resolution**: Sensitive verification detail responses now redact only successful JSON objects. Malformed, non-object, and error responses return a generic status message without forwarding the upstream body.

### 17.51 Infisical Credentials Could Be Sent to a Plain-HTTP Endpoint (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/connections.py`
- **Issue**: `INFISICAL_SITE_URL` was used without validating its scheme, so a misconfigured remote URL could receive the Universal Auth client ID and secret over plain HTTP.
- **Resolution**: Admincore now requires an absolute HTTPS origin for Infisical. Plain HTTP is accepted only for `localhost`, `127.0.0.1`, and `::1`; credentials, paths, query strings, fragments, and malformed ports are rejected.

### 17.52 Admincore API Requests Read the Wrong Session Storage (`Resolved`)
- **Location**: `Applications/Admincore/frontend/src/components/AuthGate.tsx`, `Applications/Admincore/frontend/src/lib/api.ts`
- **Issue**: Admincore configured `@zolexora/auth-client` for tab-scoped `sessionStorage`, but its API wrapper looked for the token in `localStorage`. Successful SSO therefore left Admincore API requests unauthenticated.
- **Resolution**: The API wrapper now reads the bearer token from `sessionStorage`, matching the provider's configured storage mode. It does not fall back to persistent storage.

### 17.53 Admincore Local API Proxy Used a Hardcoded Loopback URL (`Resolved`)
- **Location**: `Applications/Admincore/frontend/next.config.js`, `Applications/Admincore/scripts/local-start.sh`
- **Issue**: The local Next.js rewrite hardcoded `http://127.0.0.1:4041`, bypassing the Infisical-only configuration rule.
- **Resolution**: Development requires `ADMINCORE_API_PROXY_TARGET` from Infisical and validates it as a loopback HTTP(S) origin with an explicit port. The frontend launcher fails fast when the key is absent; the Admincore `dev` value is configured.

### 17.54 Expired Admincore OAuth Codes Accumulated in the Auth Database (`Resolved`)
- **Location**: `Applications/AuthGuard/Authservice/src/stores/security.store.ts`
- **Issue**: Each SSO authorization created a short-lived database row, but expired and consumed code rows were never removed.
- **Resolution**: Issuing a new admin OAuth code deletes expired rows first. The existing expiry index supports the cleanup query.

### 17.55 Admincore Could Forward Bearer Tokens to a Remote HTTP AuthService (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/auth.py`
- **Issue**: Admincore forwards the administrator's bearer token to AuthService for validation and identity actions, but accepted any configured URL scheme.
- **Resolution**: `AUTH_SERVICE_URL` is now required at startup and must be HTTPS, except HTTP on local AuthService hosts. Embedded credentials, paths, queries, fragments, and malformed ports are rejected before any token is sent.

### 17.56 Admincore Identity Proxy Could Expose Unexpected Queue Data or Malformed Responses (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/routers/identity.py`, `Applications/Admincore/frontend/src/lib/identity.ts`
- **Issue**: The AuthService queue included `payout_account_id`, which the review UI did not use, and Admincore forwarded every upstream field without an explicit response allowlist. Malformed non-JSON responses could also be exposed as text or misreported as successful responses.
- **Resolution**: Admincore now validates the queue envelope and projects each item onto the fields used by the UI. Malformed queue responses fail with a generic `502`, upstream error bodies are not forwarded for this route, and responses carry `private, no-store`. Other malformed non-JSON identity responses also avoid forwarding upstream text and cannot return a successful `200`.

### 17.57 AuthService Reused CORS Origins as OAuth Redirects (`Resolved`)
- **Location**: `Applications/AuthGuard/Authservice/src/config/env.ts`, `Applications/AuthGuard/Authservice/src/app.ts`
- **Issue**: `OAUTH_ALLOWED_REDIRECT_ORIGINS` was optional and fell back to the broader CORS origin list. Malformed allowlist entries were also accepted into the OAuth callback configuration.
- **Resolution**: The redirect allowlist is required independently of CORS, rejects malformed or duplicate origins, and accepts HTTPS or explicit HTTP loopback origins. Local `.localhost` subdomains are recognized as loopback. The staging duplicate was removed from both the root and overriding `Core_Application` path; AuthService configuration now loads in all three environments. The configured MyAccount origin and callback origins remain in browser CORS allowlists.

### 17.58 Admincore/AuthService Infisical Configuration Blocks Startup and Remote Sign-in (`Resolved`)
- **Locations**: `Applications/Admincore/scripts/local-start.sh`, `Applications/Admincore/backend/app/connections.py`, `Applications/AuthGuard/Authservice/src/config/env.ts`
- **Issue**: A read-only Infisical scan on 2026-12-07 found missing Admincore site/proxy configuration, insecure remote identity URLs, and a duplicate staging OAuth origin. It also found an unused `INVITE_ACCEPT_URL` requirement with no runtime consumer or MyAccount acceptance route.
- **Resolution**: Infisical CLI configured the missing Admincore site URL in all environments, the dev API proxy target, and Admincore identity URLs from AuthGuard's canonical values. The staging OAuth list was deduplicated at the root and its overriding `Core_Application` path. The unused `INVITE_ACCEPT_URL` requirement was removed from AuthService configuration and Compose. Required Admincore keys and AuthService configuration validate in dev, staging, and production. `pnpm run start:admincore all` started the API and frontend; both returned HTTP 200 and shut down cleanly from a PTY.
- **Code fix**: Local startup and the shared GitHub action now propagate the explicitly selected Infisical environment to runtime. Admincore's connection reader requires `INFISICAL_ENV` and no longer falls back to `.infisical.json`'s default environment; Compose health metadata also reflects the selected environment.
- **Security guard**: Admincore rejects HTTP loopback AuthService, Infisical, and browser sign-in URLs outside `dev`, so the loopback values found in staging/prod cannot silently route administrator traffic to a local listener.

### 17.59 Local Admincore Responses Missed Browser Security Headers (`Resolved`)
- **Location**: `Applications/Admincore/frontend/next.config.js`, `Applications/Admincore/nginx-conf.d/default.conf`
- **Issue**: The Compose Nginx gateway set MIME-sniffing, frame, referrer, and frame-ancestor protections, but local development serves Next.js directly and omitted those headers. Neither path restricted unused camera, microphone, or geolocation access.
- **Resolution**: Next.js now sets the baseline headers for direct local responses, and Nginx uses the same policies for gateway and static responses. The policy denies framing, disables MIME sniffing and referrers, and disables unused device permissions.

### 17.60 Admincore UI Used a Legacy Tailwind Color Palette (`Resolved`)
- **Location**: `Applications/Admincore/frontend/src/app/globals.css` and route/component styles under `frontend/src`
- **Issue**: Admincore pages used Tailwind palette classes directly and a local CSS adapter to recolor them in light mode.
- **Resolution**: Migrated all Admincore frontend surfaces to the shared semantic variables from `@zolexora/design-system` and removed the local palette adapter. The source scan found no direct palette utilities; Tailwind CSS generation and frontend TypeScript checking both pass.

### 17.61 OAuth Client Retained Expired PKCE Verifiers in Tab Storage (`Resolved`)
- **Location**: `WorkSpace/auth-client/src/oauth/index.ts`
- **Issue**: The client stored a `createdAt` timestamp with its PKCE verifier and OAuth state, but never checked it during callback completion. Abandoned sign-in material could remain usable in tab storage indefinitely.
- **Resolution**: Callback completion rejects pending PKCE state older than ten minutes and clears it on failure; the AuthService authorization code remains single-use with its existing 120-second expiry.

### 17.62 Admincore Infisical Config Could Fall Back to the Workspace Root (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/connections.py`
- **Issue**: A missing `secretsPath` in `.infisical.json` silently became `/`, broadening the backend's read scope to every secret folder in the project.
- **Resolution**: Project configuration now requires a non-empty workspace ID and a non-root absolute secret path, and the store reads exactly that configured path.

### 17.63 AuthService Mail Failures Logged Provider Response Content (`Resolved`)
- **Location**: `Applications/AuthGuard/Authservice/src/services/mail.service.ts`
- **Issue**: The direct Resend fallback wrote the provider's error body and raw network exception message to logs, which can contain recipient or request details.
- **Resolution**: Failures now log only the HTTP status or error type. API responses remain generic and do not expose provider details.

### 17.64 AuthService Lint Command Lacked Tooling Dependencies (`Resolved`)
- **Location**: `Applications/AuthGuard/Authservice/package.json`, `.eslintrc.json`, `src/routes/business/{team,verification}.routes.ts`
- **Issue**: The package exposed an `eslint` script without installing ESLint or a TypeScript parser/config, so the workspace lint command could not run. Enabling the declared check also surfaced two banned `{}` type defaults.
- **Resolution**: Added the pinned workspace-compatible ESLint, TypeScript parser/plugin, and shared config; added an AuthService ESLint config and replaced the two `{}` defaults with `object`. Frozen install, package typecheck, and lint now pass with no errors; lint still reports existing warnings.

### 17.65 Admincore Identity Proxy Trusted Unvalidated Signed Document URLs (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/routers/identity.py`
- **Issue**: The document URL response was passed through from AuthService and assigned to browser navigation without checking its scheme or structure. Generic identity routes also forwarded upstream JSON error bodies and accepted non-object JSON success responses.
- **Resolution**: Admincore now validates and projects signed document URL responses, permits plain HTTP only for loopback URLs in Infisical `dev`, and rejects malformed expiry metadata. Generic identity errors are replaced with status-only messages, and malformed success payloads return `502`.

### 17.66 AuthService Outages Were Misreported as Invalid Admin Sessions (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/auth.py`
- **Issue**: Every non-200 response from AuthService's session-check endpoint became `401`. Admincore's frontend treats `401` as an expired session and clears the tab session, so transient AuthService errors unnecessarily forced administrators to sign in again.
- **Resolution**: Only upstream `401` is treated as an invalid session; `403` remains an access denial, server errors and rate limits become `503`, and unexpected status codes become `502`.

### 17.67 Email Control Center Could Time Out Before Provider Failover Completed (`Resolved`)
- **Location**: `Applications/Admincore/frontend/src/lib/api.ts`, `Applications/Admincore/backend/app/services/email.py`
- **Issue**: The generic browser fetch deadline was 10 seconds, while email failover can take up to 30 seconds. The UI could report failure before Admincore returned its accepted or ambiguous result, inviting a duplicate retry.
- **Resolution**: The test-email request now waits up to 35 seconds, allowing the backend's bounded provider attempts to finish and return their recorded outcome.

### 17.68 AuthGuard OTP Was Stored in the Email Subject (`Resolved`)
- **Location**: `Applications/AuthGuard/Authservice/src/services/mail.service.ts`
- **Issue**: The OTP was included in the subject line. Admincore retains email subjects in its local history and optional MongoDB mirror, so centralized OTP delivery could leave a still-valid code in operational logs.
- **Resolution**: The subject is now generic; the OTP remains only in the email body.

### 17.69 Admincore Health Could Misreport the Selected Environment (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/{auth.py,routers/health.py}`
- **Issue**: The unauthenticated liveness response used `ENVIRONMENT` with a `development` fallback while security decisions used validated `INFISICAL_ENV`. A missing or inconsistent runtime value could therefore mislabel staging or production.
- **Resolution**: Auth configuration exports its validated Infisical environment, and the health response reports that same value without a fallback.

### 17.70 MyAccount Admin Sign-in Could Solicit Credentials for an Invalid Callback (`Resolved`)
- **Location**: `Applications/AuthGuard/Myaccount/src/pages/AdminAuthentication.tsx`, `Applications/AuthGuard/Authservice/src/routes/auth/track3-admin.routes.ts`
- **Issue**: The page enabled credential submission for any non-empty `redirect_uri`; AuthService only rejected non-callback paths, query/fragment data, or unapproved origins after the administrator had entered a password.
- **Resolution**: AuthService now exposes a side-effect-free callback validation endpoint that checks the exact configured origin and `/auth/callback` path. MyAccount also checks callback structure locally and keeps the credential form disabled unless the AuthService preflight succeeds.

### 17.71 Product Email Keys Could Be Sent to HTTP or Redirect Targets (`Resolved`)
- **Location**: `Applications/AuthGuard/Authservice/src/{config/env.ts,services/mail.service.ts}`, `Applications/RentoEasy/services/api/src/modules/notifications/notifications.service.ts`, `Applications/FleetCores/fleet-services/backend/app/{core/config.py,core/passenger_notify.py}`, `WorkSpace/{auth-functions,user-auth-zolexora}/src`
- **Issue**: Product clients sent `X-Product-Key` to configurable URLs, accepted remote plain HTTP, and JavaScript fetch followed redirects. A misconfigured endpoint or redirect could expose a product credential and email contents.
- **Resolution**: Clients now require the exact `/api/email/dispatch` path, HTTPS except for loopback development, and reject URLs with credentials, query, or fragment. JavaScript callers use `redirect: "error"`; Python callers explicitly disable redirects.

### 17.72 AuthService Could Send Its Resend API Key to an Insecure Endpoint (`Resolved`)
- **Location**: `Applications/AuthGuard/Authservice/src/config/env.ts`, `Applications/AuthGuard/Authservice/src/services/mail.service.ts`
- **Issue**: `RESEND_API_URL` accepted any valid URL. The mail client sends `RESEND_API_KEY` as a bearer token, so a plain HTTP or decorated endpoint could expose credentials or route requests unexpectedly.
- **Resolution**: AuthService now requires the direct Resend endpoint to use HTTPS and rejects embedded credentials, query strings, and fragments before the mail client is configured.

### 17.73 Product Email Retries Could Send Duplicate Messages (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/{routers/email.py,services/email.py}`, product email callers in AuthGuard, RentoEasy, FleetCores, and LaunchPad
- **Issue**: A caller retrying after a slow or ambiguous response could submit a second message, charge the product quota again, and leave operators unable to distinguish a replay from a new email event.
- **Resolution**: Product dispatch now requires a 64-character lowercase hexadecimal HMAC-SHA256 `Idempotency-Key`. Admincore atomically claims the key with the product quota reservation, stores only a key hash, a keyed request fingerprint, and the response, then replays the original response for the same key and payload for 24 hours. A changed payload or active concurrent replay returns `409`; a claim still pending after 120 seconds becomes a cached `unknown` result so retries cannot resend. Replays do not call providers or consume quota. AuthGuard, RentoEasy, FleetCores, and LaunchPad now provide stable opaque keys for their email events. Requests after the 24-hour retention window are treated as new sends.

### 17.74 Suspended Platform Admins Kept Using Existing Tokens (`Resolved`)
- **Location**: `Applications/AuthGuard/Authservice/src/middleware/auth.middleware.ts`
- **Issue**: Authentication checked an admin token's signature and revocation state, but did not re-read the platform-admin record. Suspending, deactivating, or removing platform-admin status therefore left issued tokens usable until expiry.
- **Resolution**: AuthService now looks up the current platform-admin record during every authenticated request and rejects the token unless the record still exists, is active, and retains platform-admin status. This also protects Admincore requests because its session validation goes through AuthService `/api/v1/auth/me`.

### 17.75 Admincore JSON State Writes Used Inconsistent Durability (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/connections.py` and `Applications/Admincore/backend/app/services/{telemetry.py,archive_targets.py,email_alerts.py}`
- **Issue**: The connection and archive-exclusion registries wrote through fixed `.tmp` names, which could follow a pre-existing symlink and did not fsync data before replacement. The email-alert registry used a unique temp file but did not fsync the parent directory after replacement.
- **Resolution**: Admincore now uses one JSON writer that creates an exclusive random temporary file with mode `0600`, flushes and fsyncs it, atomically replaces the destination, restores private file and directory permissions, and fsyncs the parent directory. The connection, archive-exclusion, archive-target, and email-alert registries all use it.

### 17.76 Supabase Probes Could Send API Keys over HTTP (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/{connections.py,clients.py}`
- **Issue**: A Supabase connection URL resolved from Infisical was used directly for a health request carrying the project's API key. A misconfigured remote HTTP URL could receive that credential in cleartext.
- **Resolution**: Supabase URLs are now validated before a connection is accepted and again immediately before each health probe. They must be absolute HTTPS URLs without embedded credentials, query strings, or fragments; HTTP is limited to loopback targets in Infisical `dev`. Admincore's HTTP clients explicitly disable redirects, so API keys and bearer tokens are not forwarded to redirected destinations.

### 17.77 Admincore Database Clients Could Use Unverified or Plaintext Connections (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/{clients.py,connections.py,services/archive_targets.py}`
- **Issue**: asyncpg's default `prefer` mode can fall back to plaintext, and a standard `mongodb://` URI does not enable TLS by default. Admincore could therefore send database credentials without verified transport encryption.
- **Resolution**: PostgreSQL pools and archive-destination probes now pass asyncpg's verified default SSL context. Remote MongoDB URIs now require TLS; Admincore forces it when a standard URI omits the option, respects `mongodb+srv`'s TLS default, rejects explicit remote TLS disablement and certificate-validation bypass flags, and permits non-TLS only for loopback targets in Infisical `dev`.

### 17.78 Admincore Platform Administrators Shared One Unrestricted Role (`Resolved`)
- **Location**: `Applications/Admincore/backend/app/{rbac.py,routers}`, `Applications/AuthGuard/Authservice/src/{middleware/auth.middleware.ts,rbac/admincore-permissions.ts,routes}`
- **Issue**: Any active platform administrator could read and mutate every Admincore surface. Role and permission updates also remained stale in `/api/v1/auth/me` because AuthService returned the original token claims.
- **Resolution**: AuthService now returns the live administrator role and permission list during each authenticated request. Admincore enforces role-ceiling permissions for operations, security review, security configuration/catalog, email operations, and audit-only roles; existing `superadmin` records with `permissions: ["*"]` retain full access. AuthGuard applies the same checks to its directly callable verification, document, activity-group, and catalog endpoints; broad platform-admin organization repair, cross-account session revocation, and cross-account KYC upload paths require a full superadmin. Storage read/write URL signing, verification-document links, secret-backed connection probes, archive-destination probes, and catalog actions have separate checks. `/api/admin/access` returns the caller's effective permissions for navigation filtering; API authorization remains authoritative.

## Admincore Architecture Follow-up Decisions

These are verified capability gaps where implementation depends on operational policy or a cross-service contract:

- **Fine-grained administrator roles**: Implemented in `17.78`; see the role matrix under the Admincore entry in `Documents/secrets.md`.
- **Durable Admincore recovery**: Connections metadata, email quota state, alert rules, and content-free audit events live under one named Docker volume; the audit log has a 10,000-event cap. Define encrypted backup destination, retention, recovery point/objectives, and restore procedure before automating backups.
- **Email dispatch idempotency**: Implemented with 24-hour replay retention. A cached `unknown` result remains ambiguous and does not trigger another provider attempt; an operator must reconcile it before starting a new send with a new key.

---

## 18. Phase 3 Line-by-Line: `Applications/FleetCores` (Zolexora FleetCores)

### 18.1 Unvalidated HTTP Fallback in `download_document_bytes()` (SSRF Surface) (`Medium`)
- **Location**: `Applications/FleetCores/fleet-services/backend/app/core/storage.py:101-125`
- **Issue**: If `url` does not match `R2_PUBLIC_BASE_URL` (or R2 `get_object` raises), `download_document_bytes()` falls back to `httpx.AsyncClient(timeout=20.0, follow_redirects=True).get(url)` without allowlisting schemes/hosts or blocking private/metadata IP ranges.
- **Fix**: Restrict HTTP fallback to explicit allowlisted public CDN/storage hosts (and `https://` only) or disable `follow_redirects`.

### 18.2 `fleet-admin` `getSessionToken()` Lacks `typeof window` Guard & Differs from `fleet-webapp` Tab-Scoped Storage (`Low`)
- **Location**: `Applications/FleetCores/applications/fleet-admin/src/lib/session.ts:4-10` vs `Applications/FleetCores/applications/fleet-webapp/src/lib/session.ts:47-61`
- **Issue**: `fleet-admin` reads `localStorage` directly without a `typeof window !== 'undefined'` guard (while `fleet-webapp` uses tab-scoped `sessionStorage` and purges `localStorage`).

### 18.3 FleetCores Passenger Email Subject Exposed Boarding PIN in Admincore Logs (`Resolved`)
- **Location**: `Applications/FleetCores/fleet-services/backend/app/core/passenger_notify.py`, `Applications/Admincore/backend/app/services/email.py`
- **Issue**: Passenger email subjects contained the boarding PIN. Admincore retains email subjects in its protected local log and configured MongoDB mirror.
- **Resolution**: FleetCores now sends a neutral subject and supports the product-authenticated Admincore route. The message body still contains the PIN for the passenger; Admincore does not store message content. The direct Resend transport remains active only when its Infisical credentials are configured.

---

## 19. Phase 4 Line-by-Line: `Applications/ShopCraft` (Zolexora Shop)

### 19.1 Unimplemented `pass` Payment Endpoints Mounted in `main.py` (`Medium`)
- **Location**: `Applications/ShopCraft/services/marketplace-api/routers/payments.py:8-27`
- **Issue**: `GET /payments/{intent_id}` and `POST /payments/legacy/verify` are mounted on the FastAPI app with `response_model=PaymentIntent`, but both bodies are just `pass` (returning `None`, which triggers a 500 `ResponseValidationError`).
- **Fix**: Implement or remove the stub routes if superseded by `payment_orchestration`.

### 19.2 `ShopCraft` `packages/sign-in` `localStorage` Calls Lack SSR Guard (`Low`)
- **Location**: `Applications/ShopCraft/packages/sign-in/src/session.ts:20-26`
- **Issue**: `activeOrganizationId()` and `setActiveOrganizationId()` access `localStorage` directly without checking `typeof window !== "undefined"` in Next.js SSR apps.

### 19.3 Token Cache Clears Entire Dictionary at `_CACHE_MAX` (`Low`)
- **Location**: `Applications/ShopCraft/services/marketplace-api/core/auth_service.py:76-77`
- **Issue**: `if len(_cache) >= _CACHE_MAX: _cache.clear()` evicts all 10,000 cached token introspecion entries simultaneously, causing a thundering-herd spike to `Authguard` (unlike `FleetCores`, which uses `OrderedDict` LRU eviction).

---

## 20. Phase 5 Line-by-Line: `Applications/CleanWave` (The Textile Care)

### 20.1 Fail-Open `app_env='development'` + Hardcoded `'change-me'` Secret + Unverified Auth (`Critical`)
- **Locations**: `Applications/CleanWave/services/backend/app/config.py:19,24,27`, `Applications/CleanWave/services/backend/app/core/security/auth.py:18-108`
- **Issue**:
  - `app_env` defaults to `'development'` (fails open if `APP_ENV` is unset), `auth_secret` defaults to `'change-me'`, and `database_url` has hardcoded `postgres:postgres` credentials (ADR 0003 violation).
  - In `development`/`test` (the default!), `auth.py` accepts unverified JWTs (`jwt.get_unverified_claims`), raw `auth-*` strings, and `X-User-Id`/`X-User-Email` headers, and auto-provisions `ACTIVE` users.
  - Even in `production`, it uses local `HS256` `auth_secret` rather than `Authguard` introspection.
- **Fix**: Fail closed (`app_env` required, no secret/DB defaults), remove header/unverified auth bypasses, and integrate `Authguard` `/api/v1/auth/me`.

### 20.2 Cross-Tenant Order Lookup in `initiate_payment()` & Simulated Payment Engine (`Medium`)
- **Location**: `Applications/CleanWave/services/backend/app/api/v1/payment.py:49-78`
- **Issue**: `db.get(Order, order_id)` fetches `Order` by primary key without filtering by `ctx.tenant_id` (`line 49`), and `process_payment` (`line 70`) is simulated in-DB without a real payment gateway call.

### 20.3 `CleanWave` `packages/auth` Is a No-Op `PlaceholderAuthProvider` (`Low–Medium`)
- **Location**: `Applications/CleanWave/packages/auth/src/client.ts:3-24`
- **Issue**: All auth methods (`getSession`, `getCurrentUser`, `signIn`, `refreshSession`) return `null` instead of delegating to `@zolexora/auth-client`.

### 20.4 `unhandled_exception_handler` Drops Exception Logging & Request ID (`Low`)
- **Location**: `Applications/CleanWave/services/backend/app/main.py:61-74`
- **Issue**: Unhandled 500 handler never logs `exc` and hardcodes `'request_id': 'unknown-request'`.

---

## 21. Phase 6 Line-by-Line: `Applications/{POSLedger,ERPengine}`

### 21.1 `POSLedger` Token Cache Clears Entire Dictionary at `_CACHE_MAX` (`Low`)
- **Location**: `Applications/POSLedger/services/user-api/auth.py:61-62`
- **Issue**: `if len(_cache) >= _CACHE_MAX: _cache.clear()` evicts all 10,000 cached tokens at once instead of using LRU eviction.

### 21.2 `POSLedger` Partner Gateway OAuth Flow Has Unverified `VERIFY` Markers (`Tracking`)
- **Location**: `Applications/POSLedger/services/user-api/gateways.py:11-12,112,119`, `payments.py:14`
- **Issue**: Razorpay/Cashfree partner OAuth token refresh and signing behavior are marked `VERIFY` against live provider sandboxes before enabling Connect buttons in production.

### 21.3 `ERPengine` Marketplace Sync Services Are Still Planned Placeholders (`Low`)
- **Location**: `Applications/ERPengine/services/frappe/zolexora_integrations/zolexora_integrations/services/marketplace.py:5-13`
- **Issue**: `sync_buyer_orders()` and `sync_inventory()` log and return `{"status": "planned", ...}` without actual sync logic.

---

## 22. Phase 7 Line-by-Line: `Applications/{Shreemati,CoreOrbit}`

### 22.1 `CoreOrbit` `get_current_user()` Grants `SUPER_ADMIN` When Bearer Token Is Omitted (`Critical`)
- **Location**: `Applications/CoreOrbit/services/backend/app/core/security.py:34-43`
- **Issue**: When `credentials` is `None` (no `Authorization` header), `get_current_user` unconditionally returns a hardcoded `SUPER_ADMIN` user (`usr-admin-01`) with no environment gate.
- **Fix**: Raise `401 Unauthorized` when `credentials` is missing.

### 22.2 `CoreOrbit` `/auth/login` Issues `SUPER_ADMIN` / `MEMBER` JWTs Without Checking Password (`Critical`)
- **Location**: `Applications/CoreOrbit/services/backend/app/api/v1/auth.py:13-60`
- **Issue**: `login()` never verifies `req.password`; any email containing `"admin"` with `portal="ADMIN"` receives a signed `SUPER_ADMIN` JWT, and any other email falls back to `MOCK_MEMBERS[0]`.

### 22.3 `CoreOrbit` IoT Gate Endpoints Unauthenticated & `X-Gate-API-Key` Ignored (`Critical`)
- **Location**: `Applications/CoreOrbit/services/backend/app/api/v1/access.py:9-80`
- **Issue**: `verify_gate_access` accepts `X-Gate-API-Key` header (`line 12`) but never validates it against `settings.GATE_HARDWARE_API_KEY`; `POST /access/devices/{id}/unlock`, `POST /access/devices/{id}/lockdown`, `GET /access/devices`, and `GET /access/logs` have no auth dependencies at all.

### 22.4 `Shreemati` `APP_ENV` Defaults to `"development"` (`Low–Medium`)
- **Location**: `Applications/Shreemati/services/api/backend/core/config.py:158-159`
- **Issue**: Fails open to `"development"` if `APP_ENV` is unset.

### 22.5 `Shreemati` WebSocket Auth Uses Query Parameter (`Low–Medium`)
- **Location**: `Applications/Shreemati/services/api/backend/api/middleware/auth.py:8,27-33`
- **Issue**: Exempts `/ws/` and relies on query-parameter API key auth for WebSockets, which leaks keys in proxy/access logs.

### 22.6 `Shreemati` `code_runner.py` Executes Generated Code Directly on Host (`Medium`)
- **Location**: `Applications/Shreemati/services/api/backend/tools/code_runner.py:50-57`
- **Issue**: Runs LLM-generated Python files via `subprocess.run([sys.executable, str(path)], ...)` in the API/worker container without OS/container isolation.

---

## 23. Phase 8 Line-by-Line: `Applications/{RentoEasy,LaunchPad}`

### 23.1 `LaunchPad` `/api/contracts`, `/api/requests`, and `/api/clients` Have Zero Authentication (`Critical`)
- **Locations**: `Applications/LaunchPad/services/backend/src/index.ts:51-53`, `routes/contracts.ts:10-160`, `routes/requests.ts:8-35`, `routes/clients.ts:7-30`
- **Issue**: None of `/api/contracts`, `/api/requests`, or `/api/clients` enforce session/auth middleware. Any unauthenticated caller can list all client emails/IDs, read/create app requests, or read/create legal contracts.

### 23.2 `LaunchPad` Firebase Session Exchange Falls Back to Unverified Request Body (`Critical`)
- **Location**: `Applications/LaunchPad/services/backend/src/routes/auth.ts:83-160`
- **Issue**: In `handleSessionExchange`, if `apiKey` is absent or `identitytoolkit.googleapis.com` lookup fails/returns non-200, execution falls back to trusting `bodyUser?.email` / `bodyUser?.uid` from the unverified JSON body and issues valid session cookies for that account. Also accepts `?token=` in query strings (`lines 54-56`) and defaults `resendApiKey` to `'re_mock_placeholder_for_auth'` (`line 14`).

### 23.3 `RentoEasy` Chat Gateway Broadcasts Private Message Previews Globally (`High`)
- **Location**: `Applications/RentoEasy/services/api/src/modules/chat/chat.gateway.ts:143-148`
- **Issue**: `this.server.emit(\`push_needed:${recipientId}\`, { ... message: data.content.trim().substring(0, 50) ... })` broadcasts to **all** connected Socket.IO clients instead of targeting a user-scoped room, leaking `roomId`, `senderId`, and 50-char message previews.

### 23.4 `RentoEasy` Razorpay Signature & Webhook Checks Use Non-Constant-Time `===` (`Medium`)
- **Location**: `Applications/RentoEasy/services/api/src/modules/payments/razorpay.service.ts:129,140`
- **Issue**: `verifySignature` and `verifyWebhookSignature` compare HMAC hex digests with `===` instead of `crypto.timingSafeEqual`.

### 23.5 `RentoEasy` OTPs Stored Plaintext & Compared with `!==` (`Low–Medium`)
- **Location**: `Applications/RentoEasy/services/api/src/modules/auth/auth.service.ts:50,84`
- **Issue**: 6-digit OTPs are persisted in plaintext (`prisma.oTP.create`) and compared with `!==`.

### 23.6 `RentoEasy` Notification Email Could Inject HTML and Active Links (`Resolved`)
- **Location**: `Applications/RentoEasy/services/api/src/modules/notifications/notifications.service.ts`
- **Issue**: User names, notification text, and action URLs were interpolated directly into HTML. A crafted value could add markup or an unsafe link to transaction and agreement emails.
- **Resolution**: Text substitutions are HTML-escaped; action links are included only for valid HTTPS URLs without embedded credentials. RentoEasy can send through Admincore with a product-scoped key, records ambiguous outcomes without automatically retrying, and keeps SendGrid as a legacy transport until central keys are provisioned.

---

## 24. Phase 9 Line-by-Line: `Applications/{Maunguard,MoneyCore,Engagehub,Postcread}`

### 24.1 `Maunguard` `GET /files/:opaqueName` Lacks Ownership Check (Cross-User File IDOR) (`High`)
- **Location**: `Applications/Maunguard/services/backend/server.js:227-233`
- **Issue**: Checks `await auth.requireAuth(req)`, then downloads and returns the blob from Supabase Storage without verifying the caller is `sender_uuid` or `receiver_uuid` in the `files` table.

### 24.2 `Maunguard` Missing Numeric Bounds on `x-padded-size-bucket` & `expiry_seconds` (`Low`)
- **Location**: `Applications/Maunguard/services/backend/server.js:117,205`
- **Issue**: `parseInt(..., 10)` on `x-padded-size-bucket` can produce `NaN`, and `body.expiry_seconds` is not validated as a positive finite number.

### 24.3 `Engagehub` `POST /whatsapp/send` & `GET /whatsapp/status` Have Zero Authentication (`Critical`)
- **Location**: `Applications/Engagehub/services/api/src/routes/WhatsApp.ts:38-99,159-165`
- **Issue**: Neither endpoint checks an auth token/session; any unauthenticated caller can send WhatsApp messages via the server's `WHATSAPP_ACCESS_TOKEN` or query delivery statuses.

### 24.4 `Engagehub` Unbounded In-Memory `messageStatuses` Map & Non-Constant-Time Verify Token (`Low–Medium`)
- **Location**: `Applications/Engagehub/services/api/src/routes/WhatsApp.ts:16,112`
- **Issue**: `messageStatuses` grows unbounded in memory (never evicted, lost on restart), and `GET /whatsapp/webhook` compares `token === verifyToken` with `===`.

### 24.5 `Engagehub` Uses Supabase Auth (`6`-char min password) & `"FleetRelay"` Branding (`Low–Medium`)
- **Location**: `Applications/Engagehub/apps/web/src/features/auth/AuthGate.tsx:11-81`
- **Issue**: Uses Supabase Auth (`supabase.auth.signInWithPassword` / `signUp`, `minLength={6}`) and `"FleetRelay"` branding instead of Zolexora unified `Authguard` SSO and 12-char password policy.

### 24.6 `MoneyCore` Express API Uses Unrestricted `cors()` (`Low`)
- **Location**: `Applications/MoneyCore/services/api/src/app.ts:28`
- **Issue**: `app.use(cors())` allows all origins without an allowlist.

---

## 25. Phase 10 Line-by-Line: `CmdHelper/`, `SystemOps/`, `.github/`

### 25.1 `CmdHelper/ports/patch-backend-service-ports.py` Performs Unbounded Global `'8000'` Replacement (`Low–Medium`)
- **Locations**: `CmdHelper/ports/patch-backend-service-ports.py:16-43`, `CmdHelper/ports/patch-frontend-dev-ports.js:6-11`
- **Issue**: `patch-backend-service-ports.py` blindly replaces every `'8000'` substring in all files (including docs/SQL/comments) across 6 products; `patch-frontend-dev-ports.js` assigns `3081` to `MoneyCore/apps/web` (colliding with `Authguard` `:3081`) and `3091` to `Shreemati` Vite dev (same as its nginx gateway `:3091`). Both appear to be one-off historical scripts.

### 25.2 `CmdHelper/setup/start.sh` Silently Ignores `pnpm install` Failures (`Low`)
- **Location**: `CmdHelper/setup/start.sh:38,74`
- **Issue**: `pnpm install --ignore-scripts || true` masks install failures, and `[[ "$p" == *"$CLI_PRODUCT"* ]]` uses loose substring matching.

### 25.3 `.github/workflows/security.yml` Trivy & Dependency Review Are Non-Blocking (`Low`)
- **Location**: `.github/workflows/security.yml:37,50`
- **Issue**: `trivy` sets `exit-code: '0'` and `dependency-review` sets `continue-on-error: true`, so `CRITICAL`/`HIGH` CVEs do not fail CI checks.
