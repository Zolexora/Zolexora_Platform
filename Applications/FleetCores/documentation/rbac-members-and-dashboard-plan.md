# RBAC, Org/User Profile, Members & Access, Compliance, and Role-Based Dashboard Plan

> **Scope:** Deep-scan findings across `apps/auth-service`, `packages/auth-client`, and `Applications/FleetCores` (backend + `fleet-webapp`), plus the phased implementation plan for role/permission enforcement, Org Profile (`/orgprofile` with Operating Units under Org) vs User Profile (`/userprofile`), tab-scoped login lifecycle (tab close logs out; hard refresh stays signed in), consolidating Client/Driver/Vendor creation into **Members & Access**, shifting ongoing management to **Compliance Dashboard**, and separating the **Client Dashboard** from a **Dynamic Role/Permission Dashboard**.

---

## 1. Deep-Scan Findings & Current Gaps

### 1.1 `apps/auth-service` (Central Identity & RBAC Engine)
- **RBAC Core ([`permissions.ts`](file:///workspaces/Zolexora_Platform/apps/auth-service/src/rbac/permissions.ts), [`engine.ts`](file:///workspaces/Zolexora_Platform/apps/auth-service/src/rbac/engine.ts))**:
  - `ORG_PERMISSIONS`, `COMMON_PERMISSIONS`, `OWNER_ONLY`, `MFA_GATED`, `BUILT_IN_ORG_ROLES`, and `BUILT_IN_GRANTS` define org-level grants.
  - **Key gotcha**: `BUILT_IN_GRANTS.member` grants `"org:profile:view"` to all default members. Therefore, hiding **Org Profile** from standard members cannot rely on `org:profile:view` — it must require Commander (`isCommander`) or elevated org permissions (`org:profile:edit`, `org:security:manage`, etc.).
  - `computeAccess` combines `orgRole + productRoles + overrides` minus blocks + MFA sensitive gating, and `scopeToProduct` scopes claims into ES256 member JWTs via `BusinessSessionService.issue()` ([`business-session.service.ts`](file:///workspaces/Zolexora_Platform/apps/auth-service/src/services/business-session.service.ts)).
- **Team, Org, Profile & Catalog Endpoints**:
  - Team / Roles / Invites: [`team.routes.ts`](file:///workspaces/Zolexora_Platform/apps/auth-service/src/routes/business/team.routes.ts) (`/api/v1/organizations/:org/members`, `/members/:member/access`, `/roles`, `/invites`, `/api/v1/auth/employee/create`).
  - Org & User Profiles & Partner IDs: [`organizations.routes.ts`](file:///workspaces/Zolexora_Platform/apps/auth-service/src/routes/business/organizations.routes.ts) (`GET/PATCH /api/v1/me/profile`, `GET/PATCH /api/v1/organizations/:org`, `PUT /security`, `POST /close`, `POST /api/v1/partners/reserve-id`).
  - Product Catalog Registration: [`catalog.routes.ts`](file:///workspaces/Zolexora_Platform/apps/auth-service/src/routes/business/catalog.routes.ts) (`PUT /api/v1/catalog/:product` with `X-Product-Key`, `GET /api/v1/catalog`).
  - Auth & Session endpoints: [`business/session.routes.ts`](file:///workspaces/Zolexora_Platform/apps/auth-service/src/routes/business/session.routes.ts) and [`auth/session.routes.ts`](file:///workspaces/Zolexora_Platform/apps/auth-service/src/routes/auth/session.routes.ts).

### 1.2 FleetCores Backend (`fleet-services/backend`)
- **Capability Registry & Permission Mapping**:
  - [`capabilities.py`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/core/platform/capabilities.py) (`FLEETCORES_CAPABILITY_REGISTRY`) does **not** yet declare capabilities for Rate Cards, Expenses, GPS Devices, Services/Master Sheet, or explicit Compliance entries (`compliance.*` currently only appears inside `_EXTRA_LEGACY_TO_AUTH` in [`catalog.py`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/auth/catalog.py)).
  - [`catalog.py`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/auth/catalog.py) defines `FLEETCORES_PERMISSIONS`, `LEGACY_TO_AUTH`, `AUTH_TO_LEGACY`, `expand_auth_permissions`, and `register_catalog`.
- **Route Permission Enforcement Gaps**:
  - [`dependencies.py`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/auth/dependencies.py) provides `AuthenticatedIdentity`, `AuthenticatedUser.has_permission`, `identity_from_token`, and `resolve_membership`, and [`zolexora.py`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/auth/zolexora.py) handles `introspect` and `reserve_or_verify_partner_id`.
  - Currently, `require_permission` / `require_commander` checks are only enforced on parts of [`organisations/routes.py`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/identity/organisations/routes.py), [`roles/routes.py`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/identity/roles/routes.py), and compliance routes.
  - `PUT /api/v1/application/service-config` in [`customization/routes.py`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/core/customization/routes.py) is guarded only by `get_current_active_organisation` (no Commander or permission guard).
  - CRM & Fleet routes ([`clients/routes.py`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/crm/clients/routes.py), [`vendors/routes.py`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/crm/vendors/routes.py), [`drivers/routes.py`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/fleet/drivers/routes.py)) and finance/rate-card routes need consistent granular `require_permission(...)` checks matching the unified capability/permission catalog.
  - Org-scoped vs caller-scoped queries (`find_vendor_for_caller`, `find_driver_for_caller`, client partner linking via `reserve_or_verify_partner_id`) already exist and should align with onboarding from Members & Access.
- **Bootstrap & Effective Permissions**:
  - [`users/routes.py`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/identity/users/routes.py) (`/api/v1/auth/me`, `/bootstrap`, `/mobile-bootstrap`, `/my-organisations`) and [`roles/routes.py`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/identity/roles/routes.py) (`/capabilities`, `/platform-role-templates`, `/organisations/roles*`, `/organisations/me/effective-permissions`) already feed effective permissions and workspace context to the frontend.

### 1.3 `fleet-webapp` Frontend (`Applications/FleetCores/applications/fleet-webapp`)
- **Navigation & Route Gating**:
  - [`useAuth.ts`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/auth/useAuth.ts) exposes `isCommander`, `hasPermission(module, page, action)`, and `hasAuthPermission(perm)`, backed by [`authServiceApi.ts`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/lib/authServiceApi.ts).
  - However, [`DashboardLayout.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/layouts/DashboardLayout.tsx) filters the sidebar `navigation` array only by `serviceConfig` and `runtime.modules` (on 4 items), **without** filtering by `hasPermission` / `hasAuthPermission` / `isCommander`.
  - [`TopRightProfileMenu.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/components/TopRightProfileMenu.tsx) unconditionally displays `SP_ADMIN_MENU_ITEMS` (`Workspace & RBAC`, `Roles & Permissions`, `Members & Access`, `Drivers`, `Clients`, `Vendors`, `Operating Units`).
  - [`App.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/App.tsx) exposes `/settings*`, `/compliance*`, `/client-*` without route-level permission guards, and redirects `/sp/*` and `/client/*` to `/dashboard`.
- **Org Profile vs User Profile & Operating Units**:
  - **User Profile**: [`UserProfilePage.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/profile/UserProfilePage.tsx) currently sits at `/profile` (target route: `/userprofile`) and handles personal profile, 2FA, and sessions for any authenticated user.
  - **Org Profile & Operating Units**: [`WorkspaceSettingsPage.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/organization/WorkspaceSettingsPage.tsx) currently sits at `/settings` (target route: `/orgprofile`), while [`OperatingUnitsPage.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/operations/OperatingUnitsPage.tsx) sits at `/settings/operating-units` (target: keep under Org at `/orgprofile/operating-units` / Org tab). Org Profile must be strictly gated so only Commander or users with org-admin/org-profile edit permissions can access or see it.
- **Session Persistence Too Long (`packages/auth-client` & `fleet-webapp`)**:
  - [`provider.tsx`](file:///workspaces/Zolexora_Platform/packages/auth-client/src/react/provider.tsx) stores the Track 1 personal session (`zolexora_session`) in `window.localStorage`.
  - [`business-session/index.ts`](file:///workspaces/Zolexora_Platform/packages/auth-client/src/business-session/index.ts) stores `zolexora_business_session` in `window.localStorage`, backed by `REFRESH_TTL_SECONDS = 30 * 24 * 3600` (30 days) in [`constants.ts`](file:///workspaces/Zolexora_Platform/apps/auth-service/src/config/constants.ts).
  - [`useAuth.ts`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/auth/useAuth.ts) and [`api.ts`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/lib/api.ts) also store `zolexora_active_org_id` in `localStorage`; authentication itself is handled centrally by MyAccount through [`CentralAuthRedirect.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/components/CentralAuthRedirect.tsx).
  - Because `localStorage` survives tab closes and browser restarts (and refresh tokens last 30 days), closing the tab never logs out the user.
- **Party Creation vs Compliance Management**:
  - [`MembersPage.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/organization/MembersPage.tsx) currently manages only `auth-service` members/invites.
  - Client, Driver, and Vendor creation (single and bulk) currently live in settings/fleet/CRM pages (`/settings/clients` / [`CustomersPage.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/fleet/CustomersPage.tsx), `/settings/drivers`, `/settings/vendors`, [`VehiclesPage.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/fleet/VehiclesPage.tsx)).
  - Ongoing compliance lifecycle, documents, verification, and management belong in [`CompliancePage.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/pages/compliance/CompliancePage.tsx) and [`ComplianceDashboard.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/compliance/ComplianceDashboard.tsx).
- **Dashboards**:
  - [`DashboardPage.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/dashboard/DashboardPage.tsx) is hardcoded to Service Provider (SP) Ops metrics and unconditionally fetches `/duties`, `/bookings`, `/vehicles`, `/drivers`, `/crm/clients` regardless of user permissions.
  - [`ClientDashboardPage.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/client-dashboard/ClientDashboardPage.tsx) is a static `"—"` skeleton using legacy `/client/*` hrefs, alongside [`ClientDashboardLayout.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/layouts/ClientDashboardLayout.tsx), [`ClientRoute.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/routes/ClientRoute.tsx), [`ClientSettingsPage.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/client-settings/ClientSettingsPage.tsx), and [`ClientBookingsPage.tsx`](file:///workspaces/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/client-bookings/ClientBookingsPage.tsx).

---

## 2. Target Architecture & Requirements

1. **Unified Role & Permission Model (`auth-service` ↔ FleetCores)**:
   - Register complete FleetCores capabilities and permissions in `FLEETCORES_CAPABILITY_REGISTRY` and `FLEETCORES_PERMISSIONS` / `catalog.py` (including Rate Cards, Expenses, GPS Devices, Services/Master Sheet, Compliance, Fleet, CRM, Bookings, Dispatch, Billing, Settings).
   - Enforce permissions consistently on backend routes and frontend routes/menus.
2. **Org Profile (`/orgprofile`), Operating Units Under Org & User Profile (`/userprofile`)**:
   - **User Profile (`/userprofile`)**: accessible to all logged-in users (personal details, MFA, active sessions). Keep a temporary `<Navigate to="/userprofile" replace />` redirect from `/profile`.
   - **Org Profile (`/orgprofile`)**: visible and accessible **only** to Commander (`isCommander`) or users with explicit org-management/org-profile permissions (`org:profile:edit` / `org:security:manage` — explicitly **not** unlocked by default `org:profile:view`). Also guard `PUT /api/v1/application/service-config`. Keep a redirect from `/settings` -> `/orgprofile`.
   - **Operating Units Under Org**: stays grouped under Org (`/orgprofile/operating-units` and/or an Operating Units tab inside `/orgprofile`), never moved out to Members or Compliance.
3. **Tab-Scoped Session Persistence (Logout on Tab Close, Survive Hard Refresh)**:
   - Store Track 1 (`zolexora_session`), Track 2 / Business (`zolexora_business_session`), and active org (`zolexora_active_org_id`) in browser **`sessionStorage`** instead of `localStorage` for FleetCores web sessions.
   - Browser `sessionStorage` is bound to the tab: **hard refresh (`F5` / `Ctrl+Shift+R`) preserves the session**, while **closing the tab clears it automatically** (never call `/api/v1/auth/session/logout` inside `beforeunload`/`pagehide`, which also fires on hard refresh and would break reload!).
   - Clear any stale legacy `localStorage` session keys on app startup and sign-out.
4. **Members & Access = Single Onboarding Hub; Compliance Dashboard = Ongoing Management**:
   - Move **Client**, **Driver**, and **Vendor** creation (single + bulk/CSV where applicable, with `auth-service` membership/partner ID reservation & role/portal linking) into **Members & Access** (`/settings/members`).
   - Remove standalone creation entry points from fleet/settings/menu sprawl and manage ongoing party profiles, documents, KYC/compliance status, and operational controls from **Compliance Dashboard** (`/compliance/*`).
5. **Special Client Dashboard + Dynamic Role/Permission Dashboard**:
   - **Client Users / Client Workspace**: dedicated **Client Dashboard** (`ClientDashboardPage`) wired to live client-scoped endpoints and `/client-*` routes (fixing static `"—"` placeholders and legacy `/client/*` links).
   - **All Other Roles**: **Dynamic Dashboard** (`DashboardPage`) whose widgets, quick actions, and API fetches are dynamically composed from the caller's effective roles and permissions (never fetching endpoints the user is unauthorized to view).

---

## 3. Phased Implementation Plan

### Phase 1 — Permissions Catalog, Session Policy & Backend Enforcement
1. **Expand `FLEETCORES_CAPABILITY_REGISTRY` & `catalog.py`**:
   - Add missing capability groups (`rate_cards`, `expenses`, `gps`, `services`, `compliance`) in `capabilities.py` and keep `catalog.py` mappings (`FLEETCORES_PERMISSIONS`, `LEGACY_TO_AUTH`, `AUTH_TO_LEGACY`, `register_catalog`) in sync.
   - Re-verify `auth-service` catalog sync via `PUT /api/v1/catalog/:product`.
2. **Harden Backend Route Guards**:
   - Guard `PUT /api/v1/application/service-config` in `customization/routes.py` with `require_commander` or org-profile/settings manage permission.
   - Add `require_permission(...)` dependencies across CRM (`clients`, `vendors`), Fleet (`drivers`, `vehicles`, `gps`), Rate Cards, Expenses, Bookings, Dispatch, and Compliance endpoints while preserving caller-scoped access (`find_driver_for_caller`, `find_vendor_for_caller`, client self-access).
3. **Org Profile Permission Alignment**:
   - Ensure org profile read/update mutations enforce `isCommander || org:profile:edit || org:security:manage` (do not treat default `member` grant `org:profile:view` as org-admin access).
4. **Tab-Scoped Auth Storage Support (`@zolexora/auth-client` + `fleet-webapp`)**:
   - Make storage configurable in [`provider.tsx`](file:///workspaces/Zolexora_Platform/packages/auth-client/src/react/provider.tsx) and [`business-session/index.ts`](file:///workspaces/Zolexora_Platform/packages/auth-client/src/business-session/index.ts) (`storageMode: 'session' | 'local'`) and configure `fleet-webapp` to use `'session'` (`sessionStorage`) for tokens + `zolexora_active_org_id`, purging legacy `localStorage` auth keys on boot/sign-out.

### Phase 2 — Route, Menu, Org Profile (`/orgprofile`) & User Profile (`/userprofile`) Gating (`fleet-webapp`)
1. **Route Canonicalization & Permission Guards**:
   - Rename `/profile` -> `/userprofile` (open to all authenticated users) and `/settings` -> `/orgprofile` (gated by `isCommander || hasAuthPermission('org:profile:edit') || hasAuthPermission('org:security:manage')`).
   - Keep **Operating Units** under Org (`/orgprofile/operating-units` and/or nested tab in Org Profile) guarded by Commander or org/operating-unit permissions.
   - Add `<Navigate replace />` redirects from `/profile` -> `/userprofile`, `/settings` -> `/orgprofile`, and `/settings/operating-units` -> `/orgprofile/operating-units` so existing deep links don't 404.
   - Create a lightweight route guard component (`PermissionRoute` / `CommanderOrOrgGuard`) using `useAuth` (`isCommander`, `hasPermission`, `hasAuthPermission`).
2. **Permission-Gated Navigation & Menus**:
   - Filter sidebar navigation in `DashboardLayout.tsx` using both `serviceConfig` and effective permissions.
   - Filter `TopRightProfileMenu.tsx` items (`SP_ADMIN_MENU_ITEMS`) dynamically by role/permission; hide **Org Profile** (`/orgprofile`) and **Operating Units** unless the caller holds the required Org / Operating Units permissions; always show **User Profile** (`/userprofile`).
   - Update `ClientDashboardLayout.tsx` `profileHref` from legacy `/client/profile` to `/userprofile`.
3. **Role Builder Alignment**:
   - Ensure `RolesPage.tsx` and `RoleBuilder.tsx` consume the updated capability templates and allow creating/editing granular custom roles cleanly without hardcoded gaps.

### Phase 3 — Consolidate Creation in Members & Access + Manage via Compliance Dashboard
1. **Upgrade `MembersPage.tsx` (`/settings/members`)**:
   - Support tabbed/typed onboarding inside Members & Access for **Employees/Staff**, **Clients**, **Drivers**, and **Vendors** (single creation + bulk/CSV import where present).
   - Coordinate `auth-service` member/partner creation (`/api/v1/partners/reserve-id`, `/api/v1/organizations/:org/members`, `/api/v1/auth/employee/create`) with FleetCores CRM/Fleet entity creation so every onboarded party gets clean identity + org membership + portal role in one place.
2. **Shift Ongoing Management to Compliance Dashboard**:
   - Route post-creation editing, document uploads, KYC/verification checks, expiry tracking, and party lifecycle management through `CompliancePage.tsx` and `ComplianceDashboard.tsx` (`/compliance/*`).
   - Retire/redirect redundant Client/Driver/Vendor creation menus and `/settings/{clients,drivers,vendors}` links from `TopRightProfileMenu.tsx` (or link management views to Compliance and creation triggers to Members & Access).

### Phase 4 — Special Client Dashboard & Dynamic Role-Based Dashboard
1. **Activate & Wire Special Client Dashboard (`ClientDashboardPage.tsx`)**:
   - Detect client workspace / client role in dashboard routing (or render `ClientDashboardPage` at `/dashboard` when caller is a Client user, while keeping `ClientDashboardLayout` / `/client-*` routes coherent and removing broken `/client/*` dead redirects).
   - Replace static `"—"` cards with real client-scoped booking, active trip, invoice/spending, and quick-request widgets backed by existing client APIs.
2. **Build Dynamic Widget/Module Dashboard (`DashboardPage.tsx`)**:
   - Define a declarative widget registry keyed by required permission / capability (`bookings.view`, `dispatch.view`, `fleet.view`, `drivers.view`, `clients.view`, `vendors.view`, `compliance.view`, `billing.view` / `expenses.view`, etc.).
   - Render only the KPI cards, queues, charts, and quick actions allowed by the user's effective permissions, and **conditionally trigger React Query / API fetches only when the widget's permission passes** (eliminating unauthorized `403` calls on login).

### Phase 5 — Verification Plan
1. **Backend Tests**:
   - Unit/API tests verifying unauthorized roles receive `403` on Org Settings (`service-config`), Roles, Members, CRM/Fleet mutations, while Commander / permitted custom roles succeed.
   - Verify capability catalog registration and effective permissions computation across built-in and custom roles.
2. **Frontend Checks & Live E2E**:
   - Run `tsc --noEmit` / `pnpm --filter @zolexora/fleet-webapp build`.
   - Browser/Playwright verification for at least 4 personas + session persistence:
     1. **Commander**: sees Org Profile (`/orgprofile`), Operating Units under Org (`/orgprofile/operating-units`), Roles, Members & Access (can create Staff/Client/Driver/Vendor), Compliance Dashboard, full Dynamic Dashboard.
     2. **Limited Ops / Dispatch Role**: User Profile (`/userprofile`) visible, Org Profile (`/orgprofile`) hidden, sees only permitted nav items and matching Dynamic Dashboard widgets with zero `403` console/network errors.
     3. **Compliance Role**: accesses Compliance Dashboard & `/compliance/*` management workflows without full Org Admin settings.
     4. **Client Role**: lands on Special Client Dashboard with live client metrics and `/client-*` links, isolated from SP Ops views.
     5. **Session Lifecycle**: hard refresh keeps the user signed in (`sessionStorage` preserved), while closing and reopening a new tab logs out (`sessionStorage` cleared, legacy `localStorage` clean).

---

## 4. Recommended Additional Improvements

1. **Idle Timeout + Shorter Server Session TTL**: `CONSTANTS.BUSINESS.REFRESH_TTL_SECONDS` in [`constants.ts`](file:///workspaces/Zolexora_Platform/apps/auth-service/src/config/constants.ts) is currently 30 days (`30 * 24 * 3600`). Pair tab-scoped `sessionStorage` with an enterprise session cap (e.g. 12–24h refresh TTL for FleetCores) plus a client-side idle inactivity timer (e.g. auto-logout after 30 minutes of no user activity) so forgotten open tabs don't remain signed in indefinitely.
2. **Configurable Storage Mode in `@zolexora/auth-client`**: Expose `storage="session" | "local"` on `ZolexoraAuthProvider` and `business-session` so changing `fleet-webapp` to `sessionStorage` does not silently alter behavior for other apps using `@zolexora/auth-client` unless desired.
3. **Separate Sub-Permission for Operating Units vs Org Admin**: Under `/orgprofile`, gate Org legal details/security/closure with `org:profile:edit` / `org:security:manage`, while allowing **Operating Units** (`/orgprofile/operating-units`) to be gated by `operating_units.*` / `operations.manage` so an Ops Lead can manage hubs/branches under Org without gaining org-closure or MFA-policy rights.
4. **Org-Switch & Logout Cache Isolation**: On `switchBusiness()` or `signOut()`, call `queryClient.cancelQueries()`, `queryClient.clear()`, and `clearBootstrapCache()` before navigating so cached data from Organization A never flashes inside Organization B or after sign-out.
5. **Structured `403` Permission Feedback & Live Permission Refresh**: Revalidate `/api/v1/auth/bootstrap` on tab focus/token refresh and show a clean "Access Restricted" view (not a broken empty table or infinite spinner) if a user's permissions are revoked mid-session or a guarded URL is visited directly.

---

## 5. Deferred Backlog Items (Scheduled After or Alongside Next Iteration)
- **Live DB Rate Card & Booking E2E Coverage**:
  - Add a live DB API test in `Applications/FleetCores/fleet-services/backend/tests/api/test_gap_features.py` (or `test_phase7_core.py`) exercising separate `POST /api/v1/rate-cards` + `POST /api/v1/rate-cards/{rate_card_id}/vendor-schedules` + `POST /api/v1/rate-cards/import-csv` (with `rate_card_id`) + booking confirmation and margin calculation against PostgreSQL.
  - Run `TestRunner/e2e/fleetcores/run_all.py`.
- **Production GHCR Stack Smoke Test**:
  - Run `pnpm docker:fleetcores:start` to pull newly built GHCR images and smoke-test the full Nginx-proxied stack.
