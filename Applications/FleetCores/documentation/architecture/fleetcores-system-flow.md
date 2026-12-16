# Zolexora Fleetcores — Complete Architecture & End-to-End System Flow

> **Scope:** `Applications/FleetCores` (Backend API, Web Portals, Admin Portal, Mobile App, Gateway, and Multi-Tenant Isolation)

---

## 1. High-Level Topology & Runtime Stack

Zolexora Fleetcores runs as 4 Docker services orchestrated by [compose.yaml](../../compose.yaml) (with all secrets injected via Infisical `/FleetCores`) and three Expo React Native apps:

| Component | Path | Tech Stack | Port / Endpoint | Role |
|---|---|---|---|---|
| **Gateway (`nginx`)** | `Dockerfile.nginx`, `nginx-conf.d/` | Nginx | Host `${FLEETCORES_PORT:-3090}` → `80` | Single entrypoint routing traffic to web, admin, and backend API/WebSockets |
| **Web Portal (`fleet-webapp`)** | `applications/fleet-webapp` | Vite + React + React Query + React Router | Internal `80` | Public marketing site, Service Provider workspace (`/sp/*`), Client Portal (`/client/*`), Public tracking (`/t/:token`) |
| **Admin Portal (`fleet-admin`)** | `applications/fleet-admin` | Vite + React + React Query | Internal `80` | Platform-admin tenant & member management (`/`) |
| **Corporate App (`fleet-corporate` · Zolexora FleetCores Corporate)** | `applications/fleet-corporate` | Expo SDK 54 / React Native 0.81.5 / Expo Router | Existing EAS project (native identifier retained) | Existing driver, dispatcher, operations & passenger/client mobile workflows |
| **User App (`yatraago-user` · YatraaGo)** | `applications/yatraago-user` | Expo SDK 54 / React Native 0.81.5 / Expo Router | Local Expo app (native identifier retained) | Runnable starter; currently shares the existing mobile workflows |
| **Rider App (`yatraago-capt` · YatraaGo Captain)** | `applications/yatraago-capt` | Expo SDK 54 / React Native 0.81.5 / Expo Router | Local Expo app (native identifier retained) | Runnable starter; audience-specific workflows TBD |
| **Backend (`backend`)** | `fleet-services/backend` | FastAPI + SQLAlchemy (async) + Alembic + PostgreSQL RLS | Host `${FLEETCORES_BACKEND_PORT:-4031}` → `4030` | Multi-tenant REST API, WebSocket ops hub (`/ws/ops/{org_id}`), billing/invoicing engine, push & webhook dispatch |

```mermaid
flowchart LR
    Web["fleet-webapp (React SPA)\n/sp/* | /client/* | /t/:token"] --> Nginx["nginx Gateway (:3090)"]
    Admin["fleet-admin (React SPA)\nPlatform Admin"] --> Nginx
    Mobile["fleet-corporate (Corporate Expo RN)\nDriver | Ops | Passenger"] --> API
    UserMobile["yatraago-user (User Expo RN)"] --> API
    RiderMobile["yatraago-capt (Rider Expo RN)"] --> API
    Nginx --> API["FastAPI Backend (:4030)\nREST + /ws/ops/{org_id}"]
    API --> Auth["Zolexora Auth Service\n(Token verify + Permissions)"]
    API --> DB["PostgreSQL + RLS\n(Alembic head: p10000000012)"]
    API --> Storage["Cloudflare R2 / S3 / Cloudinary\n(PODs, Receipts, Docs)"]
    API --> Push["Expo Push + Resend + Webhook\n(FCM/APNs, Email, WhatsApp URL)"]
```

---

## 2. Authentication, Multi-Tenancy & PostgreSQL RLS Flow

Every protected API request passes through Zolexora's central auth service (`AUTH_SERVICE_URL`) and enforces tenant isolation at both the application layer (`app/auth/dependencies.py`, `app/core/tenant.py`) and PostgreSQL Row-Level Security (RLS).

```mermaid
sequenceDiagram
    participant C as Client (web / admin / corporate / user / rider mobile apps)
    participant A as Zolexora Auth Service
    participant B as FleetCores FastAPI Backend
    participant PG as PostgreSQL (RLS)

    C->>A: Open shared MyAccount authentication page (OAuth2 PKCE)
    A-->>C: Authorization code to the Fleetcores callback
    C->>A: Exchange code for a Fleetcores session
    C->>B: HTTP Request (Authorization: Bearer token, X-Org-Id)
    B->>A: Verify token & resolve user + platform admin status
    B->>PG: Set tenant session context (org_id)
    PG-->>B: Enforce RLS policies scoped to org_id
    B-->>C: JSON response (with X-Request-ID & X-Response-Time)
```

