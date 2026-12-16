# Booking Lifecycle and Rate-Card Locking

## Lifecycle summary

```text
DRAFT or REQUESTED → CONFIRMED → Duty → Assignment → Dispatch → Trip → Completion → Finance
                                                                                     │
         ┌───────────────────────────────────────────────────────────────────────────┴───────────────────────────────────┐
         ▼                                                                                                               ▼
   Client Receivables                                                                                             Vendor Payouts & P&L
   BillingRecord → Draft Invoice → Finalized → Adjustments (CN/DN) & Payments → Reconciled                       Draft Payable → Approved → Settlements & Statement (VSS) → P&L & Period Close
```

The booking is created in one of two initial states. Both paths join at
`CONFIRMED`. Confirmation is the financial commitment point: it resolves and
locks the exact rate-card version used for the rest of the lifecycle.

## Initial booking statuses

| Status | Who creates it | Meaning | Rate-card version |
|---|---|---|---|
| `DRAFT` | Service provider | Still being prepared. The service provider is creating the booking/duty requirement itself. | An eligible version may be selected, but is not locked. |
| `REQUESTED` | Client | Awaiting service-provider review and approval. | An eligible version may be selected, but is not locked. |
| `CONFIRMED` | Service provider | The booking has been accepted and is ready for operations to create a duty. | Resolved and permanently locked. |

Both `DRAFT` and `REQUESTED` bookings can be reviewed, amended, or cancelled.
Their next accepted state is `CONFIRMED`.

## 1. Booking is created

A booking is created from the Web application, client portal, mobile app, or a
CSV import.

The booking contains:

- client;
- service / booking type, such as ETS or SPOT;
- passenger or cargo service type;
- pickup and drop details;
- pickup date and time;
- stops;
- passenger or cargo information;
- custom booking fields; and
- optional driver or vehicle preferences.

When a service provider creates the booking directly, it starts as `DRAFT`.
When a client sends the booking to the service provider, it starts as
`REQUESTED`.

There is no financial commitment at this stage. After the client and service
are chosen, the user may select an active paired rate-card version. The system
checks that it belongs to that exact client and service and is effective at
selection time, then stores it as the booking's proposed version. Leaving it
empty keeps automatic selection available at confirmation.

A proposed `rate_card_version_id` is not a financial lock: it can be replaced
by creating or editing the draft/request before confirmation, and it is
validated again at confirmation.

## 2. Booking is reviewed and confirmed

The service provider reviews the booking before accepting it.

For a `DRAFT`, the provider finalises the booking it created internally. For a
`REQUESTED`, the provider reviews the client request and may amend the service,
route, schedule, stops, passengers/cargo, and custom values before acceptance.

For passenger bookings, confirmation can also establish:

- a boarding PIN;
- whether night-shift escort is required; and
- the final route and passenger details.

After validation, the provider changes the booking to `CONFIRMED`.

### Rate-card locking at confirmation

When a booking is confirmed, the system validates the proposed rate-card
version, or resolves one automatically when none was proposed, using:

- the service-provider organisation;
- the booking client;
- the booking service / booking type; and
- the confirmation timestamp.

## Amendments to confirmed bookings

A confirmed booking is financially locked and cannot have its pricing inputs
edited in place. Before any duty exists, an operations user can create an
amendment from that booking instead.

1. The system creates a separate `DRAFT` booking with source `AMENDMENT` and a
   link to the original booking.
2. The original booking remains unchanged while the amendment is edited.
3. Confirming the amendment resolves and locks a new exact rate-card version
   at that confirmation time, then cancels the original booking as superseded.
4. Operations creates a new duty from the confirmed amendment.

An amendment is rejected if the original booking already has a duty. Once
dispatch work has begun, changing commercial or operational facts requires the
separate cancellation/replanning or finance-adjustment workflow; it must not
rewrite a booked trip's audit or financial history.

The selected card version must be active and effective at the confirmation
time. It must match the same client and service; it must never be substituted
with a card for another service, another client, an expired version, or a
future version.

The exact `rate_card_version_id` is then saved on the confirmed booking and
never changed. This must be one atomic operation: either confirmation and the
rate-card lock both succeed, or the booking remains `DRAFT` or `REQUESTED`.

If no valid paired rate card exists, confirmation fails with a clear message
and no duty can be created.

## 3. Duty is created from the booking

An operations user creates a duty only after a booking is `CONFIRMED`.

A duty is the actual operational job that dispatch handles. It contains:

