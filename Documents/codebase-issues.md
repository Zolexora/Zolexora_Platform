# Codebase Deep-Scan Issue Ledger

Generated: `2026-12-03`  
Scope: Multi-pass static scan across `Applications/`, `WorkSpace/`, `CmdHelper/`, `SystemOps/`, `TestRunner/`, `Documents/`, `.github/`, `.agents/`, and root configuration.  
Purpose: Track **every verified issue—from critical security/CI defects down to minor config, naming, and doc drift**—for systematic remediation.

> **Remediation Status (2026-12-03)**:
> - **Resolved**: Critical auth/security bypasses (`16.1–16.4`, `20.1`, `20.2`, `22.1–22.3`, `23.1`, `23.2`, `24.3`), High security/runtime bugs (`1.1`, `9.1`, `9.2`, `14.1`, `14.5`, `14.6`, `15.1`, `15.2`, `16.6`, `17.1`, `23.3`, `23.4`, `24.1`), Repo-rename & doc drift (`2.1`, `2.2`, `2.3`, `2.4`, `2.5`, `2.10`, `4.1`, `4.2`, `4.3`, `4.4`, `4.6`, `4.7` partial, `8.1`, `8.2`, `8.3`, `8.4`, `8.6`), Compose ports (`3.1`, `3.2`), Metro monorepo exclusion (`3.10`), Medium/Low hardening (`1.2`, `1.3` partial, `1.4`, `1.5`, `1.6` partial, `6.3`, `6.6`, `9.3`, `10.4`, `11.2`, `11.3`, `12.1` partial, `12.2` partial, `13.1` for Node/Python app Dockerfiles, `13.2`, `13.3`, `14.4`, `14.7`, `14.10`, `15.7`, `16.7`, `16.8`, `17.2`, `18.1`, `18.2`, `19.1`, `19.2`, `19.3`, `20.4`, `21.1`, `23.5`, `24.4`, `24.6`, `25.3`), Dockerfile multi-stage/`pnpm` upgrades (`3.4`, `3.5` for CoreOrbit, Maunguard, POSLedger, Shreemati), and baseline unit tests for `api-contracts`, `user-auth-zolexora`, `auth-functions`, and `AuthGuard/Myaccount` (`7.1` partial).
> - **Remaining / Tracking**: Architectural consolidations (`5.1–5.5`, `10.1–10.3`), React 18/19 alignment (`4.5`), 0-test package coverage (`7.1`), remaining `catch {}` / `except: pass` / `console.log` / `print` cleanups (`6.1`, `6.2`, `12.1`, `12.2`), and live-infra items (`1.7`, `14.8`, `21.2`).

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
| 10. Dead Code, Duplication & Orphan Files (Pass 2) | 4 |
| 11. Database, Migrations & Data Integrity (Pass 2) | 3 |
| 12. Frontend & Backend Hygiene (Pass 2) | 3 |
| 13. Container, Nginx & CI/CD Hardening (Pass 2) | 3 |
| 14. Phase 1A Line-by-Line: `WorkSpace/{utils,api-shield,api-contracts}` | 10 |
| 15. Phase 1B Line-by-Line: `WorkSpace/auth-client` | 7 |
| 16. Phase 1C Line-by-Line: `WorkSpace/{auth-functions,user-auth-zolexora,user-auth-firebase}` | 12 |
| 17. Phase 2 Line-by-Line: `Applications/{Authguard,Myaccount,Admincore}` | 2 |
| 18. Phase 3 Line-by-Line: `Applications/FleetCores` (Zolexora FleetCores) | 2 |
| 19. Phase 4 Line-by-Line: `Applications/ShopCraft` (Zolexora Shop) | 3 |
| 20. Phase 5 Line-by-Line: `Applications/CleanWave` (The Textile Care) | 4 |
| 21. Phase 6 Line-by-Line: `Applications/{POSLedger,ERPengine}` | 3 |
| 22. Phase 7 Line-by-Line: `Applications/{Shreemati,CoreOrbit}` | 6 |
| 23. Phase 8 Line-by-Line: `Applications/{RentoEasy,LaunchPad}` | 5 |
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

### 3.8 `.devcontainer/devcontainer.json` `forwardPorts` Out of Sync with `Documents/ports.md` (`Low`)
- **Location**: `.devcontainer/devcontainer.json` vs `Documents/ports.md`
- **Issue**: Missing forwards for `3091` (Zolexora AI), `3110` (ClarityFi), `8085` (IronClub), `5452` (IronClub Postgres), `6382` (IronClub Redis), `5434` (ShopCraft test Postgres).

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

