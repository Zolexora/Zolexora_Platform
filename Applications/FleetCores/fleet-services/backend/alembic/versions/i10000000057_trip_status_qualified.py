"""Qualify the trip completion status.

Revision ID: i10000000057
Revises: i10000000056
Create Date: 2026-12-16
"""
from alembic import op


revision = "i10000000057"
down_revision = "i10000000056"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TYPE public.trip_lifecycle_status RENAME VALUE 'COMPLETED' TO 'TRIP_COMPLETED'")


def downgrade() -> None:
    op.execute("ALTER TYPE public.trip_lifecycle_status RENAME VALUE 'TRIP_COMPLETED' TO 'COMPLETED'")