- a reference to the confirmed booking;
- planned start and end times;
- assigned or later-assigned driver;
- assigned or later-assigned vehicle; and
- duty status and event history.

The duty uses the rate-card version already locked on the confirmed booking. It
does not select a newer rate card and does not re-price the booking.

## 4. Driver, vehicle, and vendor are assigned

The dispatcher assigns or changes the driver and vehicle for the duty.

Vendor identity is derived during finance processing:

1. The vendor linked to the assigned vehicle has priority.
2. Otherwise, the vendor linked to the assigned driver is used.
3. If neither is vendor-linked, client billing can still be calculated, but no
   vendor payable is created.

One locked rate-card version can include multiple vendor-specific cost
schedules. The assigned vendor determines which vendor cost schedule applies.

## 5. Duty moves through operational states

For a passenger duty, the usual progression is:

```text
PLANNED → DISPATCHED → ARRIVED_PICKUP → IN_TRANSIT → ARRIVED_DROP → COMPLETED
```

During operations, the system can record:

- GPS and location events;
- passenger boarding PIN verification;
- stop-level status changes;
- escort verification;
- night safe-drop confirmation;
- FASTag tolls and other trip costs; and
- odometer readings, distance, waiting time, parking, and fuel values.

## 6. A trip starts

A trip is created against the duty when the journey begins.

The trip captures actual operational values, including:

- start and end time;
- start and end odometer;
- actual distance;
- toll and parking;
- waiting duration;
- GPS trail and live-tracking token; and
- stop progression, receipts, and proof of delivery where applicable.

The booking remains the commercial request, the duty is the dispatchable job,
and the trip is the actual journey execution.

## 7. Trip and duty complete

When the trip/duty completes, the system starts automatic finance processing.
It loads:

- the confirmed booking;
- the rate-card version locked when the booking was confirmed;
- actual trip values;
- the duty driver and vehicle;
- the resolved vendor, if any; and
- locked booking custom-field values that decide rates.

## 8. Client sell-rate calculation

The rate engine evaluates the client-side rules in the locked rate-card version.

Example:

```text
Department = Finance
Shift = Night
Vehicle category = Sedan
→ Client sell amount = ₹1,800
```

It creates an immutable client financial snapshot. The snapshot records the
matched rules, rate-deciding values, quantities, actual trip inputs, calculated
line items, and final total.

## 9. Vendor-cost calculation

If the assigned driver or vehicle belongs to a vendor, the rate engine evaluates
that vendor's cost schedule from the same locked rate-card version.

Example:

```text
Vendor = ABC Cabs
Department = Finance
Shift = Night
→ Vendor cost = ₹1,250
```

It creates a separate vendor financial snapshot and vendor payable. Client sell
values and vendor cost values must be stored separately so the vendor cost can
never overwrite the client sell value.

## 10. Invoice and payable are generated

After successful calculations, the system creates:

- a billing record for the client;
- a draft client invoice from the client sell snapshot;
- a draft vendor payable from the vendor cost snapshot, when a vendor applies;
- a gross-margin calculation.

```text
Client sell rate − Vendor cost = Gross margin
₹1,800 − ₹1,250 = ₹550
```

> See [order-to-cash-and-payouts.md](./order-to-cash-and-payouts.md) for endpoint-by-endpoint API details.

## 11. Client billing records and invoice consolidation

Auto-invoicing creates one `BillingRecord` per completed duty (linked to the
client financial snapshot), attaches it to a 14-day `DRAFT` invoice (`INV-*`),
and moves the billing record from `PENDING` to `INVOICED`. Service charge lines
become `InvoiceLine` items and tax snapshot lines become `InvoiceTaxLine` items.

If an organisation prefers consolidated periodic billing (or needs to regroup
trips onto another invoice), cancelling a `DRAFT` or `FINALIZED` invoice:

1. Marks that invoice `CANCELLED` with a cancellation reason.
2. Resets every linked `BillingRecord` back to `PENDING` with `invoice_id = NULL`.
3. Unlocks each linked `FinancialSnapshot` (`is_finalized = false`).

Finance staff can then select multiple `PENDING` billing records for the same
client and generate a single consolidated `DRAFT` invoice without re-running
or altering the locked rate-card calculation.

## 12. Invoice finalization and PDF issue

A `DRAFT` invoice stays open for internal review before it counts toward
recognized revenue or customer receivables:

```text
DRAFT → FINALIZED → PARTIALLY_PAID / PAID   (or CANCELLED / VOID)
```

