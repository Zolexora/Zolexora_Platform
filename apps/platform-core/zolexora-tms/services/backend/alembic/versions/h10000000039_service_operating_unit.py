"""Link organisation_services to operating_units.

Revision ID: h10000000039
Revises: h10000000038
Create Date: 2026-12-02
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "h10000000039"
down_revision = "h10000000038"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "organisation_services",
        sa.Column("operating_unit_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_foreign_key(
        "fk_organisation_services_ou_org",
        "organisation_services",
        "operating_units",
        ["operating_unit_id", "organisation_id"],
        ["id", "organisation_id"],
        ondelete="RESTRICT",
    )
    op.create_index(
        "ix_organisation_services_operating_unit_id",
        "organisation_services",
        ["operating_unit_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_organisation_services_operating_unit_id", table_name="organisation_services")
    op.drop_constraint("fk_organisation_services_ou_org", "organisation_services", type_="foreignkey")
    op.drop_column("organisation_services", "operating_unit_id")
