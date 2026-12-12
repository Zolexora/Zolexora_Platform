"""Add STARTED value to duty_lifecycle_status enum so duties can start before pickup arrival.

Revision ID: i10000000048
Revises: i10000000047
Create Date: 2026-12-12
"""
from alembic import op


revision = "i10000000048"
down_revision = "i10000000047"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE public.duty_lifecycle_status ADD VALUE IF NOT EXISTS 'STARTED'")


def downgrade() -> None:
    # PostgreSQL does not support removing individual enum values cleanly without recreating the type.
    pass
