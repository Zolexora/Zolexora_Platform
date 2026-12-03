# Architecture

## Monorepo

One pnpm workspace (root `pnpm-workspace.yaml`) orchestrated by Turborepo. Products link shared code with `workspace:*`; there are no nested lockfiles or workspaces.

| Path | Holds |
| --- | --- |
| `Applications/<Product>/` | One deployable product each (`FleetCores`, `POSLedger`, `ShopCraft`, `ERPengine`, `CoreOrbit`, `CleanWave`, `LaunchPad`, `Shreemati`, `Engagehub`, `MoneyCore`, `Maunguard`, `RentoEasy`, `Postcread`): its applications, services, product-local packages, `compose.yaml`, Dockerfiles, scripts, docs. FleetCores specifically uses `applications/`, `documentation/`, `fleet-services/`, and `CmdHelper/`. |
| `Applications/` | Cross-product apps: `Applications/AuthGuard` (`Authservice/` on :3081 + `Myaccount/` on :3082) and `Applications/Admincore` (FastAPI `backend/` + `frontend/`). |
| `WorkSpace/` | All shared code, one folder per npm package (`@zolexora/<folder>`): `design-system` (web theme tokens), `api-contracts`, `auth-client`, `utils`, `tsconfig`, `eslint-config`, `api-shield` (Cloudflare Worker), `user-auth-firebase` (Firebase login SDK), `user-auth-zolexora` (Postgres + Resend email/password auth, used by AppSuite), `auth-functions` (Firebase Cloud Functions). |
| `SystemOps/` | Shared Dockerfiles (`containers/docker`), the shared nginx gateway image (`containers/compose`), database schemas/migrations (`database`, used by `supabase/`), cloud specs (`cloud`). |
| `CmdHelper/` | Repo-wide dev/setup/docker scripts (see `CmdHelper/README.md`). |
| `TestRunner/e2e/` | Cross-product E2E suites (`auth-service`, `fleetcores`). |

### Product layout

Every product uses the same top-level folders:

```
apps/<category>/<product>/
  apps/        frontends and mobile/desktop clients (web, admin, android, expo apps, edge workers)
  services/    backends and APIs (FastAPI, Express, NestJS, Frappe apps)
  packages/    product-local shared code (types, API clients, UI)
  scripts/     docker-start.sh (start|stop|restart|build|pull|status|logs) + product scripts
  docs/        product docs (brand master images in docs/branding/)
  infra/       optional: deploy targets (Bicep, Fly, Render, Koyeb, Cloudflare Pages)
  contracts/   optional: machine-checked API specs (OpenAPI, ERP event schemas)
  compose.yaml, Dockerfile.*, nginx.conf, nginx-conf.d/, other container files, .infisical.json, README.md
```

FleetCores is the documented exception: it uses `applications/`, `fleet-services/`,
`documentation/`, and `CmdHelper/` for the equivalent directories.

Build tooling is root-only: one `turbo.json` (products run `turbo run <task> --filter='./**'`), and product `tsconfig.base.json` files extend `@zolexora/tsconfig/base.json`, keeping only product-specific options and `paths`.

Product notes: ERP's Frappe apps (including the `frappe`/`erpnext`/`payments` submodules) live in `services/frappe/`; IMS shares Python helpers via `services/shared/`; AppSuite's SQL schemas are in `services/backend/sql/`; Zolexora AI's Python package is `services/api/backend/`; Maun Kavach's Android app is `apps/android/` (Gradle wrapper stays at the product root).

npm packages are named `@zolexora/<product>-<app>` (e.g. `@zolexora/fleet-webapp`, `@zolexora/textile-care-admin-web`); product root packages are `@zolexora/<product>`. GHCR images are `ghcr.io/zolexora/zolexora-<product>-<service>`, built by `.github/workflows/zolexora-<product>-docker.yml`.

All Docker builds use the repo root as context (`context: ../../../`, `dockerfile: apps/<category>/<p>/Dockerfile.<svc>`); see `.agents/rules/docker-product-standards.md`.

## Dependency rules

1. Products may depend on `packages/*`.
2. `packages/*` never depend on a product.
3. A product never imports another product's internals; cross-product calls go through API contracts (`@zolexora/api-contracts`) or events.
4. A new shared package must replace code already duplicated in at least two products. After migrating, delete the local copy.
5. Breaking changes to a shared package must be validated against every consumer.

## Universal design system

`WorkSpace/design-system` (`@zolexora/design-system`) owns the shared web theme
contract. Its `src/tokens.css` file is the single source of truth for Zolexora's
semantic colors and light/dark values. Web apps import that file and build their
components from its variables; they do not maintain a second palette or copy the
token declarations locally.

The required semantic variables are `--page-bg`, `--surface`, `--surface-solid`,
`--surface-soft`, `--ink`, `--muted`, `--border`, `--accent`, `--accent-soft`,
and `--ring`. A web theme provider sets both `dark` and `data-theme="dark"` on
the document root. Native apps map these same semantic roles into their platform
theme APIs.

Theme changes therefore follow one path: edit the shared token package, validate
all web consumers, and document any intentional product-specific exception. The
agent rule in `.agents/rules/universal-design-system.md` is normative for all
future UI work. Existing product-local palettes are legacy migration work: when
an app's UI is changed, its entry CSS must adopt the shared package instead of
adding more local tokens. They must not be treated as a reason to fork the
canonical Zolexora palette.

## What belongs in the platform

Platform-level (shared by all products): identity and authentication, organizations/memberships, product entitlements, Zolexora's own subscription billing, notifications delivery, custom domains/routing, cross-product webhooks, security audit logging. These are exposed through language-agnostic contracts (REST/events), because products span Python (FastAPI, Frappe), Node and Kotlin. Products never query platform databases directly.

Stays inside a product (never extracted):

- ERP business domains: accounting/GL, B2B/B2C invoicing, inventory, logistics, selling/CRM, manufacturing, and their data (orders, customers, items, invoices, payroll).
- Fine-grained business permissions (the platform only answers "may this org use product X?").
- Integrations that serve a single product (e.g. ERP bank reconciliation lives in `Applications/ERPengine/services/frappe/zolexora_integrations/`).

## Tenant naming

"Tenant" means a *renter* in Rento Easy and a *customer* in The Textile Care, so platform contracts use `organization_id` / `workspace_id` for B2B partitions and never a generic `tenant_id`.

## Identity

Two auth tracks (unified `zolexora_accounts` user/organisation/member + platform admin) are served by `Applications/AuthGuard` (`Authservice/` + `Myaccount/`); see [architecture/adrs/0006-v2-unified-accounts-central-sso.md](architecture/adrs/0006-v2-unified-accounts-central-sso.md) and the E2E spec in [`TestRunner/e2e/auth-service/README.md`](../TestRunner/e2e/auth-service/README.md).

## Further reading

- Decisions: [architecture/adrs/](architecture/adrs/)
- Infrastructure strategy (databases, deployment, API security, sharding): [architecture/infrastructure/](architecture/infrastructure/)
- Project tree: [project-tree.md](project-tree.md)
- Ports: [ports.md](ports.md)
- Secrets: [secrets.md](secrets.md)