- **Auth modules:** `fleet-services/backend/app/auth/zolexora.py`, `dependencies.py`, `catalog.py` (registers FleetCores permission catalog on startup in `app/main.py` `lifespan`).
- **Two isolated organisation workspaces in `fleet-webapp`:**
  - **Service Provider (`/sp/*`)** guarded by `ProtectedRoute` → `DashboardLayout`
  - **Client Portal (`/client/*`)** guarded by `ClientRoute` → `ClientDashboardLayout`
- **Admin Portal (`fleet-admin`):** Uses product key `zolexora-fleet-admin` and `useAdminAuth` for cross-tenant platform administration (`TenantsPage`, `MembersPage`).

---

## 3. Backend Domain Modules (`fleet-services/backend/app/modules/`)

All routers are mounted in `app/main.py`:

| Domain | Sub-modules | Responsibilities |
|---|---|---|
| **Identity** | `organisations`, `users`, `roles` | Org creation/settings, memberships, role templates (`seed_platform_templates.py`), invites |
| **CRM** | `clients`, `customers`, `vendors` | B2B client accounts, customer locations, external fleet vendors & agreements |
| **Fleet** | `vehicles`, `drivers` | Vehicle master, driver profiles, compliance status |
| **Operations** | `bookings`, `duties`, `dispatch`, `rosters`, `operating_units`, `trips` | Booking requests, bookings, duty scheduling, shift rosters, dispatch board + `/ws/ops/{org_id}`, trip execution, receipts, POD, live events, public share tracking |
| **Finance** | `billing`, `invoices`, `payments`, `payables`, `expenses`, `pl` | Rate cards (`RateCardVersion.rules`), `FinancialEngine` snapshots, `DRAFT` invoice auto-generation & PDFs, invoice adjustments, receivables, vendor payables/settlements, driver expenses, P&L |
| **Core** | `health`, `platform`, `compliance`, `customization`, `devices`, `audit`, `extensions/r1rcm` | Health checks (`/health`, `/api/health`), platform capabilities, compliance engine/badges, custom fields, push `DeviceToken` registration, audit logs |
| **Integrations** | `fastag` | FASTag toll integration & RLS-protected toll records |

*(Note: `invoices`, `adjustments`, `payments`, `payables`, `expenses`, and `pl` routers are mounted under `/api/v1` in `app/main.py`.)*

---

## 4. End-to-End Operational Lifecycle (Booking → Dispatch → Live Trip → Invoice)

This is the core operational flow connecting **Client**, **Dispatcher/Ops**, **Driver**, **Passenger**, and **Finance**:

```mermaid
flowchart TD
    B1["1. Booking Created\n(fleet-webapp /client/bookings, /sp/bookings, or fleet-corporate /booking/new)"] --> D1["2. Duty Generated & Rostered\n(/sp/duties, /sp/rosters)"]
    D1 --> D2["3. Dispatch Assignment\n(Assign Vehicle + Driver via /sp/dispatch or /dispatch/assign/[duty_id])"]
    D2 --> N1["4. Passenger Notification\n(passenger_notify.py: Boarding PIN + Share Token\n-> Expo Push + WhatsApp URL / Webhook)"]
    N1 --> T1["5. Driver Starts Trip\n(POST /trips/duties/{duty_id}/start\nMobile: /duty/start-trip/[id])"]
    T1 --> T2["6. Live Transit & GPS Tracking\n(Mobile backgroundLocationTask -> POST /trips/{trip_id}/events\n-> ws_manager broadcasts to /ws/ops/{org_id})"]
    T2 --> P1["6a. Passenger Tracking\n(Web: /t/:token | Mobile: /duty/passenger-trip?id=...)"]
    T2 --> T3["7. Receipts & POD Upload\n(POST /trips/{trip_id}/receipts & /pod\nMobile: /expense/log)"]
    T3 --> T4["8. Trip Completed\n(POST /trips/{trip_id}/complete\nMobile: /duty/complete-trip/[trip_id])"]
    T4 --> F1["9. Authorized Duty Completion\n(operations.duties.complete; validate service fields)"]
    F1 --> F1A["10. Finance Drafts\n(BillingRecord + DRAFT Invoice + vendor Payable when applicable)"]
    F1A --> F2["11. Billing, Payments & P&L\n(/sp/invoices, /sp/payments, /sp/vendor-settlements, /sp/reports/pnl)"]
```

### Key Real-Time & Automated Flows

1. **Driver Live-Location WebSocket (`Dispatch` + `Trips`):**
   - **Mobile (`fleet-corporate`):** Active trip starts background location updates (`backgroundLocationTask.ts`), posting GPS coordinates to `POST /trips/{trip_id}/events`.
   - **Backend:** Persists the `TripEvent` and broadcasts the update via `ws_manager` (`app/core/websocket.py`) to authenticated listeners connected on `WS /ws/ops/{org_id}`.
   - **Dispatch Board (`fleet-webapp` `/sp/dispatch`):** Receives live vehicle/trip updates over `/ws/ops/{org_id}` (with `auth_ok` handshake and `ping`/`pong` keepalive).

