# Booking Lifecycle and Rate-Card Locking

## Purpose

This is the intended lifecycle for bookings created by a service provider and
booking requests sent by a client. A rate card is **not** selected while a
booking is still being prepared or reviewed. It is selected and permanently
locked when the booking is confirmed.

```text
Service provider creates a draft ─┐
                                  ├─> CONFIRMED ─> Duty ─> Dispatch ─> Trip ─> Finance
Client sends a request ───────────┘
```

## Booking statuses

| Status | Created by | Meaning | Rate-card state |
|---|---|---|---|
| `DRAFT` | Service provider | Internal work in progress. The provider is creating a booking directly and may change its client, service, route, date, stops, or custom values. | No rate-card version is locked. |
| `REQUESTED` | Client | The client has submitted a request for service-provider review. The provider may accept, amend, or reject it. | No rate-card version is locked. |
| `CONFIRMED` | Service provider | The booking is accepted as an operational commitment and is ready for duty creation. | Resolve and lock one valid rate-card version. |
| `IN_PROGRESS` | System / operations | A duty or trip for the confirmed booking is being executed. | The locked version cannot change. |
| `COMPLETED` | System / operations | All operational work is complete. | The locked version is used for final financial snapshots. |
| `CANCELLED` | Client or service provider | The booking will not be operated. | No finance is generated. |

## Flow A: service provider creates the booking

1. The service provider creates a booking in `DRAFT`.
2. The provider selects the client and service, enters route, schedule, stops,
   passenger/cargo details, and booking custom fields.
3. The provider can edit or cancel the draft. Changing the client, service, or
   booking values does not create a financial commitment.
4. The provider confirms the booking.
5. Confirmation resolves and locks the rate-card version, then changes the
   status to `CONFIRMED`.
6. Operations creates a duty and assigns the driver and vehicle.

## Flow B: client sends a booking request

1. The client submits a booking as `REQUESTED`.
2. The service provider reviews the requested client, service, route, schedule,
   stops, and custom booking values.
3. The service provider may amend the request before accepting it, or cancel it.
4. The service provider confirms the booking.
5. Confirmation resolves and locks the rate-card version, then changes the
   status to `CONFIRMED`.
6. Operations creates a duty and assigns the driver and vehicle.

## Confirmation: the financial commitment point

When the service provider confirms a booking, the system must resolve exactly
one rate-card version using:

- the service-provider organisation;
- the booking client;
- the booking service / booking type;
- the confirmation timestamp; and
- an active paired rate card whose version is effective at that timestamp.

The selected version ID is stored on the confirmed booking and must not change.
It remains the source of truth even if a newer rate card is activated later.

If no valid paired rate-card version exists, confirmation must fail with a clear
message. The booking stays `DRAFT` or `REQUESTED`; the system must never choose
a rate card from another service, another client, or an expired/future version.

## After confirmation

1. **Duty creation:** A duty is created only for a confirmed booking. It uses
   the already locked booking rate-card version.
2. **Assignment:** Operations assigns a vehicle and driver. Their vendor
   relationship determines which vendor cost schedule applies later.
3. **Dispatch and trip:** The duty progresses through operational states such as
   `PLANNED`, `DISPATCHED`, `ARRIVED_PICKUP`, `IN_TRANSIT`, `ARRIVED_DROP`, and
   `COMPLETED`.
4. **Finance at completion:** The pricing engine uses the locked version plus
   actual trip facts and booking rate-deciding values to create:
   - a client sell-rate financial snapshot and draft invoice; and
   - when a vendor is assigned, a vendor-cost snapshot and draft payable.

## Immutability rules

- A `DRAFT` or `REQUESTED` booking may be edited freely.
- Confirming a booking locks its client, service, rate-deciding booking values,
  and rate-card version for pricing purposes.
- Changes that would alter pricing after confirmation require an explicit
  amendment flow: cancel/supersede the booking or create a new confirmed
  booking. They must not silently replace the locked version.
- A completed trip always uses the version locked at confirmation, not the
  version that happens to be active when invoicing runs.

## Bulk import

Bulk import creates `DRAFT` bookings for service-provider uploads and
`REQUESTED` bookings for client uploads. It must not select rate cards during
import. Each row is validated against its client and service template; the
rate-card version is resolved only when that individual booking is confirmed.
