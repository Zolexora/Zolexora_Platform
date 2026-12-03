# Bookings Table Refactor & Dual-Role Booking Flow Plan

> [!IMPORTANT]
> This plan consolidates all requested schema changes on `bookings` and the two-role (**Service Provider** vs **Client**) booking creation & bulk import workflows. Review the **Open Decisions** at the bottom before clicking **Proceed** / saying **"implement it"**.

---

## 1. Database & Model Changes (`bookings` Table)

**Target files:**
- `Applications/FleetCores/fleet-services/backend/app/modules/operations/bookings/models.py`
- `Applications/FleetCores/fleet-services/backend/app/modules/operations/bookings/enums.py`
- `Applications/FleetCores/fleet-services/backend/app/db/models.py`
- `Applications/FleetCores/fleet-services/backend/alembic/versions/<new_migration>.py`

### 1.1 Merge `booking_requests` into `bookings`
- **Drop** the separate `booking_requests` table, `BookingRequest` SQLAlchemy model, `booking_request_id` column, and `fk_bookings_booking_request_id_booking_requests`.
- **Unify lifecycle statuses** in `BookingStatus` (`booking_operational_status`):
  - `DRAFT` → unsubmitted draft
  - `REQUESTED` → submitted / pending confirmation (replaces `booking_requests`)
  - `CONFIRMED` → confirmed booking ready for dispatch
  - `IN_PROGRESS` → active duty/trip
  - `COMPLETED` → finished
  - `CANCELLED` → cancelled
- **Carry over** `special_instructions` (folded into `operational_instructions`) if needed during migration.
- **Drop `estimated_pricing` (Option B):** Rely solely on `rate_card_version_id` for pricing; remove `estimated_pricing` from `bookings`, `booking_field_schemas`, and `BookingsPage.tsx`.
- **Migration data step:** Copy any existing `booking_requests` rows (not already linked to a `booking`) into `bookings` before dropping `booking_requests`.
- **Cleanup:** Remove `BookingRequest` from `app/db/models.py` and `app/cli/data_reset.py`; replace `routes_request.py` / `service_request.py` with unified `POST /api/v1/bookings/{booking_id}/submit` and `POST /api/v1/bookings/{booking_id}/confirm` endpoints on `bookings/routes.py`.

### 1.2 Identity & Relationship Changes
- **Rename `organisation_id` → `service_provider_id`**:
  - Update FK `fk_bookings_service_provider_id_organisations` → `organisations.id` (`ON DELETE RESTRICT`).
  - Update index `ix_bookings_organisation_id` → `ix_bookings_service_provider_id`.
  - Update all backend queries in `bookings/service.py`, `duties/service.py`, `rosters/routes.py`, `invoices/routes.py`, and Postgres RLS policies (if any reference `bookings.organisation_id`).
- **Delete `vendor_id`**:
  - Drop `vendor_id` column, `fk_bookings_vendor_id_vendors`, `ix_bookings_vendor_id`, `ensure_vendor()`, and `vendor_id` from Pydantic schemas.
- **`rate_card_version_id` → `NOT NULL` (No Fallback)**:
  - Set `rate_card_version_id` to `nullable=False` (`ON DELETE RESTRICT` or `SET NULL` removed).
  - **Backend creation/bulk import:** Resolve the active `RateCardVersion` for `(service_provider_id, customer_id)` (or require `rate_card_version_id` in request) at booking creation time; fail with `400/422` if none exists.
  - **Billing (`finance/invoices/routes.py`):** Remove the fallback query (`if not rate_version: ...`) and always use `booking.rate_card_version_id` directly.
  - **Migration:** No existing bookings in DB, so `SET NOT NULL` can be applied directly after merging/cleaning `booking_requests` (no backfill needed).

### 1.3 `booking_number` Improvements
- **Uniqueness scope:** Change `uq_booking_org_num` to `UniqueConstraint('service_provider_id', 'booking_number', name='uq_booking_sp_num')`.
- **Sequential format:** Replace random hex (`BK-2026-4F8A19C2`) with an atomic per-provider/year sequential number (e.g., `BK-2026-000001`), safe for concurrent requests and 5,000-row bulk CSV imports (using a DB sequence or `booking_sequences` counter table with `INSERT ... ON CONFLICT DO UPDATE RETURNING`).
- **Consistent timezone for year:** Use IST (`datetime.timezone(datetime.timedelta(hours=5, minutes=30))`) or UTC explicitly instead of server local `datetime.now().year`.

