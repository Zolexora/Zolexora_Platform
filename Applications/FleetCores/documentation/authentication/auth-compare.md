# FleetCores Auth Comparison: `fleet-webapp` vs `fleet-corporate`

Detailed authentication and session-management comparison between:
- **Web App (`@zolexora/fleet-webapp`)**: `Applications/FleetCores/applications/fleet-webapp`
- **Mobile / Expo App (`@zolexora/fleet-corporate`)**: `Applications/FleetCores/applications/fleet-corporate`

---

## Side-by-Side Overview

| Aspect | `fleet-webapp` (React Web) | `fleet-corporate` (Expo / React Native) |
| --- | --- | --- |
| **Auth Flow** | **Central OAuth2 + PKCE via MyAccount**: `CentralAuthRedirect` calls `startOAuthSignIn({ product: 'fleetcores', redirectUri: '<origin>/auth/callback', ... })`, and `OAuthCallbackPage` exchanges `code`/`state` via `completeOAuthSignIn`. | **Central OAuth2 + PKCE via MyAccount (aligned)**: `LoginScreen` calls `startMyAccountOAuth()`. On native (iOS/Android), opens MyAccount inside an in-app `<WebView>` modal and intercepts the `redirect_uri` callback via `onShouldStartLoadWithRequest` / `onNavigationStateChange`; on web, redirects via `window.location.assign` to MyAccount and returns to `app/auth/callback.tsx`, exchanging `code`/`code_verifier` at `POST /api/v1/oauth/token`. |
| **Auth SDK / Client** | Uses shared **`@zolexora/auth-client`** (`ZolexoraAuthProvider`, `useAuth`, `@zolexora/auth-client/business-session`) and includes `firebase`. | Does **not** depend on `@zolexora/auth-client` or `firebase`; uses pure-TypeScript PKCE `S256` (`src/lib/pkce.ts`) + `authFetch` (`src/lib/authApi.ts`) against `config.myAccountUrl()` and `config.authServiceUrl()`. |
| **Token & Session Storage** | **Tab-scoped `sessionStorage`**: `App.tsx` sets `setBusinessSessionStorageMode('session')` and calls `purgeLegacyLocalSessions()`, removing legacy `localStorage` auth keys. Active org ID and bootstrap cache also live in `sessionStorage`. | **SecureStore on native / `sessionStorage` on web** (`src/lib/storage.ts`): stores business session, active mode, and PKCE state in `expo-secure-store` on iOS/Android and `window.sessionStorage` when `Platform.OS === 'web'`, purging legacy `localStorage` auth keys on startup and logout. |
| **Personal vs Business Accounts** | Supports Track 1 personal session (`personalUser` / `getPersonalToken()` fallback in `apiClient`), while `ProtectedRoute` requires both `businessSession` and `authMe.organisation_id` for workspace routes. | Enforces business/member sessions: `persistBusinessSession()` rejects tokens missing `org.zolexora_org_id` and clears storage (`BUSINESS_REQUIRED`). |
| **API Headers & 401 Refresh** | `apiClient` attaches `Authorization: Bearer ...` and `X-Organization-Id` (`getActiveOrgId()`). On `401` with a business session, refreshes once via `refreshBusinessSession(AUTH_SERVICE_PUBLIC_URL())`; if still `401`, dispatches `expireSession('all')`. | `apiClient` attaches `Authorization: Bearer ...` and `X-Organization-Id` (`session.org.zolexora_org_id`). `getValidAccessToken()` proactively refreshes when `< 60_000` ms remain via single-flight `/api/v1/auth/token/refresh`, returning `null` (never an expired token) and triggering `onUnauthorized()` if refresh fails; retries once on `401`. |
| **Session Lifecycle & Sign-Out** | No idle auto-logout. A background refresh keeps the rolling server session active while the tab is open; tab-scoped `sessionStorage` ends the local session when the browser tab closes. Permission/session revalidation continues on `focus` and `visibilitychange` (`PERMISSION_REVALIDATE_MIN_AGE_MS = 5s`), with `signOut()` and `signOutAll()` (calls `revokeOtherSessions()`) available. | Foreground permission/session revalidation (`PERMISSION_REVALIDATE_MIN_AGE_MS = 5s`) on native `AppState` `'active'` and web `focus` / `visibilitychange`; `logout()` clears local storage and revokes the active token via `/api/v1/auth/tokens/revoke` (`single_token`). |
| **Backend Bootstrap** | Calls `GET /api/v1/auth/bootstrap`, receiving `me`, `organisation`, `effective_permissions`, and `runtime` (seeded from `sessionStorage` bootstrap cache when token/org match). | Calls `GET /api/v1/auth/mobile-bootstrap`, which wraps `get_auth_bootstrap` and resolves linked `driver` and `vendor` profiles by `zolexora_id`, `email`, or `phone_number`. |
| **Onboarding & Org Switching** | Unlinked users (`!authMe.organisation_id`) redirect to `/onboarding`. `switchBusiness()` clears cache and signs out the business session for workspace re-selection via MyAccount. | Requires an existing workspace (`!boot.me.organisation_id` raises an error pointing to MyAccount). `switchBusiness()` clears/revokes the active session and routes back to sign-in. |
| **Permissions & Persona UI** | Permission helpers (`isCommander`, `hasPermission(module, page, action)` matching `module.page.action` or `fleetcores:module_page:action`) and `PermissionRoute` gate routes/actions. | Derives `activeMode` (`driver`, `vendor`, `driver_vendor`, `supervisor`, `owner_ops`, `fleet_manager`, `finance_manager`) via `resolvePersonas(bootstrap)` to configure tabs in `(tabs)/_layout.tsx`, alongside raw `permissions` in `AuthContext`. |

