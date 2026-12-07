# Zolexora Platform — Implementation Plan
**Roadmap for Building the Zero-Cost Autonomous Architecture & Control Plane**

> **Status:** Approved Roadmap  
> **Date:** 2026-10-09

This document outlines the step-by-step engineering plan to build the vendor-agnostic router, the telemetry dashboard, the hot-data profiler, the autonomous archiver, and the offline backup system.

---

## Phase 1: The Vendor-Agnostic Foundation (Routing & Secrets)
*Goal: Decouple the codebase from proprietary SDKs and establish the central router.*

- [ ] **Secrets Migration:** Map all generic URIs (`POSTGRES_CORE_URL`, `MONGO_URI`, `S3_ENDPOINT`) in the `admincore` Infisical vault.
- [ ] **Postgres Router:** Build `app/db/connections.py` using `asyncpg` to route traffic to the correct Postgres cluster based on the product mapping.
- [ ] **MongoDB Router:** Implement the `motor` routing logic to distribute NoSQL traffic across multiple free-tier Atlas clusters.
- [ ] **Media Router:** Implement the S3 (`boto3`) router to point to Cloudflare R2, decoupled from Cloudinary.

## Phase 2: Database Initialization (Schemas & Storage)
*Goal: Physically provision the free-tier infrastructure safely.*

- [ ] **Postgres Schemas:** Execute `scripts/db/migrate-schemas.sql` to create isolated namespaces (e.g., `ims`, `fleetcores`) within the 4 core Supabase Postgres instances to prevent table collisions.
- [ ] **R2 & Cloudinary Sync:** Provision the Cloudflare R2 buckets and configure the 13+ Cloudinary accounts with "Auto-Upload/Fetch" to read directly from the R2 master copies.
- [ ] **MongoDB Clusters:** Provision initial M0 clusters across isolated Atlas projects.

## Phase 3: The Telemetry & Profiling Backend
*Goal: Gather the data required for the Advanced UI to make archiving decisions.*

- [ ] **Capacity Telemetry Script:** Write background tasks to query `pg_database_size()` and MongoDB `db.stats()` every 5 minutes.
- [ ] **Hot Data Profiler Script:** Write scripts to query Postgres `pg_stat_user_tables` (tracking `idx_scan`, `seq_scan`, `n_tup_ins`) and Mongo `$indexStats` to measure exactly which tables/collections are accessed most frequently.
- [ ] **API Layer:** Create FastAPI endpoints in `admincore` to expose this real-time data to the frontend.

## Phase 4: The Advanced UI (Admincore Control Plane)
*Goal: Build the "Command Center" dashboard in the Admincore Next.js frontend.*

- [x] **Capacity Dashboard:** Visual progress bars show the 500 MB (Postgres) and 512 MB (MongoDB) reference limits for configured cloud databases; provider plan limits are not detected.
- [x] **Hot Data Profiler UI:** The database screen lists up to 50 largest and 50 most-scanned PostgreSQL tables per connection, with cumulative scan and insert counters.
- [x] **Archive Exclusion Review Pins:** Admins can pin tables into `ADMIN_DATA_DIR/archive_exclusions.json`. Date-based estimates show matching rows for review but exclude pinned tables from archive-candidate counts; the future archive job must enforce the same rule. No archive job currently moves data.
- [x] **Date-Based Archive Estimate:** For PostgreSQL, admins can choose a listed table, a supported date/timestamp column, and an explicit UTC cutoff. `EXPLAIN` planner statistics estimate eligible rows and a proportional table/index/TOAST footprint without scanning, moving, or deleting records. Estimates depend on database statistics; MongoDB retains its aggregate capacity estimate.

## Phase 5: The Autonomous Archiver (Auto-Migration)
*Goal: The background worker that prevents databases from crashing when they hit 90% capacity.*

- [x] **Threshold Monitor:** Admincore runs a background monitor every five minutes and logs transitions into and out of the 90% `CRITICAL` capacity state. It does not modify database data; notification routing and archival actions remain future work.
- [x] **Archive Candidate Exclusion (planning):** The date-based planner consults the pinned-table list and excludes pinned tables from candidate counts. The future copy/delete job must enforce the filter before processing rows.
- [x] **Archive Destination Registry:** Admins can register a separate PostgreSQL destination by Infisical key reference. Admincore stores only the reference in its protected data directory and checks reachability with `SELECT 1`; it does not write to the destination.
- [ ] **Exclusion Filter in Archive Job:** The future copy/delete worker must recheck `archive_exclusions.json` immediately before processing each table.
- [ ] **Dynamic Archiving Logic:** Define per-table date policies. The worker must calculate a cutoff, copy in bounded batches, record an idempotent run ledger, verify destination rows before source deletion, and recheck pins before each batch.

## Phase 6: The Hybrid CI/CD & Backup Automation System
*Goal: Build the three-platform automation engine (GitHub + GitLab + Fly.io) for CI/CD and nightly backups.*

