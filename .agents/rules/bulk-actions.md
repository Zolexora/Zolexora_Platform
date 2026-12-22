# Bulk Table Actions vs. Bulk Edit CSV

When designing or modifying bulk workflows in Zolexora apps (especially FleetCores bookings, duties, and fleet tables):

1. **Table bulk selection = uniform status/lifecycle actions only**
   - Multi-row checkboxes on tables may only trigger a **single uniform action or status transition** across the selected rows (e.g., confirm selected `DRAFT`/`REQUESTED` bookings, create duties using each booking's own stored vehicle, dispatch selected `ASSIGNED`/`ACCEPTED` duties, complete selected duties).
   - Never add a single dropdown/input (such as one vehicle, driver, route, or timestamp) on a bulk action bar that applies one shared entity/value to multiple unrelated rows.
2. **Per-row field changes = Bulk Edit CSV**
   - Assigning or editing per-row values (different vehicles, drivers, vendors, times, routes, or custom fields across multiple records) must go through **Bulk Edit CSV** (download selected/filtered rows → edit per row → upload & validate).
3. **Skip ineligible rows cleanly**
   - Bulk status/creation actions should use each record's own stored data (e.g., each booking's own vehicle when creating duties) and skip rows missing prerequisites with explicit `skipped_reasons` instead of inventing a fallback value.
