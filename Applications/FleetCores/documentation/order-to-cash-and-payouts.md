# FleetCores End-to-End Flow: Booking Creation to Billing & Vendor Payments

> **Living Document**: Update this file whenever booking, duty, trip, billing, invoicing, payment, payable, settlement, or P&L behavior changes.
> See also [booking-lifecycle-and-rate-card-locking.md](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/documentation/booking-lifecycle-and-rate-card-locking.md) for rate-card locking rules.

---

## 1. End-to-End Flow Diagram

```text
[Setup: Clients, Vendors, Vehicles/Drivers(vendor_id), Services, Master Sheet, Paired Rate Cards]
                                          │
                                          ▼
  ┌──────────────────┬────────────────────┼─────────────────────┐
  ▼                  ▼                    ▼                     ▼
Manual Booking    Bulk CSV          Recurring Roster       YatraaGo Intake
(DRAFT/REQUESTED) (DRAFT)           (is_template=True)     (REQUESTED)
  │                  │                    │                     │
  └──────┬───────────┘          POST /rosters/{id}/             │
         │                        generate-duties               │
         ▼                                │                     │
  POST /bookings/{id}/confirm             │                     │
  (Pins rate_card_version_id)             │                     │
         │                                │                     │
         ▼                                ▼                     │
  POST /bookings/{id}/create-duty ◄───────┘                     │
  (Duty: UNASSIGNED -> ASSIGNED)                                │
         │                                                      │
         ├───────[Optional] Captain Market (/captain-market/requests)
         │                 └─► COMPLETED -> Direct APPROVED Payable (CAP-*)
         ▼
  Dispatch & Execution:
  DISPATCHED -> POST /trips/duties/{id}/start (STARTED + Trip IN_TRANSIT)
             -> ARRIVED_PICKUP -> IN_TRANSIT -> ARRIVED_DROP
             -> POST /trips/{id}/complete -> Trip TRIP_COMPLETED
             -> permitted member POST /duties/{id}/complete -> Duty DUTY_COMPLETED
                                          │
                                          ▼
                         auto_generate_trip_invoice()
                  ┌───────────────────────┴───────────────────────┐
                  ▼                                               ▼
       CUSTOMER SIDE (Client)                          VENDOR SIDE (Supplier)
       - FinancialSnapshot (CUSTOMER)                  - Resolve vendor_id (Vehicle -> Driver)
       - BillingRecord (PENDING -> INVOICED)           - FinancialSnapshot (VENDOR)
       - Invoice (DRAFT + lines + tax_lines)           - Payable (PAY-*, DRAFT)
                  │                                               │
                  ▼                                               ▼
       POST /invoices/{id}/finalize                    POST /payables/{id}/approve
       POST /invoices/{id}/pdf                         POST /payables/{id}/settlements
       POST /adjustments (CN/DN -> updates due)        POST /payables/{id}/pdf
       POST /payments (+ reconcile-statement CSV)      POST /payables/statements (VSS-*)
                  │                                               │
                  └───────────────────────┬───────────────────────┘
                                          ▼
                         Profit & Loss (/api/v1/pl/summary)
                         Gross Profit = Revenue Net - (Payables + Expenses)
```

---

## 2. Detailed Stage-by-Stage Reference

### Stage 0 — Prerequisites
- **Operating Units & Staff Scoping (`/api/v1/operations/operating-units`)**:
  - Operating Units support parent/child sub-unit trees (`parent_operating_unit_id`, `i10000000042`) and explicit staff assignments via `operating_unit_members` (`i10000000044`).
  - [access_scope.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/operations/access_scope.py) resolves caller scope (`resolve_operational_scope()`):
    - **Commanders / Owners**: unrestricted across all Operating Units.
    - **Drivers, Vendors & Clients**: exempt from OU restrictions and persona-scoped to their linked records (drivers also match duties via active `VehicleDriverAssignment.vehicle_id`).
    - **OU-scoped Staff**: assigned Operating Units auto-expand downward to all child sub-units; unassigned staff are locked out (empty lists, zero dashboard KPIs, `403` on detail/mutations) across OUs, services, bookings, rosters, duties, dispatch, trips, vehicles, pairings, clients, rate cards, billing records, invoices, payments, payables, expenses, and P&L.
