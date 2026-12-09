---
name: fleetcores-monorepo
description: Runbooks and architecture guidelines for Zolexora Fleetcores (Applications/FleetCores), covering Vite + React 19 frontends, Expo mobile, FastAPI + SQLAlchemy + Alembic backend, PostgreSQL RLS, Infisical secrets, and GHCR Docker Compose.
---

# Zolexora Fleetcores Guide

This skill provides procedures for navigating, building, running, and modifying **Zolexora Fleetcores** at [Applications/FleetCores](file:///workspaces/Zolexora_Platform/Applications/FleetCores).

## Architecture

- **`applications/fleet-webapp`**: Core FleetCores & Client Portal SPA (Vite 6, React 19, Tailwind CSS v4, `@zolexora/auth-client`). Dev port `3031`.
- **`applications/fleet-admin`**: Platform Admin SPA (Vite 6, React 19, Tailwind CSS v4, `@zolexora/auth-client`). Dev port `3032`.
- **`applications/fleet-corporate`**: Corporate mobile app (Expo SDK 54, React Native 0.81, Expo Router); retains the existing EAS project and native identifiers.
- **`applications/yatraago-user`**: User mobile app starter with separate Expo and native identifiers.
- **`applications/yatraago-capt`**: Rider mobile app starter with separate Expo and native identifiers; store name TBD.
- **`fleet-services/backend`**: FastAPI + SQLAlchemy 2 (asyncpg) + Alembic + Dramatiq/Redis API. Port `4031:4030`.
- **`compose.yaml`** & **`nginx-conf.d/`**: Production GHCR images (`pull_policy: missing`, no `build:` blocks) behind Nginx on port `3090`.

## Essential Commands (from monorepo root)

All secret-dependent commands inject Infisical (`/FleetCores`) via `CmdHelper/setup/with-infisical.sh`:
- **Start local dev**: `pnpm start:fleetcores` (starts backend on `4031`, `fleet-webapp` on `3031`, `fleet-admin` on `3032`)
- **Start mobile dev**: `pnpm dev:fleetcores:mobile:c|u|r` (User/Rider currently share the Corporate workflow starter)
- **Start Docker stack**: `pnpm docker:fleetcores:start` (Nginx gateway on `http://localhost:3090`)
- **Build frontends**:
  - `pnpm --filter "@zolexora/fleet-webapp..." build`
  - `pnpm --filter "@zolexora/fleet-admin..." build`
  - `pnpm --filter @zolexora/fleet-corporate run typecheck`
  - `pnpm --filter @zolexora/yatraago-user run typecheck`
  - `pnpm --filter @zolexora/yatraago-capt run typecheck`
- **Backend tests**: `pnpm --filter @zolexora/fleetcores run test:backend` (runs pytest via Infisical)

## Bookings Schema (post-refactor — migrations `f10000000028` & `g10000000029`)

The `bookings` table was refactored in `f10000000028_bookings_refactor_merge_requests.py` and `g10000000029_merge_rosters_rename_route_info.py`. Key changes:

| Old | New / Notes |
|---|---|
| `organisation_id` | `service_provider_id` — always the SP's org ID |
| `vendor_id` (top-level) | **Removed** — vendor resolved from vehicle/driver assignments only |
| `booking_request_id` | **Removed** — `booking_requests` table dropped; merged into `bookings` |
| `shift_rosters` (table) | **Removed** — merged into `bookings` (`is_template=True`, `status='TEMPLATE'`, `route_code`, `route_name`, `shift_label`, `shift_time`, `duration_minutes`, `weekdays`, `default_driver_id`, `default_vehicle_id`, `active`); generated bookings set `parent_booking_id` |
| `pickup_address`, `drop_address`, `pickup_lat/lng`, `drop_lat/lng` | Stored inside `route_info` JSONB (`.get("pickup_address")`, `.get("drop_address")`, etc.) |
| `passenger_info` | Renamed to `route_info` JSONB; holds route + `passengers[]` / `cargo_items[]` |
| `cargo_info` (JSONB column) | **Removed** — cargo fields (`cargo_items[]`, `weight_kg`, `material`) also live in `route_info` JSONB |
| `commercial_terms` | **Removed** |
| `created_at`, `updated_at`, `created_by_user_id` | **Removed** — replaced by `audit_timestamps` JSONB array (`[{event, at, user_id}]`) |
| `expected_completion_datetime` | Renamed to `drop_datetime` |
| `estimated_pricing` | **Removed** — no longer in schema, booking field presets, or frontend |
| `rate_card_version_id` | **Nullable** on `DRAFT` / `REQUESTED` (locked on `CONFIRMED` via `g10000000031`); backfilled on legacy rows in `f10000000028` |

### New tables / models

- **`booking_sequences`** — per-SP per-year counter for sequential `booking_number` (`BK-YYYY-NNNNNN`)

### Booking status flow

```
DRAFT → REQUESTED → CONFIRMED → (duty lifecycle)
                              ↘ CANCELLED
TEMPLATE (is_template=True roster template; never shown in normal bookings list)
```

- `DRAFT` / `REQUESTED` are both surfaced as "pending requests" in `fleet-webapp` (Requests tab + Dashboard widget).
- `POST /api/v1/bookings/{id}/submit` → `REQUESTED`
- `POST /api/v1/bookings/{id}/confirm` → `CONFIRMED`
- `PATCH /api/v1/bookings/{id}` → updates editable fields (e.g. `escort_guard_name`)

### Reading route / cargo from `route_info`

```python
# Backend
booking.route_info.get("pickup_address")
booking.route_info.get("drop_address")
booking.route_info.get("passengers")   # list of {name, phone, employee_id, boarding_pin}
booking.route_info.get("cargo_items")  # list of {material, weight_kg, quantity, notes}
```

```ts
// Frontend
booking.route_info?.pickup_address
booking.route_info?.drop_address
booking.route_info?.passengers
booking.route_info?.cargo_items
```

## Verification Checklist

1. Ensure shared packages (`@zolexora/auth-client`, `@zolexora/utils`) are built before running Vite/tsc in `fleet-webapp` or `fleet-admin`.
2. Never commit `.env` files; all secrets and runtime env vars come from Infisical (`/FleetCores`).
3. Ensure `AUTH_SERVICE_PUBLIC_URL` / `TURNSTILE_SITE_KEY` match `CORS_ORIGIN` and `TURNSTILE_EXPECTED_HOSTNAMES` in `Applications/AuthGuard`.
4. `booking.vendor_id` does **not exist** — vendor is derived from vehicle/driver assignments in invoicing.
5. `rate_card_version_id` is nullable on `DRAFT`/`REQUESTED` bookings and locked when confirming (`g10000000031`); `service.py` auto-resolves via `select_rate_card_version(service_code=...)` → `resolve_rate_card_version_id()`.
6. After schema changes, run `alembic upgrade head` inside `fleet-services/backend` with Infisical secrets injected.
