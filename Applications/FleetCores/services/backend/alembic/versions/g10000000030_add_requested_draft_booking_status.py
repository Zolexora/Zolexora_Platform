"""Add REQUESTED and DRAFT values to booking_operational_status enum.

Revision ID: g10000000030
Revises: g10000000029
Create Date: 2026-11-30
"""
from alembic import op

revision = "g10000000030"
down_revision = "g10000000029"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE booking_operational_status ADD VALUE IF NOT EXISTS 'REQUESTED'")
        op.execute("ALTER TYPE booking_operational_status ADD VALUE IF NOT EXISTS 'DRAFT'")


def downgrade() -> None:
    # Postgres enums do not support removing individual values safely in downgrade.
    pass