- **CRM (`clients`, `vendors`)**: Clients & Vendors are managed under `/api/v1/crm/clients` and `/api/v1/vendors`.
- **Fleet (`vehicles`, `drivers`) & Driver–Vehicle Pairing (`/api/v1/operations/vehicle-driver-assignments`)**:
  - `Vehicles` support optional `operating_unit_id` (`i10000000046`), CSV bulk import (`/api/v1/vehicles/bulk`), and OU-scoped CSV bulk edit (`/api/v1/vehicles/bulk-update`).
  - `Vehicle.vendor_id` and `Driver.vendor_id` link assets to a vendor; at finance time `vehicle.vendor_id` takes priority over `driver.vendor_id`.
  - Active Driver–Vehicle Pairings (`i10000000043`) enforce 1 active driver per vehicle and 1 active vehicle per driver (`unassigned_at IS NULL`) with editable handover timestamps.
- **Service Catalog & Master Sheet (`/api/v1/services`, `/api/v1/booking-field-schemas`)**: `OrganisationService` (`code`, `operating_unit_id`, `service_category`, `standard_fields`, `custom_fields`) defines what fields appear on booking forms and rate-card condition/output rules.
- **Paired Rate Cards (`/api/v1/rate-cards`)**: Every `RateCard` maps `(organisation_id, customer_id, booking_type=service.code)` with immutable `RateCardVersion`s (`effective_from`, `effective_to`). Each version holds `CUSTOMER` sell rules (`side="CUSTOMER"`) and optional per-vendor `VENDOR` cost schedules (`side="VENDOR"`, `vendor_id`).

### Stage 1 — Booking Creation & Confirmation
- **Single Manual Booking (`POST /api/v1/bookings`)**:
  - Requires `customer_id` (`NOT NULL`, `i10000000045`); resolves `operating_unit_id` from request or `OrganisationService.operating_unit_id`.
  - Starts in `DRAFT` or `REQUESTED` (cannot be created directly as `CONFIRMED`).
  - Validates schema fields, normalizes `route_info` (`passengers[]` / `cargo_items[]`), sets 4-digit `boarding_pin` and IST night-shift `escort_required` (`20:00–05:59 IST`), computes Master Sheet formulas, and assigns sequential `BK-YYYY-NNNNNN`.
  - If `status=REQUESTED` and `Organisation.auto_confirm_requested_bookings=True`, runs `_confirm_booking()`.
- **Bulk CSV (`POST /api/v1/bookings/bulk`)**: Atomically validates rows, inherits OU from request or service mapping, supports `booking_group`/`trip_ref` grouping, creates `DRAFT` rows (`source="BULK_CSV"`).
- **Recurring Shift Rosters (`POST /api/v1/rosters`, `GET /api/v1/rosters`, `POST /api/v1/rosters/import-csv`, `POST /api/v1/rosters/{id}/generate-duties`)**:
  - Created inside the Create Booking modal via "Recurring Shift Roster" (no separate `/rosters` page/tab), requiring `default_vehicle_id` in the UI, and scoped by Operating Unit.
  - Stored as `bookings.is_template=True` (`status=TEMPLATE`, `TPL-<ROUTE_CODE>`).
  - Generating duties inherits `operating_unit_id`, requires a vehicle (`req.vehicle_id` or `roster.default_vehicle_id`, auto-linking paired driver via `resolve_driver_for_vehicle()` when driver is omitted), creates daily `CONFIRMED` child bookings (`parent_booking_id`, `source="ROSTER"`) and `Duty` rows idempotently keyed by `Duty.notes = "ROSTER:<id>:<YYYY-MM-DD>"`.
