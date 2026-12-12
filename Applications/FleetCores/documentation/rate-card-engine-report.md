# Unified Rate Card Engine — Assessment and Design

**Status:** discussion document; no implementation changes proposed here.  
**Scope:** FleetCores booking, rating, billing, vendor payment, deployment, and health-check paths.

## Executive summary

FleetCores already has the right core direction: a single `RateCard` has effective-dated `RateCardVersion` records, and each version can contain both customer (`CUSTOMER`) sell rules and vendor-specific (`VENDOR`) cost rules. It is therefore not two independent rating engines that need to be merged at the database level.

The next design step should be to make this model explicit and complete: one commercial card/version should calculate a client receivable and, where a third-party vendor is assigned, a vendor payable from the same frozen operational facts. Both outputs must be immutable and traceable to the exact rules used.

## Current source-of-truth model

### Commercial configuration

| Entity | Current responsibility |
| --- | --- |
| `rate_cards` | Header scoped to an organisation, client, service/booking type, vehicle type, currency, and active state. |
| `rate_card_versions` | Effective-dated versions, numbered per card; later edits create a new immutable version. |
| `rate_card_rules` | Ordered rules with a `side`: `CUSTOMER` for client billing or `VENDOR` for vendor cost. Vendor rules require a `vendor_id`. |
| `financial_snapshots` | Immutable calculated outcome. It records the side, linked booking/duty/trip, rate-card version, vendor when applicable, operational inputs, totals, and pricing run. |
| `financial_snapshot_lines` | The auditable per-rule charges and taxes that make up a snapshot. |

The paired model was introduced in migration `c10000000025_paired_rate_card_engine.py`. It keeps a customer rate and one or more vendor schedules under the same version rather than maintaining unrelated client and vendor cards.

### Operational and accounting lifecycle

1. A booking begins as `DRAFT` or `REQUESTED`.
2. On confirmation, FleetCores resolves an active, exact client-and-service rate-card version and pins it to `booking.rate_card_version_id`.
3. A duty may be created only after that rate is locked.
4. The financial engine obtains operational facts from the booking, duty, trip, vehicle, and vendor assignment: distance, duration, waiting, tolls, parking, fuel, stops, passenger/cargo metrics, time, zones, and custom fields.
5. It evaluates customer rules into a revenue snapshot and vendor rules into one cost snapshot per vendor schedule.
6. Billing/invoice records consume the customer output; payables and settlements should consume the vendor output.

The strict client-and-service rate selection is a good safety property: a universal card is not silently used in place of a negotiated client card.

## What is already strong

- Booking confirmation locks an effective version before a duty can be created.
- Rules are sequenced and support `STACK` and `EXCLUSIVE` application modes with conflict groups and priorities.
- One version can contain several vendor schedules, each targeting a specific vendor.
- Financial snapshots preserve the operational facts and individual lines used for calculation, which protects historical invoices and settlements from later card changes.
- Draft/requested bookings remain editable; confirmed pricing inputs require an amendment rather than mutation.

## Gaps to close before calling it a complete commercial engine

1. **Vendor selection must be operationally explicit.** A booking locks a customer-valid version at confirmation, but a vendor schedule cannot be finally selected until the duty vehicle/driver and its vendor are known. The pricing run must record the selected vendor, schedule, and fallback decision.
2. **Cost needs a guaranteed downstream document.** Every applicable vendor-cost snapshot should produce one idempotent draft payable, linked to the snapshot. Manual exceptions should be separate adjustment lines, not edits to the calculated result.
3. **Rate eligibility needs a formal precedence contract.** Conditions are flexible JSON, but ambiguity must be rejected during configuration rather than resolved silently at trip completion.
4. **Margin must be first-class.** The UI and reporting should show customer charge, vendor cost, gross margin, exception/adjustment totals, and the rate versions used side by side.
5. **Exceptions need approval and audit.** A dispatcher may need an override for an emergency vehicle or negotiated trip, but the engine must retain the base calculation, override reason, approver, and before/after values.

## Recommended target design

Use one commercial rate card with two named schedules within each immutable version:

```text
Commercial Rate Card
└── Version (effective period, approval state, immutable once used)
    ├── Client Billing schedule
    │   └── CUSTOMER rules → receivable / invoice snapshot
    └── Vendor Payment schedules (zero or more)
        └── VENDOR rules per vendor → payable / settlement snapshot
```

The existing schema can represent this shape. Avoid adding a second top-level vendor rate-card table. Instead, strengthen the semantics around `RateCardVersion`, `RateCardRule.side`, `vendor_id`, the selected vendor, and the snapshots that result.

### Required invariants

- One confirmed booking has exactly one locked rate-card version.
- A completed duty has at most one finalized customer snapshot for its pricing run.
- A completed duty has at most one finalized vendor snapshot per assigned vendor.
- A snapshot records the card version, every selected rule, quantities, operational facts, currency, tax treatment, calculation time, and actor/system source.
- Finalized snapshots never change. Corrections create a new adjustment or reversal snapshot.
- A vendor schedule is used only when the duty is actually fulfilled by that vendor; owned fleet duties may legitimately have no vendor payable.
- A missing eligible customer schedule blocks confirmation. A missing vendor schedule should either block outsourced dispatch or create an explicit, approval-required `UNRATED_VENDOR_COST` exception—this is a business decision.

## Deterministic rule resolution

For both customer and vendor sides, determine eligibility first, then calculate only the winning/stackable rules.

Recommended match dimensions:

- client, vendor, service/booking type, operating unit, vehicle type/class;
- pickup/drop zone, route, stop count, passenger/cargo metrics;
- date, day of week, shift, time window, holiday/night classification;
- scheduled versus actual distance/duration, waiting, toll, parking, fuel policy;
- approved custom booking fields.

