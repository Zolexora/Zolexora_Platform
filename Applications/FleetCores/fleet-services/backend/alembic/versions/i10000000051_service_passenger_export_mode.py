"""Add per-service passenger CSV row layout.

Revision ID: i10000000051
Revises: i10000000050
Create Date: 2026-12-15
"""
from alembic import op
import sqlalchemy as sa


revision = "i10000000051"
down_revision = "i10000000050"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.add_column(
        "organisation_services",
        sa.Column("passenger_export_mode", sa.String(length=16), nullable=False, server_default="MERGED"),
        schema="public",
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.drop_column("organisation_services", "passenger_export_mode", schema="public")