2. **Passenger PIN Dispatch & Tracking:**
   - **Backend (`app/core/passenger_notify.py` + `app/core/push.py`):** Resolves passenger `DeviceToken` records via phone number (`_resolve_passenger_push_tokens`), deduplicates sends, and dispatches `send_passenger_boarding_pin_push` (FCM/APNs via Expo Push) alongside WhatsApp share URL / webhook notification.
   - **Mobile (`fleet-corporate`):** Tapping the push notification deep-links directly into `/duty/passenger-trip` (`src/lib/usePushNotifications.ts`), and client users tapping `PASSENGER` duties in `(tabs)/workspace.tsx` route to `/duty/passenger-trip?id=...` showing live trip progress, `share_token`, timestamps, and boarding PIN.
   - **Web (`fleet-webapp`):** Public tracking page at `/t/:token` (`PublicTrackingPage`).

3. **Finance Drafts on Duty Completion:**
   - `POST /trips/{trip_id}/complete` records Trip closeout only. A member with `operations.duties.complete` finalizes the duty after service-required booking fields pass validation. Finance draft generation runs in the same transaction; missing customer pricing or a required vendor schedule prevents duty completion.
   - `FinancialEngine.calculate_snapshot` computes the `FinancialSnapshot` (converting `Decimal` inputs to `str` for JSONB compatibility in `app/modules/finance/billing/engine.py`), creates a `BillingRecord`, and uses `build_invoice_from_records` to generate a `DRAFT` invoice linked to `Booking.customer_id`.

---

## 5. Frontend & Mobile Route Map

### `fleet-webapp` (`applications/fleet-webapp/src/App.tsx`)
- **Public:** `/`, `/our-services`, `/solutions`, `/pricing`, `/about`, `/contact`, `/authentication`, `/invite`, `/invites/accept`, `/t/:token`
  - `/authentication` is the Fleetcores entry route only: it immediately starts OAuth2 PKCE and opens the shared MyAccount page at `MYACCOUNT_PUBLIC_URL` (local default `http://localhost:3082/authentication`) for personal users, organisation owners, and members. `/auth/callback` exchanges the code and returns to Fleetcores.
- **Service Provider (`/sp/*`):**
  - Operations: `/sp/dashboard`, `/sp/bookings`, `/sp/duties`, `/sp/dispatch`, `/sp/rosters`, `/sp/settings/operating-units`
  - Compliance & Master Data: `/sp/compliance`, `/sp/compliance/vehicles`, `/sp/compliance/drivers`, `/sp/compliance/customers`, `/sp/compliance/vendors`
  - Finance: `/sp/rate-cards/customers`, `/sp/rate-cards/vendors`, `/sp/billing`, `/sp/invoices`, `/sp/payments`, `/sp/payables`, `/sp/vendor-settlements`, `/sp/vendor-payments`, `/sp/receivables`, `/sp/financial-periods`, `/sp/expenses`
  - Reports & Settings: `/sp/reports/pnl`, `/sp/reports/sla-safety`, `/sp/settings`, `/sp/settings/roles`, `/sp/settings/members`, `/sp/profile`
- **Client Portal (`/client/*`):** `/client/dashboard`, `/client/bookings`, `/client/duties`, `/client/invoices`, `/client/payments`, `/client/settings`, `/client/profile`

### `fleet-corporate` (`applications/fleet-corporate/app/`)
- **Auth:** `/(auth)/login`
- **Tabs:** `/(tabs)/index`, `/(tabs)/duties`, `/(tabs)/workspace`, `/(tabs)/profile`
- **Workflows:** `/booking/new`, `/dispatch/assign/[duty_id]`, `/duty/[id]`, `/duty/start-trip/[id]`, `/duty/complete-trip/[trip_id]`, `/duty/passenger-trip`, `/expense/log`, `/vehicle/[id]`

### `yatraago-user` and `yatraago-capt`
- Both are independent Expo workspaces with unique package names, app slugs, URL schemes, and native app identifiers.
- They currently copy the Corporate app's routes and behavior as runnable starting points. Split their login, navigation, and workflows as their User and Rider requirements are defined.
- Corporate preserves the existing EAS project. User and Rider need their own EAS project IDs before store builds or updates.

---

## 6. Database & CI/CD Summary

- **Migrations (`fleet-services/backend/alembic/versions/`):** Managed strictly via Alembic (`alembic upgrade head`), current head: `p10000000012` (`p10000000012_rls_shift_rosters_and_fastag.py`).
- **Docker Images (CI-only via GHCR):** Built by `.github/workflows/fleetcores-docker.yml` (`reusable-docker-ghcr.yml`), pulled and run locally via `Applications/FleetCores/CmdHelper/docker-run.sh`.
- **Mobile Builds (EAS):** Managed by `.github/workflows/fleetcores-eas.yml` (Node 22, Infisical `/FleetCores` secrets including `FLEETCORES_EXPO_TOKEN`, `lfs: true` for PNG assets).
