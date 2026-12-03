# Sanitized feature inventory

## Evidence rules

This is a product-workflow inventory, not copied code or a database schema.
It records UI labels, route patterns, and value-free protocol metadata from an
authorised account. Tenant records, session tokens, raw DDP frames, request
bodies, and response bodies are excluded.

## Confirmed workflow surfaces

| Area | Observed workflow | What to compare in Zolexora Fleetcores |
| --- | --- | --- |
| Dashboard | Command search, alerts, compliance/expiry alerts, operational navigation | Global command/search, alert policy, role-scoped dashboards |
| Bookings | Status tabs; text and date filters; sortable list; 50-row pagination; create/edit routes | Booking lifecycle, query filters, pagination/cursors, booking form ergonomics |
| Booking creation | Customer, booker, passengers, route, vehicle group, duty type, timings, dispatch/bill-to, price/extras, notes, labels, attachment, unconfirmed flag | Our configurable service fields, request/draft/confirmed lifecycle, rate-card lock, attachment policy |
| Duties | Incoming, attention-needed, upcoming, booked, allotted, dispatched, completed, billed, cancelled, all | Map statuses deliberately; do not adopt names without matching the FleetCores duty lifecycle |
| Availability | Dedicated availability route | Vehicle/driver availability and conflict checks |
| Customer master | Customer list, groups, contacts/people, custom fields, profiles | Client organisation, contacts, custom booking fields, data isolation |
| Supplier master | Supplier list, groups, supplier drivers/vehicles | Vendor entity, vendor fleet/driver linking, vendor cost schedules |
| Fleet | Driver, vehicle, vehicle group, fuel, fuel station/cost, vehicle expense | Fleet data model, expense lifecycle, compliance expiry monitoring |
| Pricing | Separate customer and supplier grids filtered by duty type and city; additional KM/hour fields | **Do not copy**: retain Zolexora's paired rate-card version with client sell rules and multiple vendor-specific cost schedules |
| Billing & receivables | Billing, receipts, payment requests, credit/debit notes | Client billing snapshot, invoice state, payment application, audit history |
| Payables | Purchase duties, purchase invoices, purchase payments | Vendor payable generation from locked cost snapshot and settlement workflow |
| Communications | SMS details, WhatsApp messages, email, call logs, feedback forms | Message provider abstraction, delivery logging, consent, PII retention |
| Organisation | Business profile, branches/dispatch centres, employees, roles/permission profiles, bank accounts, taxes, labels, billing items, exports | RBAC, operating units, financial master data, least privilege |
| Reporting & integrations | Report requests, external GPS, webhook history, developer settings, Tally export | Report jobs, integration boundaries, webhook signing/retry/audit, data export controls |

## API/runtime observations

| Observation | Consequence for comparison |
| --- | --- |
| Meteor 2.16 single-page application | Treat client route names as static candidates; backend behavior requires authenticated, controlled observation |
| SockJS + Meteor DDP WebSocket | Reference application is subscription-driven rather than conventional resource REST for the observed flows |
| Named subscriptions for lookup/pricing/alert state | Compare FleetCores read models and realtime events by payload size, authorization scope, cache behavior, and invalidation—not by transport alone |
| CloudFront-hosted bundle and CSS | CDN delivery is independent from database/query performance |
| Sentry and LaunchDarkly references | Compare observability and controlled feature rollout capability separately from business features |

## What is not yet known

- Database engine, collection/table schema, indexes, query plans, or tenancy
  constraints.
- Exact server-side authorization and publication filtering for each role.
- Rate-card conflict resolution and effective-date behavior.
- Mutation payloads, validation, idempotency, retries, and audit trails.
- Actual list-query latency, payload size, cache hit rate, or realtime fan-out.

These cannot be safely inferred from a browser bundle or UI. They need either
read-only documented API contracts, a disposable controlled tenant, or internal
source/database access owned by the operator.

## Comparison standard for FleetCores

For every feature we keep or redesign, record:

1. User outcome and roles that may perform it.
2. FleetCores API contract, validation rules, authorization decision, and audit event.
3. Query shape, index/constraint plan, pagination/cursor rule, and expected
   maximum payload.
4. Async/realtime event only where it changes a user-visible decision.
5. Tests: happy path, authorization denial, tenant isolation, invalid input,
   idempotent retry, and a representative query-performance case.

The goal is functional parity only where it has business value. The retained
FleetCores design should be simpler where possible, with PostgreSQL constraints and
indexes, explicit FastAPI authorization, immutable finance snapshots, and
bounded payloads rather than copying the reference implementation.
