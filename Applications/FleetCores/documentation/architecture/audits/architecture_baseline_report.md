# Zolexora Fleetcores — Architecture Baseline

**Snapshot date:** 2026-11-30
**Scope:** Static review of the FleetCores product tree. This describes the implementation visible in the repository; it is not a runtime security assessment or a statement that every flow has been tested.

## A. Product layout

Zolexora Fleetcores is a multi-tenant product in `Applications/FleetCores` with two web clients, three mobile clients, and one API:

| Component | Current implementation |
| --- | --- |
| `applications/fleet-webapp` | React 19 + Vite SPA for service-provider workspaces and client portal workflows |
| `applications/fleet-admin` | Separate React 19 + Vite SPA for platform administration |
| `applications/fleet-corporate` | Corporate Expo SDK 54 / React Native app (`Zolexora Fleetcores Corporate`); retains the existing EAS project and native app identifiers |
| `applications/yatraago-user` | User Expo app starter (`YatraaGo`) with a separate Expo slug and native app identifiers |
| `applications/yatraago-capt` | Rider Expo app starter (`YatraaGo Captain`) |
| `fleet-services/backend` | FastAPI, async SQLAlchemy, Alembic, PostgreSQL, and Dramatiq/Redis integration |

The User and Rider directories currently start from the same mobile workflows as Corporate; their audience-specific behavior has not been split yet. Only Corporate is connected to the existing EAS project.

The backend is organized into identity, CRM, fleet, operations, finance, core, and integration modules. The current implementation includes client and vendor modules, operating units, vehicles, drivers, bookings, duties, trips, compliance, invoices, payments, and other finance workflows; these are not missing scaffolding.

## B. Authentication, authorization, and tenant isolation

- Production bearer tokens are introspected through the central Zolexora Auth Service (`/api/v1/auth/me`). FleetCores does not validate production JWT signatures locally. Introspection results are cached in-process for 30 seconds.
- Business sessions are mapped to a FleetCores workspace through the linked Zolexora organisation handle. Personal sessions resolve an active FleetCores membership, optionally selected by `X-Organization-Id`.
- Platform administration is gated by the auth service's `is_platform_admin` identity flag. Tenant endpoints use FleetCores membership, role permissions, or commander checks as appropriate.
- The backend sets transaction-local PostgreSQL tenant context for Row-Level Security (RLS). Alembic migrations manage the schema and RLS policies. A narrowly used `rls_bypass` supports pre-tenant membership lookup and platform-level operations.
- `fleet-services/backend/app/modules/core/customization` provides a tenant-scoped application runtime/configuration API. The frontend can use it to adjust branding and module/navigation visibility. UI visibility configuration should not be treated as a substitute for API authorization.

## C. Data and service integrations

- PostgreSQL is the primary relational store, with SQLAlchemy models and Alembic migrations under `fleet-services/backend`.
- Redis is used for async task infrastructure (Dramatiq) and related cache/configuration paths.
- The backend contains integrations for R2-compatible object storage and Cloudinary, Cashfree, Resend, push notifications, passenger notifications, and FASTag.
- Operations include a WebSocket path for live dispatch/trip events. Public trip tracking is implemented separately from authenticated operational routes.

## D. Frontend and deployment shape

- `fleet-webapp` and `fleet-admin` are separate SPAs. Nginx routes the default host to the FleetCores web app, `admin.localhost` to the admin app, API traffic to FastAPI, and `api.localhost` directly to FastAPI.
- The Compose stack uses GHCR images and `pull_policy: missing`; images are built by `.github/workflows/fleetcores-docker.yml` through the reusable root-context workflow. The local stack exposes the gateway on port 3090 and backend on port 4031 by default.
- Browser-safe runtime values are written into `env-config.js` by `entrypoint-env.sh`. Secret values should remain server-side and are injected through the repository's Infisical wrapper.
- The mobile app is built through Expo/EAS. It stores native session credentials with SecureStore; its web target uses browser local storage.

## E. Remaining architecture questions

These are areas to verify against product requirements and runtime behavior, rather than claims that the features are absent:

1. **Tenant routing and white-labeling:** the product has tenant-scoped runtime customization, but the reviewed code does not establish that arbitrary tenant domains are resolved into workspace context. Confirm whether custom-domain routing is required and implemented at the deployment edge.
2. **Availability enforcement:** runtime configuration can control frontend visibility. Confirm whether disabled modules or pages also need server-side availability checks in addition to route-level permissions.
3. **Data scopes:** role and permission models exist. Confirm whether the product needs finer-grained record scopes (such as operating-unit or client-level visibility) beyond organisation-level RLS.
4. **Readiness response:** `/ready` currently returns the raw database exception text on a failed database check. See `fleet-services/backend/app/modules/core/health/routes.py`; consider returning a generic status to callers and logging the detailed exception server-side.
5. **Documentation freshness:** older phase reports in this directory may describe superseded Supabase authentication, missing CRM modules, or earlier migration heads. Check those claims against the current code before using them as implementation guidance.

## F. Useful implementation entry points

- API assembly and lifecycle: `fleet-services/backend/app/main.py`
- Auth service introspection and short-lived cache: `fleet-services/backend/app/auth/zolexora.py`
- Membership, permissions, and tenant context: `fleet-services/backend/app/auth/dependencies.py`
- Database session and RLS helpers: `fleet-services/backend/app/db/session.py`
- Runtime customization: `fleet-services/backend/app/modules/core/customization/`
- Docker services and exposed ports: `compose.yaml`, `nginx-conf.d/default.conf`
- CI image workflow: `.github/workflows/fleetcores-docker.yml`
