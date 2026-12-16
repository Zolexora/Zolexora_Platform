"""Add per-service required booking export columns.

Revision ID: i10000000052
Revises: i10000000051
Create Date: 2026-12-15
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "i10000000052"
down_revision = "i10000000051"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.add_column(
        "organisation_services",
        sa.Column("export_required_columns", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default="[]"),
        schema="public",
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.drop_column("organisation_services", "export_required_columns", schema="public")
