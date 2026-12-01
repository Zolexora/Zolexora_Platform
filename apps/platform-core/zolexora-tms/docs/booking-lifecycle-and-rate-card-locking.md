# Booking Lifecycle and Rate-Card Locking

## Lifecycle summary

```text
DRAFT or REQUESTED → CONFIRMED → Duty → Assignment → Dispatch → Trip → Completion → Finance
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

## Immutability rules

- `DRAFT` and `REQUESTED` bookings remain editable and have no locked rate card.
- Confirmation locks the client, service, rate-deciding booking values, and
  rate-card version used for pricing.
- After confirmation, a pricing-affecting change must use an explicit amendment
  flow. It must not silently replace the locked version.
- A completed trip always uses the version locked at confirmation, not the
  version active on the completion or invoicing date.

## Bulk import

Service-provider bulk imports create `DRAFT` bookings. Client bulk imports
create `REQUESTED` bookings. Import validates each row against its client and
service booking template, but does not resolve a rate card. The rate-card
version is resolved separately for each booking only when it is confirmed.
