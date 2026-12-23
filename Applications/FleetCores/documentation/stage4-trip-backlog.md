# FleetCores Stage 4 — Duty Milestones & Trip Closeout Backlog

> **Status:** Implemented (2026-12-23). Items 1–5, 7–12 shipped in commits `3fccd3f2` and `44c00434`; escort check-in enforcement (#6) and downstream per-plaza toll usage in billing/FASTag reconciliation shipped on 2026-12-23. Remaining note: `confirm_safe_drop` still reuses `booking.boarding_pin` (separate safe-drop PIN can be evaluated later if needed).

## Queued Fixes

### High Severity

1. **Block `complete_trip` when `trip.status == TripStatus.CANCELLED`**
   - **Location:** `Applications/FleetCores/fleet-services/backend/app/modules/operations/trips/service.py:386-387`
   - **Problem:** Only checks `if trip.status == TripStatus.TRIP_COMPLETED:`, allowing a `CANCELLED` trip to be completed.
   - **Fix:** Reject both `TripStatus.TRIP_COMPLETED` and `TripStatus.CANCELLED` with `409 Conflict`.

2. **Keep `Duty` and `Trip` statuses synchronized**
   - **Location:** `trips/service.py:375-499`, `duties/service.py:1175-1185`
   - **Problem:**
     - `complete_trip` allows closing a trip while `Duty` is still in `STARTED`, `ARRIVED_PICKUP`, or `IN_TRANSIT`.
     - `complete_duty` only permits `ARRIVED_DROP` or `DISPATCHED`, forcing staff to click through intermediate milestones to close a finished trip.
     - `update_duty_milestone` never checks whether a `Trip` exists or matches the target milestone.
   - **Fix:**
     - Decide and enforce one rule: either advance `duty.status` to `ARRIVED_DROP` on `complete_trip` (or allow `complete_duty` from `STARTED` / `ARRIVED_PICKUP` / `IN_TRANSIT` when `trip.status == TRIP_COMPLETED`), and add regression tests for both paths.

3. **Remove unverified client-claimed `delivery_otp_verified` flag**
   - **Location:** `WorkSpace/fleet-mobile/src/screens/complete-trip.tsx`
   - **Problem:** Mobile computes `delivery_otp_verified: deliveryOtp.length >= 4` locally and stores it inside `trip.pod_notes` JSON with no server verification.
   - **Fix:** Either verify the OTP server-side (using rate-limited PIN validation like boarding PIN) or store only neutral closure metadata/remarks without a fake `verified` boolean.

4. **Validate URLs on `pod_attachment_url` and `receipt_url`**
   - **Location:** `trips/schemas.py:21,45`, `trips/service.py:428-429,525`
   - **Problem:** Accepts arbitrary strings (including `javascript:` or untrusted external links).
   - **Fix:** Require `https://` (or configured R2 bucket/public origin; `http://` localhost only in `dev`) and enforce max length matching the DB column (`512` chars for `pod_attachment_url`).

---

### Medium Severity

5. **Reject Stage 4 updates when parent `Booking.status == CANCELLED`**
   - **Locations:**
     - `trips/service.py`: `add_trip_receipt` (`:515`), `upload_pod` (`:553`)
     - `duties/service.py`: `update_duty_stop` (`:1353`), `verify_escort` (`:1439`), `confirm_safe_drop` (`:1478`)
   - **Fix:** Load the linked booking status and raise `409 Conflict` if `booking.status == BookingStatus.CANCELLED`.

6. **Enforce escort check-in and harden safe-drop PIN**
   - **Locations:** `duties/service.py:836-856` (`ensure_safe_drop_satisfied`), `duties/service.py:1478-1510` (`confirm_safe_drop`)
   - **Problem:**
     - `ensure_safe_drop_satisfied` checks `safe_drop_confirmed_at` for `escort_required` bookings, but does **not** require `escort_guard_name` (`verify_escort`).
     - `confirm_safe_drop` reuses `booking.boarding_pin` and allows non-driver staff to omit `req.pin`.
   - **Fix:** Confirm product requirement for escort check-in before completion, separate safe-drop PIN if needed, and document/audit staff overrides.

7. **Require `Booking.status == CONFIRMED` (or `IN_PROGRESS`) in `start_trip`**
   - **Location:** `trips/service.py:266-271`
   - **Problem:** Only rejects `CANCELLED` bookings, not `DRAFT` / `REQUESTED`.
   - **Fix:** Reject `DRAFT` / `REQUESTED` / `CANCELLED` / `COMPLETED` bookings with `409 Conflict` (keeping `CONFIRMED` / `IN_PROGRESS` allowed).

8. **Add row locks (`with_for_update()`) to concurrent Stage 4 writes**
   - **Locations:** `trips/service.py`: `upload_pod` (`:553`), `duty` lookup inside `complete_trip` (`:398`)
   - **Fix:** Lock the target row (`with_for_update()`) to prevent races between POD upload, duty cancellation, and trip completion.

---

### Low Severity / Polish

9. **Sync `vehicle.odometer_km` from completed trips**
   - **Location:** `trips/service.py` (`start_trip`, `complete_trip`)
   - **Fix:** Optionally warn/validate if `start_odometer < vehicle.odometer_km`, and update `vehicle.odometer_km = max(vehicle.odometer_km, end_odometer)` on trip completion.

10. **Constrain `TripReceiptAddRequest.receipt_type` & avoid overwriting `pod_notes`**
    - **Locations:** `trips/schemas.py:42-46`, `trips/service.py:553-568`
    - **Fix:** Restrict `receipt_type` to a typed enum/literal (`fuel`, `toll`, `parking`, `maintenance`, `other`) and avoid clobbering existing `pod_notes` when `upload_pod` runs without new notes (note: it already skips when `notes` is falsy, just document/enforce append vs replace).

---

### Planned Features & Schema Refactors

11. **Support multiple named tolls per trip (`toll_name` + multi-toll list)**
    - **Goal:** Allow drivers/staff to record **multiple tolls** on a single trip, each with a **toll name** (plaza name) and amount, instead of only one flat `toll_amount`.
    - **Recommended schema (ponytail minimal — keeps billing & FASTag intact):**
      - Add `tolls` (`JSONB`, default `[]`, `server_default="[]"`) on `booking_trips` (currently `trips`).
      - Entry shape: `{"toll_name": str, "amount": Decimal (>= 0), "crossed_at"?: str, "receipt_url"?: str, "notes"?: str}`.
      - *(Keep `toll_amount` `NUMERIC(10,2)` as the authoritative total: whenever `tolls` is supplied and non-empty, compute `toll_amount = sum(item.amount)` server-side so `finance/billing/engine.py:130` and `integrations/fastag/routes.py` reconciliation keep working without breaking callers.)*
      - Validate `toll_name` (non-empty trimmed, max 120 chars), `amount >= 0`, and `receipt_url` (https allowlist per item #4).
    - **UI / Mobile changes:**
      - Replace the single Toll input on `WorkSpace/fleet-mobile/src/screens/complete-trip.tsx` and web trip-closeout modals with an **Add Toll** repeatable row (`Toll Name` + `Amount (₹)` + remove button) showing the live sum.
      - Include toll breakdown in trip detail view, invoice review, and FASTag reconciliation comparison.

12. **Add `booking_` prefix to the 3 trip tables**
    - **Target renames (PostgreSQL + SQLAlchemy):**
      - `trips` → `booking_trips`
      - `trip_events` → `booking_trip_events`
      - `trip_sequences` → `booking_trip_sequences`
    - **Alembic migration checklist:**
      - Use `op.rename_table(...)` in a single atomic migration (preserves all rows, IDs, FKs, and indexes automatically in PostgreSQL; explicitly verify RLS policies, `GRANT`s, sequences/constraints, and FK constraint names after rename).
      - Keep `downgrade()` mirroring the reverse renames cleanly.
      - Coordinate API + migration rollout together so no running container queries the old table names.
    - **Exact backend references to update (`app/`):**
      - `Applications/FleetCores/fleet-services/backend/app/modules/operations/trips/models.py` (`__tablename__` for all 3 models + `fk_trip_events_trip_id_trips`)
      - `Applications/FleetCores/fleet-services/backend/app/modules/finance/billing/models.py:55` (`ForeignKeyConstraint(['trip_id'], ['trips.id'], ...)`)
      - `Applications/FleetCores/fleet-services/backend/app/modules/finance/expenses/models.py:25` (`ForeignKeyConstraint(['trip_id'], ['trips.id'], ...)`)
      - `Applications/FleetCores/fleet-services/backend/app/modules/integrations/fastag/models.py:25` (`ForeignKeyConstraint(["trip_id"], ["trips.id"], ...)`)
      - `Applications/FleetCores/fleet-services/backend/app/cli/data_reset.py:38-40` (`trip_events`, `trips`, `trip_sequences`)
      - `Applications/FleetCores/fleet-services/backend/app/services/tenant_migration/exporter.py:43-46` (`trip_sequences`, `trips`, `trip_events`)
      - `Applications/FleetCores/fleet-services/backend/app/modules/operations/trips/share_routes.py:149` (comment)
    - **Post-rename verification:**
      - Audit `tests/` and `alembic/` RLS helper tests for any raw SQL referencing `trips`, `trip_events`, or `trip_sequences`.
      - Run `test_postgres_rls.py`, `test_tenant_migration.py`, `test_trip_api.py`, `test_trip_completion_requirements.py`, and `test_trip_invoice_and_push.py` against `test` DB before merging.
      - *(Note: `capabilities.py:84` `code="trips"` is a permission/capability code, NOT a table name — leave it unchanged.)*

---

## Reminder (Already Correct — Do Not Break)
- `trips.completion_fields` (future `booking_trips.completion_fields`) is snapshotted at `start_trip` so mid-trip admin schema changes do not block drivers already on the road.
- DB check constraint `ck_trips_ck_trip_odometer_valid` enforces `end_odometer IS NULL OR end_odometer >= start_odometer`.
- `ix_trips_duty_id` is unique (strictly 1 `Trip` per `Duty`).