Recommended precedence, from most to least specific:

1. exact client + exact vendor + service + vehicle + route/zone;
2. exact client + exact vendor + service + vehicle;
3. exact client + service + vehicle;
4. exact client + service;
5. organisation default only if business policy permits it.

If two exclusive rules tie on applicability, specificity, and priority, reject the configuration or the rating run. Do not choose based on incidental database order.

## Rating output and accounting hand-off

One rating run should produce a shared set of frozen facts and two independently auditable results:

| Output | Owner | Downstream record |
| --- | --- | --- |
| Customer snapshot | Client billing schedule | Billing record, invoice, receipt reconciliation |
| Vendor snapshot | Assigned vendor schedule | Draft payable, approval, settlement statement/payment |
| Margin view | Derived; never an editable rate | Revenue less cost, including approved adjustments |

Typical rule types should cover base trip/minimum guarantee, kilometre slab, extra kilometre, hourly/extra hour, waiting, toll/parking/fuel pass-through, night/holiday surcharge, commission, deduction, tax, cancellation, and advance recovery.

## Recommended rollout plan

1. Confirm the deployed schema is at the current Alembic head and exercise current paired rules against representative completed trips.
2. Freeze the semantics of client confirmation, vendor assignment, and the no-vendor (owned fleet) case.
3. Make vendor snapshot-to-payable creation idempotent and transactional.
4. Add a rate-card editor with one version page: **Client Billing** and **Vendor Payment** sections, plus a margin preview. Do not present them as unrelated cards.
5. Add configuration validation for overlaps, missing vendor schedules, currencies, taxes, and prohibited condition combinations.
6. Add a dry-run/quote endpoint that returns selected rules, rejected candidates, facts, totals, and margin before a booking is confirmed or a duty dispatched.
7. Add scenario tests for vendor reassignment, owned fleet, multi-vendor work, cancellation, partial settlement, amended booking, toll/fuel evidence, tax, and historical immutability.

## Product decisions needed

1. Can a client booking be subcontracted to a different vendor on each duty/trip?
2. Is a vendor rate mandatory before a third-party vehicle is dispatched, or may it proceed with approval as an exception?
3. Should driver payments be vendor schedules, direct driver schedules, or only a payable adjustment category?
4. Which costs are pass-through to the client, absorbed by the service provider, or charged to the vendor?
5. Does a cancellation create a client fee, vendor fee, both, or neither?
6. Who can override a calculated price/cost, and what approval threshold is required?

## FleetCores audit findings to resolve alongside the work

### High — source-controlled deploy path does not run Alembic migrations

The backend image copies the Alembic files but starts Uvicorn directly. The FleetCores deployment workflow builds images and triggers Render deploys without a repository-managed migration job. A schema-dependent release can therefore run code before its migration unless Render has an external migration mechanism.

Required outcome: a single, authenticated, non-concurrent migration job must run and succeed before the new backend revision receives traffic. The same CI path should validate that Alembic has one head before applying the migration.

**Implemented:** the FleetCores Docker workflow now runs a staging migration gate after image creation and before Render deployment. It loads staging-only configuration through Infisical, installs dependencies from `uv.lock`, requires exactly one Alembic head, applies `alembic upgrade head`, and confirms that the live revision is the expected head. The workflow's existing non-cancelling per-branch concurrency group serializes these migration runs.

### High — public tracking links lack permission and operational-scope enforcement

Any active organisation member can create a 72-hour public tracking link for any trip in that organisation. The unauthenticated link exposes live location, route/stops, vehicle registration, and the driver's first name.

Required outcome: require an explicit tracking/share permission, enforce duty/operating-unit/persona scope, record an audit event, and support link revocation. Consider returning less data on public links by default.

**Implemented:** creating a link now requires the existing `operations.tracking.view` or `operations.dispatch.view` permission and passes the caller through duty/operating-unit scope enforcement. Every issue or reuse is recorded as `TRIP_SHARE_LINK_ISSUED` in `audit_logs`, including expiry and whether an existing token was reused.

### Medium — readiness does not reflect failed bootstrap work

Role-template seeding and central permission-catalog registration are caught and only logged during application startup. `/ready` verifies the database, so it can return success even when permissions were not seeded or registered.

Required outcome: make mandatory bootstrap work fail startup, or expose and enforce a separate bootstrap-ready state before admitting traffic.

**Implemented:** startup now records role-template and permission-catalog bootstrap failures in process state. `/health` remains a liveness check, but `/ready` returns `503` with `bootstrap: unhealthy` after either failure, so the Compose health check prevents Nginx from admitting traffic to an incompletely bootstrapped API.

### Medium — FleetCores has no backend quality gate in its delivery workflow

The checked-in FleetCores Docker workflow builds and deploys images; repository-wide CI performs static policy checks. It does not run the backend test suite, lint, or migration validation before release.

Required outcome: run backend tests with Infisical-provided test configuration, lint, Alembic lineage/SQL validation, frontend builds, and mobile type checks before publishing/deploying images.

**Implemented:** the FleetCores release workflow now runs these checks using Infisical's `/FleetCores` development configuration before GHCR image publication. Image creation, staging migration, and Render deployment are blocked unless this verification job passes. Because the existing source has a large Ruff style-debt backlog, the release gate initially enforces Ruff's fatal parser/name-resolution rules; full style enforcement remains a dedicated cleanup task. Staging credentials remain reserved for the migration and deployment stages.

## Verification performed during this review

- Web and admin production builds passed.
- All three mobile applications passed TypeScript checks.
- Python bytecode compilation passed.
- Static Alembic inspection found 69 revisions, one head (`i10000000048`), and no missing parents.
- No committed `.env` files were found in FleetCores.
- Ruff could not be run because it is not installed in the checked backend virtual environment.
