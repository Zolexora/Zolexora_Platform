# 13 Dynamic Account Router & Admin Monitoring Architecture

## 1. Overview & Core Philosophy

The Zolexora Platform relies on distributed cloud resources across multiple providers (Firebase, Cloudflare, Supabase, MongoDB Atlas). To avoid vendor lock-in, hardcoded quotas, and account creation maintenance bottlenecks, this system enforces four architectural principles:

1. **No Fixed Account Count:** The system never assumes a hardcoded number of accounts (e.g., 20 Firebase accounts or 39 Cloudflare accounts). The cluster dynamically expands ($N+1$) or contracts ($N-1$) at runtime.
2. **Infisical as the Single Source of Truth:** All active credentials, API keys, and service tokens are pulled live from Infisical. If a credential exists in Infisical and passes health checks, it is **Active**. If removed or expired, it is **Disconnected**.
3. **No Account Creation Feature:** The Admincore Panel and backend routers **never** attempt to create Google, Firebase, or cloud accounts programmatically (which violates ToS and triggers CAPTCHA/bot fraud blocks). Accounts are provisioned manually by human admins, and credentials are simply registered into Infisical.
4. **Instant Missing Credential Alerting:** If any product or service lacks an assigned credential or health check fails, the router immediately surfaces a high-priority diagnostic message in the Admin Panel and sends a notification.

---

## 2. Dynamic Router Architecture

The diagram below describes the target architecture. Current Admincore behavior and the remaining implementation gaps are listed in the following sections.

```mermaid
graph TD
    INFISICAL["Infisical Secrets Engine (Live Vault)"]
    ROUTER["Dynamic Account Router (admincore / backends)"]
    MONITOR["Admin Monitoring & Health Watchdog"]
    UI["Admincore UI (Fleet Dashboard)"]
    APPS["Product Backends (FleetCores, IMS, Marketplace, etc.)"]

    INFISICAL -->|Live Secret Polling & Webhook Sync| ROUTER
    ROUTER -->|Health Checks & Ping Probes| MONITOR
    MONITOR -->|Status: ACTIVE / DISCONNECTED / WARNING| UI
    MONITOR -->|Missing Credential Alert| UI
    ROUTER -->|Active Credential Pool| APPS
```

### 2.1 The Dynamic Account Lifecycle

> **Current Admincore behavior:** The fleet view probes product entrypoints in `Documents/ports.md`, separate routed web apps and backend health routes from Compose health checks or Nginx Host routes, both shared AuthGuard services, Admincore itself, and explicitly registered provider connections. Local checks use published ports and the configured Host routes; optional full health URLs in Admincore's Infisical path support deployments on other hosts. Private workers and databases are not discovered or probed through the Docker socket; each product needs an authenticated reporting contract before Admincore can claim their health. Connections are registered explicitly in the panel. Admincore stores Infisical key names, resolves their values with its read-only machine identity, probes configured providers, and reports latency. Missing referenced keys mark a connection `DISCONNECTED` and produce a critical dashboard diagnostic with the expected key name and Infisical path; failed provider probes mark it `DEGRADED` with a safe status detail. Degraded product checks produce an in-panel summary; external alert delivery is not configured. Database telemetry includes the 50 largest and 50 most-scanned PostgreSQL tables per connection, with cumulative scan/insert counters and statistics reset time. Email history is bounded to 10,000 local logs, mirrored to MongoDB when configured, and supports paginated search and UTC date filtering. The email page aggregates delivery, bounce, open, and click metrics by product over the full configured MongoDB mirror, falling back to locally retained logs if the mirror is unavailable. Resend events update delivery state when a signing secret is configured. `POST /api/email/dispatch` accepts dedicated per-product keys, enforces configured recipient caps, and sends through the provider pool; AuthGuard and its registration functions use the `authguard` slug, while RentoEasy, FleetCores, and LaunchPad use their own slugs. Product key provisioning and delivery cutover remain pending. Product credential bindings for other resources and general product traffic routing are not implemented; the email gateway remains the current provider failover path.

* **Planned discovery:** The Router scans Infisical namespace paths (e.g. `/shared/firebase/accounts/*` or `/AdminCore/clusters/*`).
* **Validation & Odd/Even Sharding:**
  * Validates token format, issuer, and connectivity with provider JWKS/APIs.
  * Disconnected/invalid accounts are quarantined with an alert without crashing active services.
* **Traffic Routing:**
  * Product traffic is routed across active accounts based on configured product bindings.
  * If an account hits 90% of its monthly free quota (e.g. 9,000 / 10,000 Phone OTPs), the router flags it as **QUOTA_THROTTLED** and switches new requests to the next available active account in that cluster.

---

## 3. Real-Time Admin Monitoring & Fleet Dashboard

The target Next.js `admincore` frontend is intended to provide a dedicated **Account Management & Router Monitor**. Admincore currently lists platform product entrypoints, shared AuthGuard services, explicitly registered connections, provider health, email usage, and the largest/most-scanned PostgreSQL tables with cumulative scan and insert counters. It does not discover unregistered provider accounts or report provider monthly quotas, API request counts, or per-account storage latency metrics.

### 3.1 Capabilities

1. **Dynamic Fleet Grid:**
   * Lists every discovered account by Provider, Alias, Project ID, Status (`ACTIVE`, `DEGRADED`, `DISCONNECTED`).
   * Displays live metrics: Remaining monthly OTPs, storage used (GB), API requests today, and latency.
2. **Missing Credential Diagnostics:**
   * If a product (e.g. `zolexora-engage`) does not have an active credentials record in Infisical, the dashboard displays:
     > ⚠️ **Configuration Alert:** `zolexora-engage` has no active Firebase/Database binding in Infisical (`/zolexora-engage`). Defaulting to fallback sandbox mode.
3. **Manual Disconnect / Re-Sync:**
   * Current Admincore can re-read registered connection records from Infisical without restarting the backend and can toggle a connection between `ACTIVE` and `DRAINING`.
   * `DISCONNECTED` is derived when a referenced Infisical key is missing; it cannot be set as an administrative status.

---

## 4. Error & Alert Messaging Protocol

The planned product-binding alert format is shown below. Admincore currently emits diagnostics for missing keys on registered connections; it does not yet identify product bindings or send Discord/Telegram notifications.

```json
{
  "event": "ROUTER_CREDENTIAL_MISSING",
  "severity": "CRITICAL",
  "provider": "firebase",
  "connection_id": "registered-connection-id",
  "connection_alias": "Fleet Firebase",
  "expected_secret": "FIREBASE_PROJECT_ID",
  "infisical_path": "/AdminCore/FIREBASE_PROJECT_ID",
  "message": "Connection 'Fleet Firebase' (firebase) is disconnected because the Infisical key 'FIREBASE_PROJECT_ID' is missing. Restore it, then reload connections.",
  "timestamp": "2026-10-13T11:50:00Z"
}
```

Current diagnostics are returned by the account API and shown in the Admincore fleet banner and Connections page. Product-level binding alerts and external notifications remain planned work.