- **Confirm Booking (`POST /api/v1/bookings/{id}/confirm` & `POST /api/v1/bookings/bulk-confirm`)**:
  - Resolves and permanently locks `booking.rate_card_version_id` via `select_rate_card_version()` (must match client, service, active, effective, and have at least one `CUSTOMER` rule).
  - Moves status to `CONFIRMED`. Amendments (`POST /api/v1/bookings/{id}/amend`) create a `DRAFT` revision and supersede the original on confirmation if no duty exists yet.
  - `POST /api/v1/bookings/bulk-confirm` confirms multiple bookings and, when `create_duties=True`, requires `vehicle_id` to create duties in bulk.

### Stage 2 — Duty Creation & Assignment
- **Create Duty (`POST /api/v1/bookings/{id}/create-duty`, `POST /api/v1/bookings/bulk-create-duties`, or `POST /api/v1/duties`)**:
  - Requires `booking.customer_id IS NOT NULL`, `booking.status == CONFIRMED`, `booking.rate_card_version_id IS NOT NULL`, and a scoped `vehicle_id` (`422` if omitted).
  - If `driver_id` is omitted, `resolve_driver_for_vehicle()` auto-links the vehicle's active paired driver; creates `Duty` (`DTY-YYYY-XXXXXXXX`) as `ASSIGNED` (if driver resolved) or `UNASSIGNED`.
- **Allocate Crew (`POST /api/v1/duties/{id}/assign`)**: Assigns scoped vehicle (auto-resolving paired driver if `driver_id` is omitted), driver, and optional supervisor.
- **Alternative — Captain Market (`/api/v1/captain-market/requests`)**: Dispatches directly to individual YatraaGo captains (`yatraago-capt`). On completion (`COMPLETED`), syncs `booking.status = COMPLETED` and directly inserts an `APPROVED` `Payable` (`CAP-<request_number>`), bypassing Duty/Trip/Customer Invoicing.

### Stage 3 — Dispatch & Trip Execution
- `POST /api/v1/duties/{id}/dispatch` → `DISPATCHED` (push + WebSocket + passenger alert)
- `POST /api/v1/trips/duties/{id}/start` (fallback `POST /api/v1/duties/{id}/start`) → moves `Duty.status` `DISPATCHED → STARTED`, syncs `Booking.status → IN_PROGRESS`, creates `Trip` (`TR-YYYY-XXXXXX`, `Trip.status = IN_TRANSIT`) with `start_odometer` and `share_token`
- `POST /api/v1/duties/{id}/arrived-pickup` → `ARRIVED_PICKUP`
- `POST /api/v1/duties/{id}/in-transit` → `IN_TRANSIT`
- `POST /api/v1/duties/{id}/arrived-drop` → `ARRIVED_DROP`
- `POST /api/v1/trips/{id}/complete` records Trip `TRIP_COMPLETED` and closeout data. A member with `operations.duties.complete` then calls `POST /api/v1/duties/{id}/complete`; the system checks safe-drop and service-required booking fields, marks the Duty `DUTY_COMPLETED`, transitions `Booking.status → COMPLETED` when all active duties finish, and triggers finance draft generation.

### Stage 4 — Billing, Invoices, Adjustments & Customer Payments
- **`auto_generate_trip_invoice()`**:
  - Runs in the authorized duty-completion transaction; required finance setup errors leave the duty incomplete.
  - Evaluates `CUSTOMER` rules via `FinancialEngine.calculate_snapshot()` → `FinancialSnapshot` + `BillingRecord`.
  - Builds a `DRAFT` `Invoice` (`INV-XXXXXXXX`) with `InvoiceLine`s and `InvoiceTaxLine`s and marks `BillingRecord.status = INVOICED`.
  - Evaluates `VENDOR` rules (if `vehicle.vendor_id or driver.vendor_id` has a matching schedule on the pinned `RateCardVersion`) → creates `FinancialSnapshot (side="VENDOR")` and `Payable (PAY-<duty_number>, status="DRAFT")`.
