# FleetCores Duty & Vehicle–Driver Pairing Backlog

> **Status:** Implemented (2026-12-23). Fixes 1–5 shipped in commit `3fccd3f2`; `DRIVER_ACCEPTANCE_PENDING` was retired from active backend, web, mobile, and docs on 2026-12-23 (enum value retained solely for PostgreSQL compatibility).

## Approved Decisions

1. **Duty acceptance lifecycle (Option A — keep `ASSIGNED` simple):**
   - Canonical flow: `UNASSIGNED` → `ASSIGNED` → (`ACCEPTED` optional) → `DISPATCHED` → `STARTED` → `ARRIVED_PICKUP` → `IN_TRANSIT` → `ARRIVED_DROP` → `DUTY_COMPLETED`.
   - Dispatchers may always dispatch directly from `ASSIGNED` or `ACCEPTED` (no mandatory driver-acceptance gate).
   - Retire/deprecate `DRIVER_ACCEPTANCE_PENDING` from active workflow logic, dashboards, and docs (keep the enum value in the PostgreSQL enum for DB compatibility unless a migration is later planned).
   - Relevant locations:
     - `Applications/FleetCores/fleet-services/backend/app/modules/operations/duties/schemas.py` (`DutyStatus.DRIVER_ACCEPTANCE_PENDING`)
     - `Applications/FleetCores/fleet-services/backend/app/modules/operations/duties/service.py`
     - `Applications/FleetCores/fleet-services/backend/app/modules/operations/dispatch/routes.py`
     - `Applications/FleetCores/fleet-services/backend/app/modules/identity/users/routes.py`
     - `Applications/FleetCores/applications/fleet-webapp/src/features/duties/DutiesPage.tsx`
     - `Applications/FleetCores/applications/fleet-webapp/src/features/dispatch/DispatchPage.tsx`
     - `Applications/FleetCores/applications/fleet-webapp/src/features/dashboard/DashboardPage.tsx`
     - `Applications/FleetCores/applications/fleet-corporate/app/` & `Applications/FleetCores/applications/yatraago-capt/app/`
     - `Applications/FleetCores/documentation/duty-flow.md`

---

## Queued Fixes (1–5)

### 1. Block `driver_reject_duty` after `DISPATCHED`
- **Problem:** `driver_reject_duty` (`Applications/FleetCores/fleet-services/backend/app/modules/operations/duties/service.py:1338-1350`) allows rejection from `ASSIGNED`, `DRIVER_ACCEPTANCE_PENDING`, and `DISPATCHED`, and clears both `driver_id` and `vehicle_id`.
- **Change:** Restrict driver rejection to `ASSIGNED` (and `DRIVER_ACCEPTANCE_PENDING` only while still kept for legacy compatibility). Return `409 Conflict` when `status == DISPATCHED` or later. Once dispatched, only dispatch staff can reassign/unassign.

### 2. Strict `at_time` lookup in `resolve_driver_for_vehicle` (Bug A)
- **Problem:** `resolve_driver_for_vehicle` (`Applications/FleetCores/fleet-services/backend/app/modules/operations/vehicle_driver_assignments/service.py:409-452`) falls back to the currently active pairing (`unassigned_at IS NULL`) when no pairing covers `at_time`. A duty scheduled at `T1 < T2` incorrectly receives a driver paired starting at `T2`.
- **Change:** When `at_time` is provided, return **only** a pairing where `assigned_at <= at_time` and (`unassigned_at IS NULL` or `unassigned_at >= at_time`). If none matches, return `None` so the duty stays `UNASSIGNED`.

### 3. Time-window check in `_sync_unassigned_duties_for_pairings` (Bug B)
- **Problem:** `_sync_unassigned_duties_for_pairings` (`Applications/FleetCores/fleet-services/backend/app/modules/operations/vehicle_driver_assignments/service.py:455-512`) fills every `UNASSIGNED` duty on a vehicle without checking whether `duty.scheduled_start_time` falls within the pairing's `[assigned_at, unassigned_at]` window.
- **Change:** Pass pairing window bounds into `_sync_unassigned_duties_for_pairings` and only auto-assign duties whose `scheduled_start_time` falls inside `[assigned_at, unassigned_at]` (and still pass `assert_no_duty_conflicts`).

### 4. Enforce pairing-only driver assignment on duties (Gap C)
- **Problem:** `create_duty` (`duties/service.py:237-255`) and `assign_duty` (`duties/service.py:772-804`) still allow manual `driver_id` / `driver_zolexora_id`, bypassing Vehicle–Driver Pairing.
- **Change:**
  - Reject direct manual `driver_id` / `driver_zolexora_id` on duty create/assign with `422 Unprocessable Content`, directing users to configure **Vehicle–Driver Pairing** for the required timestamp window.
  - Always derive `driver_id` from `resolve_driver_for_vehicle(..., at_time=duty.scheduled_start_time)`.
  - If no driver is paired to the vehicle at that timestamp, the duty remains `UNASSIGNED` until a valid user adds/updates the pairing (which triggers time-windowed auto-sync).
  - For temporary/relief driver coverage, use a short `[assigned_at, unassigned_at]` handover window in Vehicle–Driver Pairing so vehicle–driver history stays auditable.

### 5. Update tests & UI
- **Backend tests:** Add/update tests covering:
  - Driver reject returns `409` on `DISPATCHED` duties.
  - `resolve_driver_for_vehicle` returns `None` when `at_time` is before the pairing's `assigned_at` or after `unassigned_at`.
  - `_sync_unassigned_duties_for_pairings` skips `UNASSIGNED` duties outside the pairing window and assigns duties inside it.
  - `create_duty` / `assign_duty` reject manual `driver_id` / `driver_zolexora_id` with `422` and derive driver strictly from pairing.
- **Frontend UI (`fleet-webapp` & mobile apps):**
  - Remove manual driver picker inputs from duty create/assign modals/forms (keep vehicle selection + clear link/hint to **Vehicle–Driver Pairing** when a vehicle has no paired driver for that timestamp).
  - Remove/hide dead `DRIVER_ACCEPTANCE_PENDING` UI branches and update dashboard wording if needed.

---

## Reminder Checklist (Before Implementing Later)
- Check `git grep -n "driver_id\|driver_zolexora_id" Applications/FleetCores/applications/fleet-webapp/src/features/duties/` and `dispatch/` for all manual driver selectors.
- Check existing backend tests that pass `driver_id` directly to `create_duty` / `assign_duty` and update them to seed a `VehicleDriverAssignment` pairing covering the duty's `scheduled_start_time`.
- Follow `.agents/rules/bulk-actions.md`: no shared fallback vehicle/driver selectors on bulk action bars.