### 6a — Fly.io Self-Hosted Runner Setup
- [ ] Create a Fly.io account and provision a free always-on VM.
- [ ] Install the **GitHub Actions self-hosted runner** on the Fly.io VM.
- [ ] Install the **GitLab CI/CD self-hosted runner** on the same Fly.io VM.
- [ ] Install `rclone`, `pg_dump`, and `mongodump` on the VM.
- [ ] Verify both runners appear as "Online" in GitHub and GitLab dashboards.

### 6b — GitHub Actions Hybrid Workflow
- [ ] Create `.github/workflows/ci.yml`: route lint/tests to `ubuntu-latest` (free cloud minutes) and Docker builds/deploys to `self-hosted` (Fly.io, zero minutes).
- [ ] Store all Postgres and Mongo URIs as encrypted GitHub Secrets.

### 6c — GitLab Backup Workflow
- [ ] Create `.gitlab-ci.yml` with a `backup` stage scheduled at `0 2 * * *` (2:00 AM daily).
- [ ] Route the backup job exclusively to `self-hosted` (Fly.io runner, zero minutes consumed).
- [ ] **Postgres Backups:** Automate `pg_dump` iteration across all configured Postgres URIs.
- [ ] **Mongo Backups:** Automate `mongodump` execution.
- [ ] **rclone Pipeline:** Configure `rclone` remotes for GDrive, OneDrive, and Nextcloud.
- [ ] Store Google Service Account JSON, OneDrive refresh token, and Nextcloud WebDAV credentials as GitLab CI/CD Variables.
- [ ] Compress all dumps into a single encrypted archive and upload to all three destinations simultaneously.


## Phase 7: Email Infrastructure (Router + Log Backup + UI Monitor)
*Goal: Build the unified email sending router, the nightly log backup pipeline, and the Email Control Center in the Admincore UI.*

### 7a — Email Router (Admincore FastAPI)
- [x] Register provider accounts as Infisical key references in Admincore; each account has a daily recipient limit and a protected usage counter.
- [x] Route through active provider accounts, skip accounts at the configured 90% daily threshold, and fail over only after definite rejection; ambiguous outcomes stop for reconciliation.
- [x] Add a product-authenticated `POST /api/email/dispatch` endpoint with per-product recipient caps. AuthGuard and its registration functions share the `authguard` slug; RentoEasy, FleetCores, and LaunchPad use their own slugs. Product key provisioning and delivery cutovers remain open.
- [x] Keep provider API values in Infisical; Admincore stores only key references in its protected data directory.