### 4.2 Root `package.json` `build`/`lint`/`typecheck` Filter `./Applications/Admincore*` Misses `Admincore/frontend` (`Medium`)
- **Location**: `package.json:6,8,9`
- **Issue**: `--filter='./Applications/Admincore*'` only matches depth-2 directory `Applications/Admincore` (which has no `package.json`), missing `@zolexora/platform-admin-frontend` at `Applications/Admincore/frontend/package.json`.
- **Fix**: Change filter to `./Applications/Admincore/frontend` (or `./Applications/Admincore/**`).

### 4.3 `WorkSpace/auth-client` Missing from Root `tsconfig.json` References (`Low`)
- **Location**: `tsconfig.json:9-22`
- **Issue**: `WorkSpace/auth-client` is omitted from root TypeScript project `references`.

### 4.4 `vitest.workspace.ts` Glob Misses Nested Sub-Apps (`Low`)
- **Location**: `vitest.workspace.ts:3-10`
- **Issue**: Globs cover `Applications/*/*` and `Applications/*/apps/*`, missing 3-level nested packages in `Applications/CoreOrbit/orbit/{apps,packages,services}/*`, `Applications/ShopCraft/apps/*/*`, and `Applications/POSLedger/apps/*/frontend`.

### 4.5 React Version Drift Across 17 Packages vs `pnpm-workspace.yaml` Override (`Low–Medium`)
- **Location**: `pnpm-workspace.yaml:36` (`overrides: react: 19.1.0, react-dom: 19.1.0`) vs package manifests:
  - `18.2.0` in `Applications/CleanWave/apps/{driver-mobile,marketplace-mobile,seller-mobile}/package.json`
  - `18.3.0` / `^18.3.0` / `^18.3.1` in `Applications/Admincore/frontend`, `Applications/CleanWave/apps/{admin-web,marketplace-web,seller-web}`, `Applications/CleanWave/packages/ui`, `Applications/CoreOrbit/apps/{manager-mobile,member-mobile}`, `Applications/RentoEasy/apps/{web-admin,web-owner,web-tenant}`, `Applications/Shreemati/apps/web`
  - `19.0.0` in `Applications/ShopCraft/apps/admin/package.json`
  - `^19.1.0` in `Applications/LaunchPad/apps/{client,dev-team}/package.json`
- **Issue**: Root override forces React `19.1.0` across packages built/typed against React 18 APIs & `@types/react@18` (notably `Admincore/frontend` Next 14 and Expo SDK 52 apps).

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
- **Locations**: `package.json:32-33,109,123-124,128` (`Applications/FleetCores/fleet-services/backend/.venv/bin/python`, `Applications/CoreOrbit/services/backend/.venv/bin/python`, `Applications/Admincore/backend/.venv/bin/uvicorn`).
- **Issue**: Only `Admincore` has `setup:admin:api` in root `package.json`; FleetCores and IronClub lack root `setup:*:api` scripts to create those venvs.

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

### 6.1 83 Empty JS/TS `catch {}` Blocks Swallowing Errors (`Medium`)
- **Breakdown**:
  - `Applications/POSLedger`: 27 (heavy concentration in `apps/ims-user/frontend/src/pages/{pos-pages,inv-pages,cmd-panal-pages}/`)
  - `WorkSpace/auth-client`: 16
  - `Applications/ShopCraft`: 15
  - `Applications/MoneyCore`: 11
  - `WorkSpace/user-auth-firebase`: 8
  - `Applications/RentoEasy`: 3
  - `Applications/FleetCores`, `Applications/Admincore`, `Applications/CoreOrbit`: 1 each
- **Fix**: Log/report unexpected failures or annotate intentional fallback catches (e.g., `localStorage` unavailable in SSR).

### 6.2 31 Python `except ...: pass` Silent Exception Handlers (`Medium`)
- **Locations** (sample verified):
  - `Applications/POSLedger/services/user-api/{main.py:419, backup_lock.py:104}`
  - `Applications/FleetCores/fleet-services/backend/app/cli/data_reset.py:56`
  - `Applications/FleetCores/fleet-services/backend/app/modules/fleet/vehicles/service.py:264`
  - `Applications/FleetCores/fleet-services/backend/app/modules/operations/trips/service.py:489`
  - `Applications/FleetCores/fleet-services/backend/app/modules/operations/booking_field_schemas/master_sheet.py:748`
  - `Applications/FleetCores/fleet-services/backend/app/modules/operations/bookings/service.py:652,661,969`
  - `Applications/Admincore/backend/app/{connections.py:195, services/telemetry.py:204, services/email.py:94,161}`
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
- **Missing `X-Content-Type-Options` (`nginx-conf.d/default.conf`)**: `Admincore`, `CleanWave`, `Engagehub`, `FleetCores`, `Maunguard`, `RentoEasy`, `ShopCraft`, `Shreemati`.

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

