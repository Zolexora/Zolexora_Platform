"""Add parent_operating_unit_id for sub operating units.

Revision ID: i10000000042
Revises: i10000000041
Create Date: 2026-12-10
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "i10000000042"
down_revision = "i10000000041"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.add_column(
        "operating_units",
        sa.Column("parent_operating_unit_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_index(
        "ix_operating_units_parent_operating_unit_id",
        "operating_units",
        ["parent_operating_unit_id"],
    )
    op.create_foreign_key(
        "fk_operating_units_parent_ou_org",
        "operating_units",
        "operating_units",
        ["parent_operating_unit_id", "organisation_id"],
        ["id", "organisation_id"],
        ondelete="RESTRICT",
    )
    op.create_check_constraint(
        "ck_operating_units_no_self_parent",
        "operating_units",
        "parent_operating_unit_id IS NULL OR parent_operating_unit_id <> id",
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.drop_constraint("ck_operating_units_no_self_parent", "operating_units", type_="check")
    op.drop_constraint("fk_operating_units_parent_ou_org", "operating_units", type_="foreignkey")
    op.drop_index("ix_operating_units_parent_operating_unit_id", table_name="operating_units")
    op.drop_column("operating_units", "parent_operating_unit_id")