- **Finalizing** moves the invoice from `DRAFT` to `FINALIZED`, records
  `finalized_at`, and permanently locks every linked client `FinancialSnapshot`
  (`is_finalized = true`). Only `DRAFT` invoices can be finalized.
- **PDF generation** is blocked while an invoice is `DRAFT`. Once finalized (or
  partially/fully paid), generating a PDF renders the invoice (including tax
  breakdown and client `billing_address`) and stores it in R2 (`pdf_url`).

## 13. Post-invoice adjustments (Credit & Debit Notes)

Once an invoice leaves `DRAFT`, its billed totals must not be silently edited.
Discounts, rate disputes, billing corrections, or extra post-trip charges are
issued as Credit Notes (`CN-*`) or Debit Notes (`DN-*`):

- Adjustments are allowed only on `FINALIZED`, `PARTIALLY_PAID`, or `PAID`
  invoices (never `DRAFT`, `CANCELLED`, or `VOID`) and must belong to the same
  client.
- Each note stores explicit line items and tax lines, is recorded as
  `FINALIZED`, and updates the invoice's `amount_due` and `status` immediately:
  - **Credit Note (`CN-*`)**: reduces `amount_due` (floored at `₹0`). If
    `amount_due` reaches `₹0` on a `FINALIZED` or `PARTIALLY_PAID` invoice, the
    invoice transitions to `PAID`.
  - **Debit Note (`DN-*`)**: increases `amount_due`. If a `PAID` invoice now
    has `amount_due > 0`, it reopens to `PARTIALLY_PAID` (when `amount_paid > 0`)
    or `FINALIZED`.

Example continuing the completed trip (`₹1,800` client sell):

```text
Finalized Invoice INV-A   = ₹1,800 due
Credit Note CN-1 (wait-time waiver) = −₹150
Updated amount_due        = ₹1,650
```

## 14. Customer payments, allocations, and bank reconciliation

Incoming client collections are recorded as `Payment` records (`SUCCESS` on
manual entry) and distributed via `PaymentAllocation`s:

1. One payment can be split across multiple `FINALIZED` or `PARTIALLY_PAID`
   invoices belonging to the same client, provided each invoice appears at most
   once, no allocation exceeds that invoice's `amount_due`, and total allocated
   amount does not exceed the payment amount.
2. Any remainder stays on the payment as `unallocated_amount` for future
   allocation.
3. Each allocated invoice increments `amount_paid`, decrements `amount_due`,
   and transitions to `PARTIALLY_PAID` (`amount_paid > 0`) or `PAID`
   (`amount_due == 0`).

For bank verification, uploading a UTF-8 CSV bank statement
(`date, amount, reference_number`) matches unreconciled payments by
`provider_transaction_id` within the organisation and stamps `reconciled_at`
once per reference. Outstanding invoices (`FINALIZED`, `PARTIALLY_PAID`,
`OVERDUE` with `amount_due > 0`) are tracked by overdue age in the receivables
ageing report.

## 15. Vendor payables and approval

On the supplier side, auto-generated `PAY-<duty_number>` records start in
`DRAFT` from the locked `VENDOR` financial snapshot (keeping vendor cost lines
separate from client sell lines). Completed Captain Market dispatches bypass
duties and directly create `APPROVED` payables (`CAP-<request_number>`), and
manual payables can also be created in `DRAFT`.

```text
DRAFT → APPROVED → SETTLED   (or CANCELLED)
```

A `DRAFT` payable must be reviewed and moved to `APPROVED` before payouts can
be recorded against it.

## 16. Vendor settlements and settlement statements

Once a payable is `APPROVED`, finance records payouts (`Settlement` rows with
`amount`, `settlement_date`, and `payment_reference`):

- Partial payouts are supported; multiple `Settlement` records can be logged
  against an `APPROVED` payable.
- Once cumulative `sum(Settlement.amount) >= grand_total`, the payable moves to
  `SETTLED`.
- Individual payable settlement PDFs can be generated and stored in R2.

For periodic vendor or driver payouts, finance can generate a consolidated
**Vendor Settlement Statement (`VSS-*`)** for one vendor or one driver over a
non-overlapping date range across all `APPROVED` and `SETTLED` payables in that
window, totalling `gross_payable`, `total_deductions`, `total_advances`, and
`net_payable`.

## 17. Operational expenses, toll statements, and Profit & Loss

Alongside vendor payables, finance tracks direct operating outflows:

