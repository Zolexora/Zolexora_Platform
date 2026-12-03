# Zolexora Platform

Monorepo for every Zolexora product plus the shared identity, admin and library code they use. pnpm workspace + Turborepo; each product runs as its own Docker Compose stack.

## Products

| Product | Path | What it is | Stack | Local gateway |
| --- | --- | --- | --- | --- |
| Zolexora Shop | `Applications/ShopCraft` | Multi-storefront e-commerce (Zolexora Shop, Mahila Madel) + seller and admin portals | FastAPI, Next.js, Expo | :3079 |
| The Textile Care | `Applications/CleanWave` | Multi-tenant white-label laundry platform (customer, seller, driver, admin apps) | FastAPI, Next.js, Expo | :3080 |
| FleetCores | `Applications/FleetCores` | Transport management (web, admin, mobile) | FastAPI, Vite, Expo | :3090 |
| Zolexora IMS | `Applications/POSLedger` | Multi-tenant inventory management | FastAPI, SQLite, Vite | :3072 |
| Zolexora ERP | `Applications/ERPengine` | ERP on Frappe/ERPNext (submodules) + Zolexora Frappe apps | Frappe, MariaDB | :8080 |
| Zolexora IronClub | `Applications/CoreOrbit` | Gym & health-club management (admin, manager, marketing, member apps) | FastAPI, Vite, Expo | :8085 |
| Rento Easy | `Applications/RentoEasy` | Property rental (tenant, owner, admin portals) | NestJS, Prisma, Vite | :3076 |
| Zolexora AppSuite | `Applications/LaunchPad` | Client intake + dev-team console for commissioned apps | Next.js, Express | :3070 |
| Zolexora AI | `Applications/Shreemati` | Multi-agent "Swarm Factory" that turns requirements into codebases | FastAPI, Celery, Vite | :3091 |
| Zolexora Engage | `Applications/Engagehub` | WhatsApp dispatch for driver duty sheets | Express, Vite, Supabase | :3077 |
| ClarityFi | `Applications/MoneyCore` | Privacy-first personal finance + lifestyle tracker | Expo, Express | :3110 |
| Maun Kavach | `Applications/Maunguard` | Encrypted messenger (Android client + Node backend + web) | Kotlin, Node, Vite | :3071 |

Shared: `Applications/AuthGuard` (central identity `Authservice/` :3081 + `Myaccount/` :3082), `Applications/Admincore` (:3095), `WorkSpace/*` (shared libraries). Every product uses `apps/` (frontends, mobile) + `services/` (backends) + `packages/`. Full layout, naming and dependency rules: [Documents/architecture.md](Documents/architecture.md). All host ports: [Documents/ports.md](Documents/ports.md).

## Getting started

Prerequisites: Docker + Compose, Node 20+, pnpm 9 (`corepack enable`), Python 3.12 for FastAPI backends, and the Infisical CLI.

```bash
git submodule update --init --recursive   # ERP upstream (frappe, erpnext, payments)
pnpm install
infisical login                           # required: Infisical is the only secret source
./CmdHelper/setup/start.sh                  # interactive: pick product(s) to run in Docker
```

Per-product commands are in root `package.json`, e.g.:

```bash
pnpm docker:fleetcores:start      # start|stop|restart|build|pull|logs|status
# same for: suite (AppSuite), admin (Platform Admin), ai, clarityfi, engage, erp, ims,
#           ironclub, shop, maunkavach, rentoeasy, ttc (The Textile Care)
pnpm dev:fleetcores               # dev server without Docker
pnpm docker:clean          # safe cleanup; pnpm docker:prune for deep cleanup (keeps devcontainer)
```

Stacks pull prebuilt images from `ghcr.io/zolexora/zolexora-<product>-<service>` (published by `.github/workflows/zolexora-<product>-docker.yml`) and only build when the image is missing. Add Docker scripts for a new product with `bash CmdHelper/dev/scaffold-product-docker.sh <product>`.

## Secrets

Infisical is the only secret source: no `.env` files, no templates, no fallback ([ADR 0003](Documents/architecture/adrs/0003-secrets-management-infisical.md)). Each product's `.infisical.json` names its folder, and every start script runs through `CmdHelper/setup/with-infisical.sh`, which stops if you are not logged in. Required key names per product: [Documents/secrets.md](Documents/secrets.md). Run `pre-commit install` to enable the gitleaks hook.

## Tests

```bash
pnpm test                     # vitest for the shared runtime packages (api-shield, auth-functions, user-auth-*)
pnpm test:auth:service        # auth-service E2E (TestRunner/e2e/auth-service/README.md)
bash TestRunner/e2e/fleetcores/run_all.sh # FleetCores E2E
```

Product backends have their own `pytest` suites under each product.

## Docs

- [Documents/architecture.md](Documents/architecture.md): layout, dependency rules, platform vs product boundaries
- [Documents/project-tree.md](Documents/project-tree.md): full project tree (file paths)
- [Documents/ports.md](Documents/ports.md): host port registry
- [Documents/secrets.md](Documents/secrets.md): Infisical folders and key names per product
- [Documents/architecture/adrs/](Documents/architecture/adrs/): decisions
- [Documents/architecture/infrastructure/](Documents/architecture/infrastructure/): infrastructure strategy
- [CmdHelper/README.md](CmdHelper/README.md): scripts
- [AGENTS.md](AGENTS.md) and [.agents/rules/](.agents/rules/): rules for AI agents
- Product docs: `Applications/<Product>/README.md` and `Applications/<Product>/docs/`
