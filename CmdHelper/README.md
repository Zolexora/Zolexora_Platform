# Platform Scripts

Global automation scripts for the Zolexora Platform monorepo, organised by concern.

---

## Directory Layout

```
CmdHelper/
├── audits/
│   └── codebase-audit.sh                  # Repository health & compliance audit
├── auth/
│   └── assign-admin.py                    # Grant platform-admin role to a user
├── db/
│   ├── auth-service-schema.sql            # Central auth-service schema
│   ├── auth-service-require-member-role.sql # Remove roleless members; enforce valid roles
│   ├── auth-service-migrate-fleetcores.sql # Rename AuthGuard scopes and permissions
│   ├── migrate-auth-fleetcores.sh          # Apply the migration through Infisical
│   ├── migrate-schemas.sql
│   └── stress_test_render_postgres.py
├── dev/
│   ├── project-tree.py                    # Regenerates Documents/project-tree.md
│   ├── scaffold-product-docker.sh         # docker-start.sh + root docker:<product>:* scripts (--check to audit)
│   ├── setup-cli-ecosystem.sh             # `pnpm cli:setup` / `ecosystem:setup`
│   ├── setup-devcontainer.sh              # Provisions .venv, Frappe symlinks (run manually)
│   └── start-all-products-dev.sh          # Starts all product dev servers in background
├── docker/                                # Container shims (used by Dockerfile / compose.yaml)
│   ├── configure-frappe-common-site.sh    # Injects DB/Redis URLs into bench config at container start
│   ├── prune-except-devcontainer.sh       # `pnpm docker:prune`: deep prune that keeps devcontainer images/volumes
│   └── yarn-wrapper.sh                    # Thin yarn shim bind-mounted into the frontend container
├── ports/
│   ├── patch-frontend-dev-ports.js        # Patches Vite/Next.js dev ports in package.json
│   └── patch-backend-service-ports.py     # Patches backend service ports across products
└── setup/
    ├── infisical-init.sh                  # One-time Infisical CLI login/setup
    ├── start.sh                           # Universal interactive / CLI startup orchestrator
    └── with-infisical.sh                  # Only secret entry point: with-infisical.sh <product-dir> <command>
```

---

## Product-Specific Scripts

Product-specific deployment, lifecycle, and testing scripts are located in their respective product directories under `Applications/<Product>/scripts/`:

| Product | Canonical Path | Key Scripts |
|---|---|---|
| **ClarityFi** | [`Applications/MoneyCore/scripts/`](../Applications/MoneyCore/scripts/) | `verify-tunnel.js` |
| **RentoEasy** | [`Applications/RentoEasy/scripts/`](../Applications/RentoEasy/scripts/) | `migrate-prisma-codespaces.sh` |
| **The Textile Care** | [`Applications/CleanWave/scripts/`](../Applications/CleanWave/scripts/) | `start-docker.sh`, `start-local.sh` |
| **Zolexora AI** | [`Applications/Shreemati/scripts/`](../Applications/Shreemati/scripts/) | `deploy-azure.sh`, `seed-ai-memory.sh`, `setup-azure-resources.sh` |
| **Zolexora Engage** | [`Applications/Engagehub/scripts/`](../Applications/Engagehub/scripts/) | `start-project.sh`, `start-web-dev.sh`, `run-post-merge-hooks.sh` |
| **Zolexora ERP** | [`Applications/ERPengine/scripts/`](../Applications/ERPengine/scripts/) | `bootstrap-frappe-site.sh`, `backup-frappe-site.sh`, `restore-frappe-site.sh`, `schedule-daily-backup.sh`, `check-frappe-stack-health.sh`, `report-frappe-stack-status.sh`, `cleanup-workspaces.py`, `tests/` |
| **Zolexora IMS** | [`Applications/POSLedger/scripts/`](../Applications/POSLedger/scripts/) | `setup.sh`, `deploy.sh`, `check-health.sh`, `db-ops.sh`, `docker-start.sh`, `menu.sh`, `run-all-tests.sh`, `mcp-payments-server.py` |
| **Zolexora IronClub** | [`Applications/CoreOrbit/scripts/`](../Applications/CoreOrbit/scripts/) | `dev.sh`, `test.sh` |
| **Zolexora Shop** | [`Applications/ShopCraft/scripts/`](../Applications/ShopCraft/scripts/) | `check-openapi-drift.sh`, `generate-openapi.py`, `validate-doc-links.py`, `verify-workspace.mjs` |
| **Every product** | `Applications/<Product>/scripts/` | `docker-start.sh` (start, stop, restart, pull, status, logs) |
| **Zolexora Fleetcores** | [`Applications/FleetCores/CmdHelper/`](../Applications/FleetCores/CmdHelper/) | `docker-start.sh`, `local-start.sh` |

---

## Quick Reference

### FleetCores AuthGuard Scope Migration

Run once against the AuthGuard `dev` database before deploying FleetCores code that uses the canonical product scope:

```bash
bash CmdHelper/db/migrate-auth-fleetcores.sh
```

### Zolexora ERP Operations

```bash
./Applications/ERPengine/scripts/bootstrap-frappe-site.sh            # First-time site setup
./Applications/ERPengine/scripts/backup-frappe-site.sh               # Create verified backup
./Applications/ERPengine/scripts/restore-frappe-site.sh <backup-dir> # Restore from backup
./Applications/ERPengine/scripts/check-frappe-stack-health.sh        # Health check all services
./Applications/ERPengine/scripts/report-frappe-stack-status.sh       # Operational status report
```

### Zolexora ERP Tests

```bash
ZOLEXORA_ALLOW_DESTRUCTIVE_DR=1 ./Applications/ERPengine/scripts/tests/test-disaster-recovery.sh
ZOLEXORA_ALLOW_CLEAN_SITE_TEST=1 ./Applications/ERPengine/scripts/tests/test-payments-clean-site.sh
RUN_UPGRADE_BUILD=1 ./Applications/ERPengine/scripts/tests/test-upgrade-validation.sh
```

### Developer Environment

```bash
./CmdHelper/dev/setup-devcontainer.sh       # Run manually after the container is created
./CmdHelper/dev/start-all-products-dev.sh   # Start all product dev servers
./CmdHelper/setup/start.sh                  # Universal stack orchestrator
```

### Port Utilities

Allocates and patches unique ports across all Zolexora Platform products to avoid conflicts during local multi-app development.

| Script | Purpose | Runtime |
|---|---|---|
| [`patch-frontend-dev-ports.js`](ports/patch-frontend-dev-ports.js) | Patches Vite/Next.js dev ports in frontend `package.json` files (3031, 3041, 3051, 3101, etc.) | `node CmdHelper/ports/patch-frontend-dev-ports.js` |
| [`patch-backend-service-ports.py`](ports/patch-backend-service-ports.py) | Recursively patches backend service ports (replaces 8000/8001 with 4010–4100) across product backends | `python3 CmdHelper/ports/patch-backend-service-ports.py` |