### 7b — Nightly Log Backup (Fly.io GitLab Runner)
- [ ] Add a `log-backup` stage to `.gitlab-ci.yml` scheduled at `0 1 * * *` (1:00 AM daily, before Resend's 1-day logs expire).
- [ ] Write `scripts/email/backup_logs.py`:
  - Pull sent email records from Resend API (`/emails` endpoint).
  - Pull delivery events from SendGrid Activity API.
  - Pull statistics from Brevo Transactional API.
  - Upsert all records into MongoDB `email_logs` collection.
- [ ] Route the job to `self-hosted` (Fly.io runner, zero GitLab minutes consumed).

### 7c — Email Control Center UI (Admincore Next.js)
- [x] **Live Usage Gauges:** Query the FastAPI router's usage counters and display real-time progress bars per provider account (turns red at 90%).
- [x] **Delivery Health Table:** Aggregates sent, failed, unknown, delivery, bounce, open, and click outcomes by product from the configured MongoDB mirror, with an explicit fallback to the latest 10,000 local logs. A SQLite outbox retries failed mirror writes and webhook updates; the UI reports any backlog that remains.
- [x] **Permanent Log Search:** Admincore searches the configured MongoDB mirror with product, provider, status, text, date, and pagination filters; when MongoDB is unavailable or unconfigured, it falls back to the latest 10,000 local logs and reports the selected source and mirror backlog.
- [x] **Alert Rules UI:** Platform admins configure per-product bounce-rate thresholds and provider-usage alerts. Rules are validated, atomically saved as `email_alert_rules.json` in Admincore's protected data directory, and evaluated against current delivery and quota data.

## Phase 8: Dual Production Deployment & Unified Monitoring
*Goal: Deploy all 11 products across both Production-1 and Production-2 simultaneously with automatic failover and a single monitoring panel.*

### 8a — Production-1 Setup (Free Cloud Tiers)
- [ ] Deploy all Next.js frontends to Vercel (one project per product, auto-deploy on push).
- [ ] Deploy Admincore FastAPI to Fly.io VM 1.
- [ ] Deploy IMS + Marketplace FastAPIs to Fly.io VM 2.
- [ ] Deploy FleetCores + Zolexora AI FastAPIs to Fly.io VM 3.
- [ ] Deploy Engage, Clarity FI, Maun Kavach, Textile Care, Rento Easy backends to Render.
- [ ] Register all Render service URLs on UptimeRobot (free, 5-min ping interval) to prevent sleep.
- [ ] Configure one Cloudflare Worker per product as the edge API gateway.

### 8b — Production-2 Setup (K3s on Oracle Cloud)
- [ ] Create Oracle Cloud Always Free account and provision 2 VMs (4 CPU, 24GB RAM each).
- [ ] Install K3s on VM 1 (control plane) and VM 2 (worker node).
- [ ] Install Nginx Ingress Controller and cert-manager inside K3s.
- [ ] Write Kubernetes Deployment and Service manifests for all 11 products.
- [ ] Write HPA (HorizontalPodAutoscaler) configs for all backends (scale 1→5 at 70% CPU).
- [ ] Configure GitHub Container Registry (ghcr.io) as the image registry.
- [ ] Configure rolling update strategy (maxUnavailable: 0) for zero-downtime deploys.

### 8c — CI/CD Pipeline (GitHub Actions + GitLab CI)
- [ ] GitHub Actions: Build and push Docker images to ghcr.io on every push to `main`.
- [ ] GitHub Actions: Deploy to Production-1 (Fly.io + Vercel) using `ubuntu-latest` runners.
- [ ] GitLab CI: Deploy to Production-2 (K3s via kubectl) using Fly.io self-hosted runner.
- [ ] Configure rollback trigger: if health check fails post-deploy, automatically `kubectl rollout undo`.

### 8d — Monitoring Stack (K3s)
- [ ] Install Prometheus inside K3s to scrape metrics from all 11 product containers.
- [ ] Install Grafana inside K3s and configure dashboards for CPU, RAM, request rate, error rate.
- [ ] Install Grafana Loki inside K3s for unified log aggregation across all containers.
- [ ] Expose Grafana via the Nginx Ingress at `grafana.admin.zolexora.com`.

### 8e — Unified Monitoring Panel (Admincore UI)
- [ ] **Service Health Tab:** FastAPI endpoint polls Fly.io, Render, Vercel, and K3s health endpoints every 60 seconds and displays a live status grid.
- [ ] **Grafana Embed Tab:** Embed the K3s Grafana dashboard inside Admincore via iframe.
- [ ] **Cloudflare Traffic Tab:** Pull request and bandwidth stats from all 13 Cloudflare accounts via API.
- [ ] **Uptime History Tab:** Pull 30-day uptime data from UptimeRobot API.
- [ ] **Deployment History Tab:** Log every CI/CD deployment event with version, timestamp, and status.
- [ ] **Alerts:** Send failure alerts via the Email Router (Phase 7) and configurable webhooks.

### 8f — Automatic Failover (P1 → P2)
- [ ] Create a Cloudflare Worker (CF Account 12) that pings every Production-1 service every 60 seconds.
- [ ] If 3 consecutive health checks fail, the Worker automatically updates DNS routing to point to the equivalent Production-2 K3s service.
- [ ] Send immediate alert via Email Router and webhook when failover is triggered.
- [ ] Auto-revert to Production-1 once health checks pass again.

## Phase 9: Multi-Cloud Management System (CMS) for 39 Accounts
*Goal: Build a centralized Cloud Management System in the Admincore to manage 13 Cloudflare, 13 AWS, and 13 Azure accounts.*

### 9a — CMS Backend (FastAPI + Pulumi/SDKs)
- [ ] Create `app/cloud/registry.py` to securely store 39 sets of cloud provider credentials using Infisical.
- [ ] Build background polling workers using AWS `boto3` and Azure SDK for Python to fetch live billing/quota data.
- [ ] Write the Automated Failover logic: If an AWS account hits 90% of its EC2/Lambda limit, programmatically spin up an Azure App Service fallback and update Cloudflare routing.
- [ ] Expose an internal API endpoint `/api/cms/deploy-target` for GitHub Actions to dynamically request the least-utilized account for its next deploy.

### 9b — CMS Frontend (Admincore UI)
- [ ] **Fleet Dashboard:** Create a Next.js view visualizing the health and quota usage of all 39 accounts.
- [ ] **Zero-Cost Sentinel UI:** Build the billing dashboard that aggregates costs across all accounts, triggering giant red alerts if any account exceeds $0.00.
- [ ] **Traffic Router UI:** A drag-and-drop interface mapping products to their active deployment accounts.

## Phase 10: Authentication, Multi-Tenancy & Zolexora ID
*Goal: Enforce strict product-isolated auth with universal Zolexora ID generation across production (Firebase), backup (Supabase), and testing (Zolexora).*

### 10a — Production & Backup Parity (Completed)
- [x] **Firebase Production Auth (`@zolexora/user-auth-firebase`):** Implement `webAuth`, `nativeAuth`, and `exchangeFirebaseToken` with Zolexora ID generator.
- [x] **Supabase 100% Identical Backup (`@zolexora/user-auth-supabase`):** Re-architected with identical method signatures and session exchange to serve as an instant hot backup.
- [x] **Testing & Staging Engine (`@zolexora/user-auth-zolexora`):** Connects to assigned PostgreSQL auth database + Resend API for real email delivery, verification, and Zolexora ID persistence.
- [x] **Organization Multi-Tenancy (`@zolexora/organization-auth`):** Created reusable RBAC models, PostgreSQL schema, and `ZX-ORG-XXXX-XXXX-XXXX` generator.
- [x] **Universal Zolexora ID:** Built canonical `ZX-XXXX-XXXX-XXXX` generator and validator across all authentication packages.