- **Operational expenses**: recorded with date, category, amount, and optional
  R2 receipt upload (scoped by Operating Unit when attached to a booking/duty).
- **Toll statements**: uploaded (PDF, CSV, PNG, or JPEG up to 10 MB) to R2 with
  `reconciliation_status = PENDING` for toll verification alongside FASTag
  transaction records.

The **Profit & Loss summary** computes recognized profitability across the
filtered date range and caller Operating Unit scope:

| Metric | Source in Finance |
|---|---|
| `total_revenue_gross` | `sum(Invoice.grand_total)` for `FINALIZED`, `PARTIALLY_PAID`, `PAID` invoices |
| `total_revenue_net` | `sum(Invoice.taxable_amount)` for those recognized invoices |
| `total_taxes_collected` | `sum(Invoice.tax_amount)` for those recognized invoices |
| `total_vendor_driver_payables` | `sum(Payable.grand_total)` for `APPROVED` and `SETTLED` payables |
| `total_operational_expenses` | `sum(Expense.amount)` across captured expenses |
| `total_direct_costs` | `total_vendor_driver_payables + total_operational_expenses` |
| `gross_profit` | `total_revenue_net − total_direct_costs` |
| `gross_margin_percentage` | `(gross_profit / total_revenue_net) × 100` |

Example (ignoring taxes, adding `₹100` operational fuel/toll expense):

```text
Net revenue (FINALIZED invoice) = ₹1,800
Approved vendor payable         = ₹1,250
Operational expense             = ₹100
Total direct costs              = ₹1,350
Gross profit                    = ₹1,800 − ₹1,350 = ₹450 (25.00% margin)
```

*Note: `DRAFT` and `CANCELLED` invoices and `DRAFT` / `CANCELLED` payables are
excluded from recognized P&L totals until finalized/approved.*

## 18. Financial periods and Operating Unit scoping

- **Financial periods**: Periods are opened (`OPEN`) for an accounting date range
  and closed (`CLOSED`) once reconciliation, invoicing, and payable settlement
  review finish, capturing `closed_at` and `closed_by_user_id`.
- **Operating Unit & persona scoping**: Staff assigned to specific Operating
  Units see only billing records, invoices, adjustments, payments, payables,
  expenses, and P&L figures for duties/clients/vehicles in their Operating Unit
  subtree. Unassigned staff are denied access; drivers, vendors, and clients see
  only their own linked records.

## Finance document statuses

| Entity | States |
|---|---|
| `BillingRecord` | `ELIGIBLE` / `PENDING` → `INVOICED` (or `CANCELLED`; returns to `PENDING` if its invoice is cancelled) |
| `Invoice` | `DRAFT` → `FINALIZED` → `PARTIALLY_PAID` / `PAID` / `OVERDUE` (or `CANCELLED` / `VOID`) |
| `FinancialAdjustmentNote` | `DRAFT` → `FINALIZED` / `CANCELLED` (notes created via adjustments API are auto-finalized) |
| `Payment` | `INITIATED` → `PENDING` → `SUCCESS` / `FAILED` / `REFUNDED` / `REVERSED` (reconciled via `reconciled_at`) |
| `Payable` | `DRAFT` → `APPROVED` → `SETTLED` (or `CANCELLED`) |
| `FinancialPeriod` | `OPEN` → `CLOSED` |

## Immutability rules

- `DRAFT` and `REQUESTED` bookings remain editable and have no locked rate card.
- Confirmation locks the client, service, rate-deciding booking values, and
  rate-card version used for pricing.
- After confirmation, a pricing-affecting change must use an explicit amendment
  flow. It must not silently replace the locked version.
- A completed trip always uses the version locked at confirmation, not the
  version active on the completion or invoicing date.
- Finalizing an invoice locks all linked client `FinancialSnapshot`s
  (`is_finalized = true`); post-finalization value changes must be issued as
  Credit Notes (`CN-*`) or Debit Notes (`DN-*`), or handled by cancelling the
  invoice to return `BillingRecord`s to `PENDING`.
- Vendor payables can only be settled after approval (`APPROVED`), and
  consolidated settlement statement (`VSS-*`) windows cannot overlap for the
  same vendor or driver.

## Bulk import

Service-provider bulk imports create `DRAFT` bookings. Client bulk imports
create `REQUESTED` bookings. Import validates each row against its client and
service booking template, but does not resolve a rate card. The rate-card
version is resolved separately for each booking only when it is confirmed.
