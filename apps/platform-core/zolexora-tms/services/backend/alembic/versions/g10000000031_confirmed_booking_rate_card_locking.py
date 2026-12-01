"""Lock rate cards when bookings are confirmed, not when they are drafted.

Revision ID: g10000000031
Revises: g10000000030
Create Date: 2026-11-30
"""
from alembic import op
import sqlalchemy as sa


revision = "g10000000031"
down_revision = "g10000000030"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column("bookings", "rate_card_version_id", existing_type=sa.Uuid(), nullable=True)
    op.add_column(
        "organisations",
        sa.Column(
            "auto_confirm_requested_bookings",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )


def downgrade() -> None:
    op.drop_column("organisations", "auto_confirm_requested_bookings")
    op.alter_column("bookings", "rate_card_version_id", existing_type=sa.Uuid(), nullable=False)
