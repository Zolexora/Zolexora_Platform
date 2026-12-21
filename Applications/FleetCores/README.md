# Zolexora Fleetcores

## Getting Started

```bash
pnpm install
infisical login          # one-time; secrets come only from Infisical
```

---

## Secrets & Environment Variables

**Infisical is the only secret source.** No `.env` files are read, and there is no dotenvx or Bitwarden step.

Every command that needs secrets runs through one wrapper:

```bash
# Run from the repository root.
bash CmdHelper/setup/with-infisical.sh Applications/FleetCores <command>
```

It injects every secret under one Infisical folder tree, recursively (env from `INFISICAL_ENV`, default `dev`):

| Project | Path | Sub-folders |
|---|---|---|
| Zolexora_Platform (`c4ac7d07-…`) | `/FleetCores` | `Cache_And_Async/Redis`, `Database/Postgres_Database`, `Object_Storage`, `Media_CDN/Cloudinary`, `Core_Application`, `Payment_Gateway`, `Cloudflare`, `Docker_Images` |

FleetCores secrets use FleetCores-prefixed keys, including `DATABASE_ZOLEXORA_FLEETCORES_*`, `FLEETCORES_PRODUCT_KEY`, and `FLEETCORES_AUTH_SERVICE_URL`. Rename the existing `/FleetCores` development keys in Infisical before starting services with the new code.

AuthGuard product scopes and permission keys are now `fleetcores`. Apply the central AuthGuard database migration before deploying this code:

```bash
bash CmdHelper/db/migrate-auth-fleetcores.sh
```

If Infisical isn't installed or authenticated, the wrapper exits with an error. There is no fallback and no `.env` file.

### Authentication (Zolexora auth service)

FleetCores has no auth of its own: every app signs in through `Applications/AuthGuard/Authservice`, like Admincore.

| App | Login | Vault keys |
|---|---|---|
| fleet-webapp | `/authentication` opens the shared MyAccount OAuth2 PKCE page for personal users, organisation owners, and FleetCores members; `/auth/callback` returns to FleetCores | `FLEETCORES_AUTH_SERVICE_PUBLIC_URL`, `MYACCOUNT_PUBLIC_URL`, `VITE_API_BASE_URL` |
| fleet-admin | Platform-admin OAuth2 PKCE through MyAccount and AuthGuard | `FLEETCORES_AUTH_SERVICE_PUBLIC_URL`, `MYACCOUNT_PUBLIC_URL` |
| fleet-corporate | Corporate app (`Zolexora Fleetcores Corporate`); Track 2 employee login (Turnstile in a WebView, token in the device keystore) | `FLEETCORES_AUTH_SERVICE_PUBLIC_URL`, `FLEETCORES_TURNSTILE_SITE_KEY`, `EXPO_PUBLIC_API_BASE_URL` |
| yatraago-user | User app (`YatraaGo`; currently shares the existing mobile workflows) | `FLEETCORES_AUTH_SERVICE_PUBLIC_URL`, `FLEETCORES_TURNSTILE_SITE_KEY`, `EXPO_PUBLIC_API_BASE_URL` |
| yatraago-capt | Rider app (`YatraaGo Captain`; currently shares the existing mobile workflows) | `FLEETCORES_AUTH_SERVICE_PUBLIC_URL`, `FLEETCORES_TURNSTILE_SITE_KEY`, `EXPO_PUBLIC_API_BASE_URL` |
| backend | Checks every bearer token with the auth service's `/api/v1/auth/me` (30 s cache) | `FLEETCORES_AUTH_SERVICE_URL` |

- Platform admins are the auth service's `is_platform_admin` users.
- Employees (tokens with a ZX-ORG id) work in the FleetCores workspace a platform admin linked to that ZX-ORG (`PUT /api/v1/admin/organisations/{id}/zolexora-org`); their membership is created on first sign-in.
- Drivers on mobile are matched to their driver record by email (`GET /api/v1/drivers/me`).
- The operations WebSocket takes the token in its first message (`{"type":"auth","token":...}`), never in the URL.
- The auth service must list the FleetCores origins in `CORS_ORIGIN` and their hostnames in `TURNSTILE_EXPECTED_HOSTNAMES`.

### Running

```bash
pnpm start:fleetcores       # local dev (backend + web + admin) via CmdHelper/local-start.sh
pnpm docker:fleetcores:start       # Docker stack via CmdHelper/docker-run.sh
pnpm dev:fleetcores:api:infisical  # backend only
pnpm dev:fleetcores:mobile:c      # Corporate mobile app
pnpm dev:fleetcores:mobile:u      # User mobile app
pnpm dev:fleetcores:mobile:r      # Rider mobile app
```

`NODE_ENV` controls backend strictness: `development` / `test` enable `/docs`; anything else (including unset) runs in production mode.
