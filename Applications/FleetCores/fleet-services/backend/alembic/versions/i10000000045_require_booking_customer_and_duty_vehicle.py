"""Require booking customer_id (client) again after reverting clientless duties/bookings.

Revision ID: i10000000045
Revises: i10000000044
Create Date: 2026-12-10
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "i10000000045"
down_revision = "i10000000044"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    # Bypass tenant RLS for this cleanup inside the migration transaction.
    op.execute("SELECT set_config('app.bypass_rls', 'on', true);")
    # Clean up any direct/clientless rows created while client was optional.
    op.execute(
        "DELETE FROM duties WHERE booking_id IN (SELECT id FROM bookings WHERE customer_id IS NULL);"
    )
    op.execute("DELETE FROM bookings WHERE customer_id IS NULL;")
    op.execute("SELECT set_config('app.bypass_rls', 'off', true);")
    op.alter_column(
        "bookings",
        "customer_id",
        existing_type=postgresql.UUID(as_uuid=True),
        nullable=False,
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    op.alter_column(
        "bookings",
        "customer_id",
        existing_type=postgresql.UUID(as_uuid=True),
        nullable=True,
    )