- **Manual Billing (`GET /api/v1/billing` + `POST /api/v1/invoices`)**:
  - Lists `BillingRecord`s (`PENDING` records appear here—including records unlocked when a `FINALIZED`/`DRAFT` invoice is cancelled via `POST /api/v1/invoices/{id}/cancel`) and consolidates selected records for one client into a new `DRAFT` invoice.
- **Invoice Actions**:
  - `POST /api/v1/invoices/{id}/finalize` → `FINALIZED`, locks `FinancialSnapshot.is_finalized=True`.
  - `POST /api/v1/invoices/{id}/pdf` → ReportLab PDF uploaded to R2.
  - `POST /api/v1/adjustments` → Credit/Debit notes (`CN-*` / `DN-*`) that also adjust `invoice.amount_due` and `invoice.status`.
- **Customer Payments & Receivables**:
  - `POST /api/v1/payments` → records receipt + `PaymentAllocation`s, updates `Invoice.amount_paid`, `Invoice.amount_due`, and `Invoice.status` (`PARTIALLY_PAID` / `PAID`).
  - `POST /api/v1/payments/reconcile-statement` → CSV bank reconciliation matching `provider_transaction_id`.
  - `GET /api/v1/invoices/reports/receivables-ageing` → overdue ageing buckets.

### Stage 5 — Vendor Payables, Settlements & P&L
- **Payables (`/api/v1/payables`)**:
  - `GET /api/v1/payables` lists `Payable`s (auto-created `PAY-*` / `CAP-*` or manual `POST /api/v1/payables`).
  - `POST /api/v1/payables/{id}/approve` moves `DRAFT` → `APPROVED`.
  - `POST /api/v1/payables/{id}/settlements` records payout against an `APPROVED` payable and marks `SETTLED` once `sum(Settlement.amount) >= grand_total`.
  - `GET /api/v1/payables/settlements/history` lists all settlement payouts across the org.
  - `GET/POST /api/v1/payables/statements` manages consolidated `VendorSettlementStatement` (`VSS-*`) records for a vendor/driver over a period.
  - `POST /api/v1/payables/{id}/pdf` generates Settlement Statement PDF in R2.
- **Expenses & P&L**:
  - `POST /api/v1/expenses` logs direct operational expenses.
  - `GET /api/v1/pl/summary` returns `total_revenue_gross`, `total_revenue_net`, `total_taxes_collected`, `total_vendor_driver_payables`, `total_operational_expenses`, `total_direct_costs`, `gross_profit`, `gross_margin_percentage`.

---

## 3. Tracked Fixes & Changelog

### 2026-12-09 — 8 Flow Fixes Applied
1. **Billing Records API (`GET /api/v1/billing`)** — **DONE**: Added `list_billing_records()` in [finance/billing/routes.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/finance/billing/routes.py) returning `BillingRecord` rows joined with `Client.name`, `Duty.duty_number`, and `FinancialSnapshot`. Updated [BillingPage.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/billing/BillingPage.tsx) to show `duty_number` and toast feedback.
2. **Adjustment Notes Schema + Invoice Balance Sync** — **DONE**: Updated [InvoicesPage.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/invoices/InvoicesPage.tsx) to send `customer_id`, `invoice_id`, `note_type`, `note_date`, `reason`, `lines`, and `tax_lines` matching `AdjustmentNoteCreateRequest`. Updated [adjustment_routes.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/finance/invoices/adjustment_routes.py) to reject `DRAFT`/`CANCELLED`/`VOID` invoices and update `Invoice.amount_due` and `Invoice.status` on Credit/Debit note creation.
3. **P&L Summary Field Names** — **DONE**: Updated [PnLReportsPage.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/reports/PnLReportsPage.tsx) to read `total_revenue_net`, `total_revenue_gross`, `total_taxes_collected`, `total_vendor_driver_payables`, `total_operational_expenses`, `total_direct_costs`, `gross_profit`, and `gross_margin_percentage`, plus date-range filters.
4. **Bank Statement Reconciliation CSV UI** — **DONE**: Wired "Reconcile CSV" in [PaymentsPage.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/billing/PaymentsPage.tsx) to upload multipart `FormData` to `POST /api/v1/payments/reconcile-statement` and render matched/unmatched/error results.
5. **Vendor Settlements & Payment History** — **DONE**:
   - Added `vendor_name`, `driver_name`, `duty_number`, and `settled_amount` enrichment in [payables/routes.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/finance/payables/routes.py) and [payables/schemas.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/finance/payables/schemas.py).
   - Fixed `driver.full_name` attribute bug in `generate_payable_pdf()`.
   - Added `GET /api/v1/payables/settlements/history` and `GET/POST /api/v1/payables/statements` (`VendorSettlementStatement`).
   - Updated [PayablesPage.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/billing/PayablesPage.tsx) (payee, duty, settled column, per-payable settlement history modal), [VendorSettlementsPage.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/billing/VendorSettlementsPage.tsx) (statement list + generator), and [VendorPaymentHistoryPage.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/billing/VendorPaymentHistoryPage.tsx) (settlement payout ledger).
