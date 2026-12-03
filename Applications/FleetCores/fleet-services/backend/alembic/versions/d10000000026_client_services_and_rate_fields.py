"""Scope services to clients and add service pricing fields.

Revision ID: d10000000026
Revises: c10000000025
Create Date: 2026-11-30
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "d10000000026"
down_revision = "c10000000025"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("organisation_services", sa.Column("client_id", postgresql.UUID(as_uuid=True), nullable=True))
    op.create_foreign_key(
        "fk_organisation_services_client_id_clients",
        "organisation_services",
        "clients",
        ["client_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index("ix_organisation_services_client_id", "organisation_services", ["client_id"])
    op.add_column(
        "organisation_services",
        sa.Column(
            "custom_fields",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
    )


def downgrade() -> None:
    op.drop_column("organisation_services", "custom_fields")
    op.drop_index("ix_organisation_services_client_id", table_name="organisation_services")
    op.drop_constraint("fk_organisation_services_client_id_clients", "organisation_services", type_="foreignkey")
    op.drop_column("organisation_services", "client_id")
