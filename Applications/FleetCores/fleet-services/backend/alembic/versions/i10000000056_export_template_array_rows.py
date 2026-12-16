"""Configure row layout for repeated JSON fields per export template.

Revision ID: i10000000056
Revises: i10000000055
Create Date: 2026-12-16
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "i10000000056"
down_revision = "i10000000055"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.add_column(
        "booking_export_templates",
        sa.Column("array_row_modes", postgresql.JSONB(astext_type=sa.Text()), server_default="{}", nullable=False),
        schema="public",
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.drop_column("booking_export_templates", "array_row_modes", schema="public")