### 1.4 Route, Coordinates, Schedule & Details Consolidation
- **Rename `expected_completion_datetime` → `drop_datetime`** (`DateTime(timezone=True)`, nullable).
- **Drop `cargo_info`** and consolidate both `PASSENGER` and `CARGO` details **plus** route/coordinates into one JSONB column (`booking_details` / `passenger_info` — storing passenger or cargo details along with `pickup_address`, `pickup_lat`, `pickup_lng`, `drop_address`, `drop_lat`, `drop_lng`):
  - Drop top-level columns: `pickup_address`, `pickup_lat`, `pickup_lng`, `drop_address`, `drop_lat`, `drop_lng`, `cargo_info`.
  - Store route + party/cargo details inside the single JSONB column:
    ```json
    {
      "pickup_address": "...",
      "pickup_lat": 12.9716,
      "pickup_lng": 77.5946,
      "drop_address": "...",
      "drop_lat": 12.9352,
      "drop_lng": 77.6245
    }
    ```
  - Update geocoding in `bookings/service.py`, `BookingBase` / `BookingUpdate` / `BookingResponse` in `schemas.py`, and duty/dispatch/frontend consumers (`BookingsPage.tsx`, `DutiesPage.tsx`, `types/index.ts`).

### 1.5 Remove `commercial_terms`
- Drop `commercial_terms` (`JSONB`) column from `bookings` and Pydantic schemas.

### 1.6 Merge Audit Timestamps into One Column
- Drop `created_at`, `updated_at`, and `created_by_user_id`.
- Add a single `JSONB` column: **`audit_timestamps`** (default `list`, `NOT NULL`), storing an ordered history of events with timestamp and actor:
  ```json
  [
    { "event": "CREATED", "at": "2026-11-29T11:30:00+00:00", "user_id": "<uuid>" },
    { "event": "UPDATED", "at": "2026-11-29T12:15:00+00:00", "user_id": "<uuid>" },
    { "event": "STATUS_CONFIRMED", "at": "2026-11-29T12:20:00+00:00", "user_id": "<uuid>" }
  ]
  ```
- Add a small helper `append_booking_audit(booking, event, user_id)` called on create, update, submit, confirm, cancel, and e-way bill updates.
- Update frontend/API consumers that read `created_at` / `updated_at` (derive or expose helper/property if needed for sorting/display).

---

## 2. Two-Type Booking & Bulk Import Flow (`fleet-webapp` + Backend)

**Target files:**
- `Applications/FleetCores/applications/fleet-webapp/src/features/bookings/BookingsPage.tsx`
- `Applications/FleetCores/applications/fleet-webapp/src/features/dashboard/DashboardPage.tsx`
- `Applications/FleetCores/applications/fleet-webapp/src/types/index.ts`

### 2.1 Role-Based Entry Logic (Single Booking & Bulk Import)
Read `serviceConfig` (`service_provider` and `client` booleans):
1. **Both `service_provider` & `client` enabled:**
   - Clicking **New Booking** or **Bulk Import** opens a choice menu/modal:
     - **Create as Service Provider**
     - **Create as Client**
2. **Only `service_provider` enabled:**
   - Skip the prompt and open the **Service Provider** flow directly.
3. **Only `client` enabled:**
   - Skip the prompt and open the **Client** flow directly.

### 2.2 Phase A — Service Provider Flow (Implement First)
1. **Step 1 — Client Selection:** Select `customer_id` from the organisation's clients.
2. **Step 2 — Service Selection:** Select the offered service (`booking_type` / `service_type` from `orgServices`).
3. **Step 3 — Dynamic Booking Template:**
   - Once **both** `customer_id` and `booking_type` are selected, fetch/resolve the effective `booking_field_schemas` template for `(service_provider_id, customer_id, booking_type)`.
   - Render the matching booking form fields (route/passenger details, `drop_datetime`, and dynamic `custom_fields`) and submit to `POST /api/v1/bookings`.
4. **Bulk Booking CSV Import (SP Flow):**
   - Select/resolve Client (`client_code` in CSV) + Service (`booking_type`), validate every CSV row against the resolved template + `custom_fields` schema before submitting to `POST /api/v1/bookings/bulk`.

### 2.3 Phase B — Client Flow (Next)
- Client selects a **Service Provider** (`service_provider_id`), selects an offered service from that provider, loads that provider's booking template, and submits a booking with `status = REQUESTED` (for both single and bulk creation).

---

## 3. Execution Order
1. **Backend Migration & Models:** Update `enums.py`, `models.py`, `schemas.py`, `service.py`, `routes.py`, `invoices/routes.py`, `duties/service.py`, `rosters/routes.py`, and generate + review Alembic migration.
2. **Backend Tests:** Run `pytest` on bookings, duties, rosters, and invoices.
3. **Frontend (`fleet-webapp`):** Update `types/index.ts`, `DashboardPage.tsx`, and `BookingsPage.tsx` (SP single + bulk template flow + dual-role prompt), then verify with `tsc --noEmit` and `vite build`.

---

## Confirmed Decisions
- **`estimated_pricing`:** Removed (Option B — rely on `rate_card_version_id`).
- **`CARGO` vs `PASSENGER` details + route:** Consolidated into a single JSONB column (drop separate `cargo_info` column); pickup/drop addresses & coordinates live inside that same JSONB column.
- **Existing DB data:** No existing bookings in DB, so `rate_card_version_id NOT NULL` requires no backfill.