---

## Key File Reference

### `fleet-webapp`
- Routing, storage mode setup & legacy purge: `Applications/FleetCores/applications/fleet-webapp/src/App.tsx`
- Central MyAccount OAuth redirect: `Applications/FleetCores/applications/fleet-webapp/src/components/CentralAuthRedirect.tsx`
- OAuth callback handler: `Applications/FleetCores/applications/fleet-webapp/src/pages/OAuthCallbackPage.tsx`
- Auth state, background refresh, focus revalidation, permissions: `Applications/FleetCores/applications/fleet-webapp/src/features/auth/AuthContext.tsx`
- Tab-scoped session storage & bootstrap cache: `Applications/FleetCores/applications/fleet-webapp/src/lib/session.ts`
- Authenticated fetch & 401 refresh retry: `Applications/FleetCores/applications/fleet-webapp/src/lib/api.ts`
- Workspace/org route guard: `Applications/FleetCores/applications/fleet-webapp/src/routes/ProtectedRoute.tsx`

### `fleet-corporate`
- Infisical public URL & OAuth config: `Applications/FleetCores/applications/fleet-corporate/app.config.js`, `Applications/FleetCores/applications/fleet-corporate/src/lib/config.ts`
- Root providers & stack routes: `Applications/FleetCores/applications/fleet-corporate/app/_layout.tsx`
- MyAccount OAuth `<WebView>` / web redirect login: `Applications/FleetCores/applications/fleet-corporate/app/(auth)/login.tsx`
- Web OAuth callback route: `Applications/FleetCores/applications/fleet-corporate/app/auth/callback.tsx`
- Tab gating & persona tabs: `Applications/FleetCores/applications/fleet-corporate/app/(tabs)/_layout.tsx`
- Auth state & foreground revalidation: `Applications/FleetCores/applications/fleet-corporate/src/context/AuthContext.tsx`
- Pure-TS PKCE `S256` helpers: `Applications/FleetCores/applications/fleet-corporate/src/lib/pkce.ts`
- OAuth authorize/token exchange, refresh & revoke: `Applications/FleetCores/applications/fleet-corporate/src/lib/authApi.ts`
- SecureStore / web `sessionStorage` wrapper: `Applications/FleetCores/applications/fleet-corporate/src/lib/storage.ts`
- Authenticated fetch & 401 retry: `Applications/FleetCores/applications/fleet-corporate/src/lib/api.ts`
- Persona resolution: `Applications/FleetCores/applications/fleet-corporate/src/lib/personas.ts`

### FleetCores Backend
- Bootstrap & mobile bootstrap endpoints: `Applications/FleetCores/fleet-services/backend/app/modules/identity/users/routes.py` (`/api/v1/auth/bootstrap`, `/api/v1/auth/mobile-bootstrap`)
