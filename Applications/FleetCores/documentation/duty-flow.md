# FleetCores Duty Acceptance, Dispatch & Completion Flow

## 1. Error Root Cause: `Error accepting duty: Invalid transition from DISPATCHED to ACCEPTED`

### Why It Happened
In the web **Duties** page (`Applications/FleetCores/applications/fleet-webapp/src/features/duties/DutiesPage.tsx`), the row **Accept** action previously checked:

```ts
hidden: clientPortal || duty.status !== 'DISPATCHED'
```

Meanwhile, the backend endpoint `POST /api/v1/duties/{duty_id}/accept` (`driver_accept_duty` in `Applications/FleetCores/fleet-services/backend/app/modules/operations/duties/service.py`) only allows transitioning from:
- `ASSIGNED` → `ACCEPTED`
- `DRIVER_ACCEPTANCE_PENDING` → `ACCEPTED`

Because `DISPATCHED` is **after** `ACCEPTED` in the duty lifecycle, clicking **Accept** on a `DISPATCHED` duty in `fleet-webapp` always returned `409 Conflict`:

```text
Invalid transition from DISPATCHED to ACCEPTED
```

By contrast, the mobile app (`Applications/FleetCores/applications/fleet-corporate/app/duty/[id].tsx`) already checked `DRIVER_ACCEPTANCE_PENDING` and `ASSIGNED`.

### Fix Applied
Updated `DutiesPage.tsx` so **Accept** is shown only when `duty.status` is `ASSIGNED` or `DRIVER_ACCEPTANCE_PENDING`, matching both the backend state machine and the mobile Driver Console.

---

## 2. Complete Duty & Trip State Machine (Accept → Completion)

```text
UNASSIGNED
   │  POST /api/v1/duties/{id}/assign (Ops / Dispatch)
   ▼
ASSIGNED / DRIVER_ACCEPTANCE_PENDING
   ├──► POST /api/v1/duties/{id}/reject   ──► UNASSIGNED (clears driver_id & vehicle_id)
   ├──► POST /api/v1/duties/{id}/accept   ──► ACCEPTED
   │
   ▼  (from ASSIGNED or ACCEPTED)
   │  POST /api/v1/duties/{id}/dispatch  (or POST /api/v1/duties/bulk-dispatch)
   ▼
DISPATCHED
   │  POST /api/v1/duties/{id}/arrived-pickup
   ▼
ARRIVED_PICKUP
   │  POST /api/v1/duties/{id}/in-transit
   ▼
IN_TRANSIT  ──► POST /api/v1/trips/duties/{id}/start (Trip: IN_TRANSIT, start_odometer, share_token)
   │              ├── GPS pings:   POST /api/v1/trips/{trip_id}/events
   │              ├── Stops/PIN:   POST /api/v1/duties/{id}/stops/{seq}/update
   │              └── Safe drop:   POST /api/v1/duties/{id}/safe-drop (if escort_required)
   │
   ├──► Normal path (Trip started):
   │       POST /api/v1/trips/{trip_id}/complete (end_odometer >= start_odometer, POD/expenses)
   │       ──► Marks Trip COMPLETED & syncs Duty to DUTY_COMPLETED + auto-generates DRAFT invoice
   │
   └──► Milestone-only fallback (no Trip created):
           POST /api/v1/duties/{id}/arrived-drop ──► ARRIVED_DROP
           POST /api/v1/duties/{id}/complete     ──► DUTY_COMPLETED + auto-generates DRAFT invoice
```

---

## 3. Step-by-Step Breakdown

1. **Duty Assigned (`ASSIGNED` / `DRIVER_ACCEPTANCE_PENDING`)**
   - Ops allocates driver and vehicle via `POST /api/v1/duties/{duty_id}/assign` (sends `duty.assigned` push notification).
2. **Driver Accepts (`→ ACCEPTED`)**
   - Driver taps **Accept Duty** (`POST /api/v1/duties/{duty_id}/accept`). Status moves to `ACCEPTED` and waits for dispatch release.
   - If the driver taps **Reject** (`POST /api/v1/duties/{duty_id}/reject`), the duty reverts to `UNASSIGNED` and clears `driver_id` and `vehicle_id`.
3. **Operations Dispatches (`ASSIGNED` / `ACCEPTED` → `DISPATCHED`)**
   - Ops dispatches via `POST /api/v1/duties/{duty_id}/dispatch` or `POST /api/v1/duties/bulk-dispatch`.
   - Records `dispatched_at` and `dispatched_by_user_id`, sends `duty.dispatched` push notification, and sends passenger cab/boarding PIN alerts (`notify_passengers_for_duty`).
4. **Driver Arrives at Pickup (`DISPATCHED` → `ARRIVED_PICKUP`)**
   - Mobile prompts automatically within 350m of pickup coordinates (`geofencePrompt`) or via **Arrived at Pickup** (`POST /api/v1/duties/{duty_id}/arrived-pickup`).
   - Broadcasts `duty.arrived_pickup` and notifies passengers.
5. **Driver Starts Transit & Trip (`ARRIVED_PICKUP` → `IN_TRANSIT`)**
   - **Start Transit** (`POST /api/v1/duties/{duty_id}/in-transit`) sets `actual_start_time`.
   - **Start Trip** (`POST /api/v1/trips/duties/{duty_id}/start`) captures `start_odometer`, creates the `Trip` (`TR-YYYY-...`), issues a 72-hour public `/t/:token` live tracking link for `PASSENGER` bookings, and broadcasts `trip.started`.
6. **In-Transit Execution**
   - `useDriverLocation` posts foreground/background GPS pings to `POST /api/v1/trips/{trip_id}/events`.
   - Multi-stop arrivals, passenger boarding (with 4-digit Boarding PIN check), drops, and no-shows are logged via `POST /api/v1/duties/{duty_id}/stops/{seq}/update`.
   - Night-shift escorted trips confirm safe drop via `POST /api/v1/duties/{duty_id}/safe-drop`.
   - Delays/breakdowns/SOS trigger `POST /api/v1/trips/{trip_id}/events`.
7. **Completion (`→ DUTY_COMPLETED`)**
   - **Standard Trip Completion:** `POST /api/v1/trips/{trip_id}/complete` validates `end_odometer >= start_odometer`, computes `total_distance_km`, marks `Trip.status = COMPLETED`, syncs `Duty.status = DUTY_COMPLETED`, saves odometer readings into `booking.route_info`, and runs `auto_generate_trip_invoice` to create the `BillingRecord` and `DRAFT` invoice.
   - **Milestone-Only Fallback (no Trip):** `arrived-drop` (`ARRIVED_DROP`) followed by `complete` (`DUTY_COMPLETED`, requiring `safe_drop_confirmed_at` if `escort_required` and running `auto_generate_trip_invoice`).
