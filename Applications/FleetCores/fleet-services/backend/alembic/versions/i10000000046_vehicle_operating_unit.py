"""Add optional operating_unit_id to vehicles for Operating Unit / Sub-Unit scoping.

Revision ID: i10000000046
Revises: i10000000045
Create Date: 2026-12-10
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "i10000000046"
down_revision = "i10000000045"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    op.add_column(
        "vehicles",
        sa.Column("operating_unit_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_index("ix_vehicles_operating_unit_id", "vehicles", ["operating_unit_id"], unique=False)
    op.create_foreign_key(
        "fk_vehicles_operating_unit_id_operating_units",
        "vehicles",
        "operating_units",
        ["operating_unit_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    op.drop_constraint("fk_vehicles_operating_unit_id_operating_units", "vehicles", type_="foreignkey")
    op.drop_index("ix_vehicles_operating_unit_id", table_name="vehicles")
    op.drop_column("vehicles", "operating_unit_id")
