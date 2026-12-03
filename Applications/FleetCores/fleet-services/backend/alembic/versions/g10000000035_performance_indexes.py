"""Add composite indexes on hot operational, fleet, and finance query paths.

Revision ID: g10000000035
Revises: g10000000034
Create Date: 2026-12-01
"""
from alembic import op

revision = "g10000000035"
down_revision = "g10000000034"
branch_labels = None
depends_on = None

_INDEXES = (
    ("ix_bookings_sp_tpl_status_num", "bookings", "service_provider_id, is_template, status, booking_number DESC"),
    ("ix_duties_org_status_start", "duties", "organisation_id, status, scheduled_start_time DESC"),
    ("ix_duties_org_start", "duties", "organisation_id, scheduled_start_time DESC"),
    ("ix_trips_org_status_created", "trips", "organisation_id, status, created_at DESC"),
    ("ix_trip_events_trip_type_ts", "trip_events", "trip_id, event_type, timestamp DESC"),
    ("ix_vehicles_org_status_created", "vehicles", "organisation_id, status, created_at DESC"),
    ("ix_drivers_org_status_created", "drivers", "organisation_id, status, created_at DESC"),
    ("ix_drivers_org_lower_email", "drivers", "organisation_id, lower(email)"),
    ("ix_vendors_org_status_created", "vendors", "organisation_id, status, created_at DESC"),
    ("ix_vendors_org_lower_email", "vendors", "organisation_id, lower(email)"),
    ("ix_invoices_org_status_created", "invoices", "organisation_id, status, created_at DESC"),
    ("ix_payables_org_status_created", "payables", "organisation_id, status, created_at DESC"),
    ("ix_expenses_org_date", "expenses", "organisation_id, expense_date DESC"),
    ("ix_rate_cards_org_cust_type_active", "rate_cards", "organisation_id, customer_id, booking_type, is_active"),
    ("ix_rate_card_versions_card_eff", "rate_card_versions", "rate_card_id, effective_from, effective_to"),
    ("ix_compliance_records_org_entity_status", "compliance_records", "organisation_id, entity_type, status"),
)


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    for name, table, expr in _INDEXES:
        op.execute(f"CREATE INDEX IF NOT EXISTS {name} ON public.{table} ({expr});")


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    for name, _, _ in reversed(_INDEXES):
        op.execute(f"DROP INDEX IF EXISTS public.{name};")
