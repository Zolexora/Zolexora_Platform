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
  DISPATCHED -> ARRIVED_PICKUP -> POST /trips/duties/{id}/start (IN_TRANSIT)
             -> ARRIVED_DROP -> POST /trips/{id}/complete (or /duties/{id}/complete)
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
- **CRM (`clients`, `vendors`)**: Clients & Vendors are managed under `/api/v1/crm/clients` and `/api/v1/vendors`.
- **Fleet (`vehicles`, `drivers`)**: `Vehicle.vendor_id` and `Driver.vendor_id` link assets to a vendor. At finance time, `vehicle.vendor_id` takes priority over `driver.vendor_id`.
- **Service Catalog & Master Sheet (`/api/v1/services`, `/api/v1/booking-field-schemas`)**: `OrganisationService` (`code`, `service_category`, `standard_fields`, `custom_fields`) defines what fields appear on booking forms and rate-card condition/output rules.
- **Paired Rate Cards (`/api/v1/rate-cards`)**: Every `RateCard` maps `(organisation_id, customer_id, booking_type=service.code)` with immutable `RateCardVersion`s (`effective_from`, `effective_to`). Each version holds `CUSTOMER` sell rules (`side="CUSTOMER"`) and optional per-vendor `VENDOR` cost schedules (`side="VENDOR"`, `vendor_id`).

### Stage 1 — Booking Creation & Confirmation
- **Single Manual Booking (`POST /api/v1/bookings`)**:
  - Starts in `DRAFT` or `REQUESTED` (cannot be created directly as `CONFIRMED`).
  - Validates schema fields, normalizes `route_info` (`passengers[]` / `cargo_items[]`), sets 4-digit `boarding_pin` and IST night-shift `escort_required` (`20:00–05:59 IST`), computes Master Sheet formulas, and assigns sequential `BK-YYYY-NNNNNN`.
  - If `status=REQUESTED` and `Organisation.auto_confirm_requested_bookings=True`, runs `_confirm_booking()`.
- **Bulk CSV (`POST /api/v1/bookings/bulk`)**: Atomically validates rows, supports `booking_group`/`trip_ref` grouping, creates `DRAFT` rows (`source="BULK_CSV"`).
- **Recurring Shift Rosters (`POST /api/v1/rosters`, `GET /api/v1/rosters`, `POST /api/v1/rosters/import-csv`, `POST /api/v1/rosters/{id}/generate-duties`)**:
  - Created inside the Create Booking modal via "Recurring Shift Roster" (no separate `/rosters` page/tab).
  - Stored as `bookings.is_template=True` (`status=TEMPLATE`, `TPL-<ROUTE_CODE>`).
  - Generating duties creates daily `CONFIRMED` child bookings (`parent_booking_id`, `source="ROSTER"`) and `Duty` rows (`ASSIGNED` if default driver+vehicle set, else `UNASSIGNED`), idempotently keyed by `Duty.notes = "ROSTER:<id>:<YYYY-MM-DD>"`.
- **Confirm Booking (`POST /api/v1/bookings/{id}/confirm`)**:
  - Resolves and permanently locks `booking.rate_card_version_id` via `select_rate_card_version()` (must match client, service, active, effective, and have at least one `CUSTOMER` rule).
  - Moves status to `CONFIRMED`. Amendments (`POST /api/v1/bookings/{id}/amend`) create a `DRAFT` revision and supersede the original on confirmation if no duty exists yet.

### Stage 2 — Duty Creation & Assignment
- **Create Duty (`POST /api/v1/bookings/{id}/create-duty` or `POST /api/v1/duties`)**:
  - Requires `booking.status == CONFIRMED` and `booking.rate_card_version_id IS NOT NULL`.
  - Creates `Duty` (`DTY-YYYY-XXXXXXXX`) as `ASSIGNED` (if driver+vehicle provided) or `UNASSIGNED`.
- **Allocate Crew (`POST /api/v1/duties/{id}/assign`)**: Assigns driver, vehicle, and optional supervisor.
- **Alternative — Captain Market (`/api/v1/captain-market/requests`)**: Dispatches directly to individual YatraaGo captains (`yatraago-capt`). On completion (`COMPLETED`), syncs `booking.status = COMPLETED` and directly inserts an `APPROVED` `Payable` (`CAP-<request_number>`), bypassing Duty/Trip/Customer Invoicing.

### Stage 3 — Dispatch & Trip Execution
- `POST /api/v1/duties/{id}/dispatch` → `DISPATCHED` (push + WebSocket + passenger alert)
- `POST /api/v1/duties/{id}/arrived-pickup` → `ARRIVED_PICKUP`
- `POST /api/v1/trips/duties/{id}/start` → creates `Trip` (`TR-YYYY-XXXXXX`), sets `Duty.status = IN_TRANSIT`, records `start_odometer` and `share_token`
- `POST /api/v1/duties/{id}/arrived-drop` → `ARRIVED_DROP`
- `POST /api/v1/trips/{id}/complete` (or `POST /api/v1/duties/{id}/complete`) → marks `Trip`/`Duty` completed and triggers `auto_generate_trip_invoice()`.

### Stage 4 — Billing, Invoices, Adjustments & Customer Payments
- **`auto_generate_trip_invoice()`**:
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
7. **Duty Completion Auto-Billing** — **DONE**: `_update_duty_status()` in [duties/service.py](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/fleet-services/backend/app/modules/operations/duties/service.py) now invokes `auto_generate_trip_invoice()` on `DutyStatus.DUTY_COMPLETED`, and `auto_generate_trip_invoice()` safely supports `trip=None`.
8. **Recurring Roster Schedules, CSV Import & Duty Generation in `BookingsPage.tsx`** — **DONE**: Added [RecurringRostersModal.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/bookings/RecurringRostersModal.tsx) launched from a "Recurring Schedules" button in [BookingsPage.tsx](file:///home/chickenman/Documents/projects/Zolexora/Zolexora_Platform/Applications/FleetCores/applications/fleet-webapp/src/features/bookings/BookingsPage.tsx) (keeping no separate `/rosters` page or tab) with active toggle, `POST /api/v1/rosters/import-csv`, and `POST /api/v1/rosters/{id}/generate-duties`.