### 16.1 `/login/mobile-password` Never Verifies the Password (`Critical`)
- **Location**: `WorkSpace/auth-functions/src/index.ts:490-531`
- **Issue**: Checks that `phoneNumber` and `password` are truthy, looks up the Firebase user by `phoneNumber`, checks Firestore `status === "active"`, and immediately issues `auth.createCustomToken(userRecord.uid)` **without verifying `password`**. Anyone knowing a registered phone number can sign in with any dummy password string.
- **Fix**: Verify the password against a stored hash (or Firebase Auth REST `signInWithPassword` on the user's linked email) before issuing a custom token, or retire this legacy Cloud Function.

### 16.2 `/registration/pnv/verify` Accepts Spoofed PNV Tokens (`Critical`)
- **Location**: `WorkSpace/auth-functions/src/index.ts:282`
- **Issue**: `const isPnvValid = pnvToken.startsWith("pnv_") || pnvToken.length >= 32;` accepts any arbitrary string starting with `pnv_` or `>= 32` characters as a valid carrier Phone Number Verification token, allowing unverified phone takeover.

### 16.3 `/registration/email/verify-otp` Has No Max-Attempt Lockout (`High`)
- **Location**: `WorkSpace/auth-functions/src/index.ts:220-225`
- **Issue**: Tracks `emailOtpAttempts` in Firestore on wrong guesses but never enforces a retry cap (e.g., 5 attempts), permitting unlimited 6-digit OTP brute-force attempts within the 10-minute window.

### 16.4 `/registration/finalize` Allows Existing Phone Account Linking Without Ownership Proof (`High`)
- **Location**: `WorkSpace/auth-functions/src/index.ts:413-425`
- **Issue**: On `auth/phone-number-already-exists` (and `auth/email-already-exists`), `/registration/finalize` binds `canonicalUid` to the existing Firebase user and issues a `customToken` for that account. Combined with 16.2, this enables account takeover.

### 16.5 `auth-functions` Password Min Length Mismatch & Silent Resend Failures (`Low–Medium`)
- **Locations**: `WorkSpace/auth-functions/src/index.ts:153-173,547`
- **Issue**: `/account/setup-password` enforces `password.length < 8` instead of the platform standard `12` (`@zolexora/utils`), and `fetch("https://api.resend.com/emails", ...)` swallows non-2xx responses and network errors while still returning HTTP `200` (`Verification code sent`).

### 16.6 `user-auth-zolexora` OTP Hash Collision & Cross-User OTP Deletion (`High`)
- **Locations**: `WorkSpace/user-auth-zolexora/src/index.ts:128-136,189-197`, `WorkSpace/user-auth-zolexora/schema.sql:13`, `WorkSpace/user-auth-zolexora/src/postgres.ts:109-117`
- **Issue**:
  - `sendLink` inserts `sha256(6-digit otp)` as `token_hash` into `zolexora_auth_tokens` where `token_hash` is `PRIMARY KEY`—a 6-digit OTP collision between two users within 15 minutes causes an `INSERT` primary key failure.
  - `verifyEmailOtp(email, otp)` calls `consumeToken({ tokenHash: digestToken(cleanOtp), ... })` which executes `DELETE FROM zolexora_auth_tokens WHERE token_hash = $1 ...` *without* filtering by `user_id`, so guessing another user's OTP deletes their token before checking `userId !== user.id`.
  - No failed-attempt limit on `verifyEmailOtp`.

### 16.7 `user-auth-zolexora` Email Template Missing `escapeHtml` on `zolexoraId` (`Low`)
- **Location**: `WorkSpace/user-auth-zolexora/src/index.ts:160`
- **Issue**: Interpolates `${user.zolexoraId}` without `escapeHtml()` (while `link` on line 163 uses `escapeHtml`).

### 16.8 `user-auth-zolexora` `generateOtp()` Modulo Bias & Localhost IP Rejection (`Low`)
- **Location**: `WorkSpace/user-auth-zolexora/src/index.ts:89,112`
- **Issue**: `randomBytes(4).readUInt32BE(0) % 1000000` has slight modulo bias (`crypto.randomInt` is exact), and `appUrl.hostname !== "localhost"` rejects `http://127.0.0.1` in local dev.

### 16.9 `user-auth-zolexora` Duplicates Password/Scrypt/Email Logic from `@zolexora/utils` (`Low`)
- **Location**: `WorkSpace/user-auth-zolexora/src/index.ts:25-65`
- **Issue**: Reimplements `normalizeEmail`, `validatePassword`, `hashPassword`, and `verifyPassword` locally instead of using `@zolexora/utils`.

### 16.10 `user-auth-firebase/src/state-machine.ts` Duplicates `auth-functions` & Imports Node `crypto` (`Medium`)
- **Location**: `WorkSpace/user-auth-firebase/src/state-machine.ts:1-95` vs `WorkSpace/auth-functions/src/state-machine.ts:1-95`
- **Issue**: Exact 95-line duplicate of `RegistrationStateMachine` that imports Node-only `"crypto"` inside a browser/React Native SDK package.

### 16.11 `user-auth-firebase/src/client.ts` URL Check & Extra `RequestInit` Properties (`Low`)
- **Location**: `WorkSpace/user-auth-firebase/src/client.ts:26,56-69`
- **Issue**: `!input.startsWith("http")` skips `baseUrl` for relative paths starting with `http` (e.g. `http-logs`); spreads `organisationId`/`zolexoraId`/`skipAuth` onto `fetch` `RequestInit`.

### 16.12 `auth-functions` `generateZolexoraId()` Duplicates `@zolexora/utils` (`Low`)
- **Location**: `WorkSpace/auth-functions/src/index.ts:20-25`
- **Issue**: Uses `Math.random()` and `ZX-XXXX-XXXX-XXXX` legacy format instead of `@zolexora/utils` handles.

---

## 17. Phase 2 Line-by-Line: `Applications/{Authguard,Myaccount,Admincore}`

### 17.1 Unvalidated `return_to` Query Param Allows `javascript:` XSS & Open Redirect in `Myaccount` (`High`)
- **Location**: `Applications/AuthGuard/Myaccount/src/pages/SignInPage.tsx`
- **Issue**: `returnTo = searchParams.get('return_to') || ''` is returned verbatim by `backTarget` and bound directly to `<a href={backTarget}>`. An attacker can craft `/authentication?return_to=javascript:...` (stored/reflected XSS on click) or `/authentication?return_to=https://evil.example` (open redirect).
- **Fix**: Validate `return_to` with `new URL(...)` allowing only `https:`/`http:` protocols and `*.zolexora.com` / `localhost` origins (or relative `/` paths starting with a single `/`), falling back to `'/'`.

### 17.2 `Admincore` CORS Middleware Missing `allow_credentials` & `PATCH` Method (`Low`)
- **Location**: `Applications/Admincore/backend/app/main.py:45-51`
- **Issue**: `allow_methods` lists `["GET", "POST", "PUT", "DELETE"]` (omitting `PATCH` / `OPTIONS`) when `CORS_ORIGINS` is set for local `next dev`.

---

## 18. Phase 3 Line-by-Line: `Applications/FleetCores` (Zolexora FleetCores)

### 18.1 Unvalidated HTTP Fallback in `download_document_bytes()` (SSRF Surface) (`Medium`)
- **Location**: `Applications/FleetCores/fleet-services/backend/app/core/storage.py:101-125`
- **Issue**: If `url` does not match `R2_PUBLIC_BASE_URL` (or R2 `get_object` raises), `download_document_bytes()` falls back to `httpx.AsyncClient(timeout=20.0, follow_redirects=True).get(url)` without allowlisting schemes/hosts or blocking private/metadata IP ranges.
- **Fix**: Restrict HTTP fallback to explicit allowlisted public CDN/storage hosts (and `https://` only) or disable `follow_redirects`.

### 18.2 `fleet-admin` `getSessionToken()` Lacks `typeof window` Guard & Differs from `fleet-webapp` Tab-Scoped Storage (`Low`)
- **Location**: `Applications/FleetCores/applications/fleet-admin/src/lib/session.ts:4-10` vs `Applications/FleetCores/applications/fleet-webapp/src/lib/session.ts:47-61`
- **Issue**: `fleet-admin` reads `localStorage` directly without a `typeof window !== 'undefined'` guard (while `fleet-webapp` uses tab-scoped `sessionStorage` and purges `localStorage`).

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
