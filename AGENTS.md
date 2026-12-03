# Zolexora Platform — AI Agent Operational Guidelines

This repository is a Turborepo/pnpm monorepo housing the Zolexora ecosystem products and services. All AI agents working in this workspace must adhere to these directives.

---

## 1. Monorepo Organization

- **`WorkSpace/`**: All shared libraries and configs, one folder per `@zolexora/<folder>` package (e.g. `design-system`, `utils`, `tsconfig`, `api-shield`, `auth-client`, `user-auth-firebase`).
- **`Applications/`**: Everything deployable. Fleetcores uses the product-specific layout `applications/`, `documentation/`, `fleet-services/`, and `CmdHelper/`; other products retain their documented layouts.
  - **Cross-product apps**: `Applications/AuthGuard` (`Authservice/` + `Myaccount/`), `Applications/Admincore`.
  - **Products**: Independent vertical products under `Applications/<Product>/` (`FleetCores`, `POSLedger`, `ShopCraft`, `ERPengine`, `CoreOrbit`, `CleanWave`, `LaunchPad`, `Shreemati`, `Engagehub`, `MoneyCore`, `Maunguard`, `RentoEasy`, `Postcread`). Most use `apps/`, `services/`, `packages/`, `scripts/`, and `docs/`; FleetCores uses `applications/`, `fleet-services/`, `documentation/`, and `CmdHelper/` — see [Documents/architecture.md](Documents/architecture.md#product-layout).
- **`.github/`**: Workflows are named `<product-folder>-<purpose>.yml` (e.g. `fleetcores-docker.yml`, `textile-care-ci.yml`); image builds call `reusable-docker-ghcr.yml`; shared steps live in `.github/actions/` (`setup-node`, `setup-python`, `docker-login`, `infisical`, `notify`).
- **Naming**: npm packages `@zolexora/<product>-<app>`; GHCR images `ghcr.io/zolexora/zolexora-<product>-<service>`. For user-named files/folders, keep names short (**8–12 letters**; never rename tool-mandated files like `.infisical.json`) — see [.agents/rules/naming-convention.md](file:///.agents/rules/naming-convention.md).
- **`CmdHelper/`**: Monorepo orchestration scripts (`CmdHelper/dev/`, `CmdHelper/setup/`, `CmdHelper/docker/`).
- **`SystemOps/`**: Shared Dockerfiles, nginx gateway image, database schemas/migrations, Supabase config.
- **`TestRunner/e2e/`**: Cross-product E2E suites (`auth-service`, `fleetcores`).
- **`.agents/`**: Customization system containing rules (`.agents/rules/`), skills (`.agents/skills/`), and MCP server configs (`.agents/mcp.json`).
- **Full file map**: [Documents/project-tree.md](Documents/project-tree.md) (regenerate with `python3 CmdHelper/dev/project-tree.py` after moving folders).
- **Tooling**: one pnpm workspace + one root `turbo.json` and `pnpm-lock.yaml`; no nested lockfiles. Product `tsconfig.base.json` extends `@zolexora/tsconfig/base.json`. Dependency rules: [Documents/architecture.md](Documents/architecture.md#dependency-rules).
- **Ports**: [Documents/ports.md](Documents/ports.md) is the host port registry; never bind host `5432`; update the registry in the same change that adds or moves a port.

---

## 2. Docker, GHCR & Product Script Standards

When creating, updating, or debugging Docker infrastructure for any product:

1. **Follow the Rule**: Adhere strictly to [.agents/rules/docker-product-standards.md](file:///.agents/rules/docker-product-standards.md).
2. **Images are built only in GitHub CI, never locally**: no `build:` blocks in compose, no `docker build` / `compose build` / `--build` in scripts. CI (`reusable-docker-ghcr.yml`) builds every image with the monorepo root (`.`) as context; Dockerfiles use root-relative paths (e.g. `COPY Applications/<Product>/...`).
3. **Pull, then start**: startup scripts run a strict `docker compose pull` and then `up -d`. A failed pull stops with a message (run the product's image workflow / log in to GHCR); never fall back to building or `--ignore-pull-failures`.
4. **GHCR Image & Pull Policy** in every `compose.yaml`:
   ```yaml
   image: ${PRODUCT_SERVICE_IMAGE:-ghcr.io/zolexora/zolexora-<product>-<service>:latest}
   pull_policy: missing
   ```
5. **Standard Subcommands**:
   Every product's Docker start helper (FleetCores: `Applications/FleetCores/CmdHelper/docker-run.sh`; other products: `Applications/<Product>/scripts/docker-start.sh`) wraps `CmdHelper/docker/product-stack.sh` and supports:
   `start`, `stop`, `restart`, `pull`, `status`, `logs`.
6. **Standard Package Scripts**:
   Register `docker:<product>:{start|stop|restart|pull|logs|status}` in root `package.json`.
7. **Automate with Scaffolder**:
   When adding a new product or scripts, run:
   ```bash
   bash CmdHelper/dev/scaffold-product-docker.sh <Product>   # e.g. FleetCores
   ```
8. **Safe Cleanup (Never use raw `docker system prune -a`)**:
   - `pnpm docker:clean`: Fast, safe cleanup of stopped containers, unused networks, and dangling build cache.
   - `pnpm docker:prune`: Deep cleanup (equivalent to `prune -a`) that reclaims maximum disk space while strictly safeguarding DevContainer images (`vsc-*`), volumes (`vscode`), and workspace state.

---

## 3. Secret Management (Infisical only)

- **Infisical is the ONLY source of truth — even for CI and tests.** Strictly **no placeholders, no fallbacks (`${VAR:-default}`, `os.environ.setdefault`), no hardcoded test env vars or stub credentials, and no `.env` / `.env.example` files** anywhere in code, tests, Compose, or workflows. See [.agents/rules/infisical-only.md](file:///.agents/rules/infisical-only.md), [ADR 0003](Documents/architecture/adrs/0003-secrets-management-infisical.md), and [Documents/secrets.md](Documents/secrets.md).
- **One entry point:** locally run anything needing env/secrets via `bash CmdHelper/setup/with-infisical.sh <product-dir> <command>`; in GitHub Actions load them strictly via `./.github/actions/infisical`.
- **Fail fast and report:** if an Infisical folder, key, or GitHub Actions secret is missing, stop and tell the developer what needs to be added in Infisical or GitHub instead of working around it.
- **No Plaintext Leaks**: Never commit decrypted secrets or print secret values into chat or console logs (key names are fine).

---

## 4. Universal Design System

- All web apps use the shared `@zolexora/design-system` package. The canonical theme and color tokens live only in `WorkSpace/design-system/src/tokens.css`.
- Every web app imports `@zolexora/design-system/tokens.css` before app-specific CSS and uses its semantic variables (`--page-bg`, `--surface`, `--ink`, `--muted`, `--border`, `--accent`, and related tokens).
- Theme providers toggle both the `dark` class and `data-theme="dark"` on `<html>`, persist the user's choice, and respect the system preference on first visit.
- When a theme or color change is requested, update the shared package first and validate consumers; do not patch only the current app or add duplicate token blocks.
- Product-specific colors need an explicit exception documented in [Documents/architecture.md](Documents/architecture.md#universal-design-system).
- Full operating instructions: [.agents/rules/universal-design-system.md](file:///.agents/rules/universal-design-system.md).

---

## 5. Antigravity & Agent Tooling Protocols

- **Zero Polling**: Never run terminal polling loops waiting for processes. Antigravity wakes up reactively upon task completion.
- **No `sleep`**: Use the native `schedule` tool instead of running `sleep` in terminal commands.
- **Clickable File Links**: Always use GitHub-style markdown file links with the `file://` scheme and basenames (e.g. [package.json](file:///package.json)).
- **Ponytail Minimalism**: Write the simplest, shortest solution that works. Defer unnecessary abstractions, prefer stdlib and native platform features.