6. **Invoice Tax Lines & Client Billing Address in PDF** — **DONE**: `build_invoice_from_records()` in [invoices/routes.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/finance/invoices/routes.py) now creates `InvoiceTaxLine` records for tax snapshot lines, and [pdf_service.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/finance/invoices/pdf_service.py) checks `customer.billing_address`.
7. **Duty Completion Finance Gate** — `_update_duty_status()` and bulk completion invoke `auto_generate_trip_invoice()` before commit. Customer invoice drafts and vendor payables (when a vendor is assigned) must be prepared for the duty to reach `DUTY_COMPLETED`; the helper also supports duties without a Trip.
8. **Recurring Roster Schedules, CSV Import & Duty Generation in `BookingsPage.tsx`** — **DONE**: Added [RecurringRostersModal.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/bookings/RecurringRostersModal.tsx) launched from a "Recurring Schedules" button in [BookingsPage.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/bookings/BookingsPage.tsx) (keeping no separate `/rosters` page or tab) with active toggle, `POST /api/v1/rosters/import-csv`, and `POST /api/v1/rosters/{id}/generate-duties`.

### 2026-12-10 — Operating Unit Scoping, Vehicle Enforcement & Finance Scope Fixes
1. **Unit Tests Aligned with OU Access Scope**: Updated mock contexts/DBs in [test_vehicle_driver_assignments.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/tests/test_vehicle_driver_assignments.py) and [test_service_booking_columns.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/tests/test_service_booking_columns.py) for `resolve_operational_scope()`.
2. **Vehicle Required on Bulk Duty Creation & Rosters**: Updated `BookingBulkActionRequest` in [bookings/schemas.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/operations/bookings/schemas.py), `_create_duties_for_confirmed_bookings()` in [bookings/service.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/operations/bookings/service.py), [rosters/routes.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/operations/rosters/routes.py), [BookingsPage.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/bookings/BookingsPage.tsx), and [RecurringRostersModal.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/bookings/RecurringRostersModal.tsx) to require a scoped vehicle when creating duties in bulk or generating roster duties (with active pairing driver auto-link).
3. **Full OU & Persona Scoping Across Rosters, OU Detail Routes & Finance**: Extended [access_scope.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/operations/access_scope.py), [operating_units/routes.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/operations/operating_units/routes.py), [rosters/routes.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/operations/rosters/routes.py), [billing/routes.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/finance/billing/routes.py), [invoices/routes.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/finance/invoices/routes.py), [payments/routes.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/finance/payments/routes.py), [payables/routes.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/finance/payables/routes.py), [expenses/routes.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/finance/expenses/routes.py), and [pl/routes.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/finance/pl/routes.py).
4. **Clientless UI Fallbacks Removed**: Cleaned stale `"No client (Internal)"` / `"No client"` labels in [BookingsPage.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/bookings/BookingsPage.tsx) and [DutiesPage.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/duties/DutiesPage.tsx).
