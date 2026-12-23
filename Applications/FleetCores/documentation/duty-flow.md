# FleetCores Duty Acceptance, Dispatch & Completion Flow

## 1. Aligned Post-Dispatch Lifecycle (Web, Mobile & Backend)

All web (`fleet-webapp`) and mobile (`fleet-corporate`, `yatraago-capt`, `yatraago-user`) surfaces follow the garage-to-drop execution lifecycle:

1. **Start Duty** (`DISPATCHED` → `STARTED`): captures starting odometer + DVIR, creates the `Trip` row, starts live GPS tracking & 72h passenger share link, and marks the parent `Booking` `IN_PROGRESS`.
2. **Arrived at Pickup** (`STARTED` → `ARRIVED_PICKUP`): marks arrival at the pickup point (with 350m geofence prompt on mobile) and alerts passengers.
3. **Start Transit** (`ARRIVED_PICKUP` → `IN_TRANSIT`): passenger boarded / cargo loaded; cab departs pickup for drop.
4. **Arrived at Drop** (`IN_TRANSIT` → `ARRIVED_DROP`): stops live GPS background tracking and marks drop arrival.
5. **Trip closeout** (`ARRIVED_DROP` → Trip `TRIP_COMPLETED`): records the ending odometer, end location, POD, and expenses. It does not complete the Duty or Booking.
6. **Member duty completion** (Trip `TRIP_COMPLETED` → Duty `DUTY_COMPLETED`): requires `operations.duties.complete`, escort guard check-in and safe-drop confirmation when `escort_required`, and all booking fields configured as required for that service. This marks the booking `COMPLETED` after all active duties finish and triggers finance draft generation.

### Dispatch force-completion

- Members with `operations.duties.complete` can finalize duties individually or in bulk after required service fields are present. When a Trip exists, it must first be `TRIP_COMPLETED`; trip closeout itself does not mark the Duty complete.

Toll statements are managed separately in the Finance **Toll Statements** board. Per-trip named tolls (`booking_trips.tolls`) are summed server-side into `toll_amount`, included in billing snapshot facts/descriptions, and compared per plaza in `GET /api/v1/integrations/fastag/trips/{trip_id}/reconciliation`.

---

## 2. Complete Duty, Trip & Booking State Machine

```text
UNASSIGNED
   │  POST /api/v1/duties/{id}/assign (Ops / Dispatch)
   ▼
ASSIGNED
   ├──► POST /api/v1/duties/{id}/reject   ──► UNASSIGNED (clears driver_id & vehicle_id; 409 after DISPATCHED)
   ├──► POST /api/v1/duties/{id}/accept   ──► ACCEPTED
   │
   ▼  (from ASSIGNED or ACCEPTED)
   │  POST /api/v1/duties/{id}/dispatch  (or POST /api/v1/duties/bulk-dispatch)
   ▼
DISPATCHED
   ├──► Primary:  POST /api/v1/trips/duties/{id}/start  (creates Trip IN_TRANSIT + start_odometer)
   └──► Fallback: POST /api/v1/duties/{id}/start        (milestone-only, no Trip row)
   ▼
STARTED  ──► Syncs parent Booking: CONFIRMED / REQUESTED ─► IN_PROGRESS
   │         Live GPS tracking & public /t/:token share link active from garage
   │  POST /api/v1/duties/{id}/arrived-pickup
   ▼
ARRIVED_PICKUP
   │  POST /api/v1/duties/{id}/in-transit
   ▼
IN_TRANSIT
   │  ├── GPS pings:   POST /api/v1/trips/{trip_id}/events
   │  ├── Stops/PIN:   POST /api/v1/duties/{id}/stops/{seq}/update
   │  ├── Safe drop:   POST /api/v1/duties/{id}/safe-drop (required if escort_required)
   │  └── Delay/SOS:   POST /api/v1/trips/{trip_id}/events
   │
   ▼  POST /api/v1/duties/{id}/arrived-drop
ARRIVED_DROP
   ├──► Standard path (Trip exists):
   │       POST /api/v1/trips/{trip_id}/complete (end_odometer >= start_odometer, POD/expenses)
   │       ──► Enforces escort check-in (`400 NIGHT_SHIFT_ESCORT_REQUIRED`) & safe-drop (`400 NIGHT_SHIFT_SAFE_DROP_REQUIRED`) if `escort_required`
   │       ──► Marks Trip TRIP_COMPLETED and records closeout data
   │       ──► Authorized member completes Duty: POST /api/v1/duties/{id}/complete
   │       ──► Revalidates service-required booking fields and safe-drop
   │       ──► Marks Duty DUTY_COMPLETED
   │       ──► Transitions Booking -> COMPLETED if all non-cancelled duties are DUTY_COMPLETED
   │       ──► Generates finance drafts
   │
   └──► Fallback path (no Trip record created):
           POST /api/v1/duties/{id}/complete (member with operations.duties.complete)
           ──► Enforces escort check-in (`400 NIGHT_SHIFT_ESCORT_REQUIRED`) & safe-drop (`400 NIGHT_SHIFT_SAFE_DROP_REQUIRED`) if `escort_required`
           ──► Revalidates service-required booking fields
           ──► Marks Duty DUTY_COMPLETED, syncs Booking -> COMPLETED, generates finance drafts
```

---

## 3. Web & Mobile Execution Notes

- **Web Drivers (`fleet-webapp`)**:
  - Drivers without `operations.dispatch.*` or `operations.duties.edit` access `/duties` cleanly without row settings gear clutter (`RowActionsMenu` is shown only for dispatch/edit staff).
  - Clicking any duty row in `/duties` or in Dashboard's **Live Duties & Dispatch Queue** opens a mobile-style **Duty Detail** console (`/duties?dutyId=<id>`) containing the 6-step milestone tracker, route & Navigate/Call quick actions, escort/safe-drop controls, multi-stop manifest actions, `TripLiveMapCard`, and footer execution buttons.
  - Shared execution hooks and `StartTripModal` / `CompleteTripModal` live in `Applications/FleetCores/applications/fleet-webapp/src/features/duties/TripExecutionModals.tsx` and power both `DutiesPage.tsx` and `DispatchPage.tsx`.
- **Dashboard (`DashboardPage.tsx`)**:
  - Displays 4 duty KPI cards (**Active Duties**, **On Road Now**, **Completed Duties**, **Rejected Duties**) sourced from `/api/v1/auth/dashboard-summary` (including scoped `DUTY_REJECTED` audit counts) and provides a full-width, expandable **Full Screen** **Live Duties & Dispatch Queue**.
- **Mobile (`fleet-corporate` & `yatraago-capt`)**:
  - Background GPS tracking (`useDriverLocation`) runs whenever `Trip.status === 'IN_TRANSIT'` across `STARTED`, `ARRIVED_PICKUP`, and `IN_TRANSIT`, and stops on `ARRIVED_DROP` / `DUTY_COMPLETED`.
  - Operations supervisors and dispatchers (`canDispatch`) can operate post-dispatch milestones, stop actions, and safe-drop directly on mobile (`canOperateDuty = canExecuteDriverActions || canDispatch`), while GPS telemetry remains driver-only.
  - Standalone mobile `Log Expense` (`/expense/log`) was removed; trip-linked toll/fuel/parking/waiting receipts are captured in `complete-trip`.
