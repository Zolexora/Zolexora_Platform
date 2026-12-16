"""Separate MIS and edit booking export templates.

Revision ID: i10000000055
Revises: i10000000054
Create Date: 2026-12-16
"""
from alembic import op
import sqlalchemy as sa


revision = "i10000000055"
down_revision = "i10000000054"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.drop_constraint(
        "uq_booking_export_template_org_service_name",
        "booking_export_templates",
        schema="public",
        type_="unique",
    )
    op.add_column(
        "booking_export_templates",
        sa.Column("template_type", sa.String(length=16), server_default="MIS", nullable=False),
        schema="public",
    )
    op.create_check_constraint(
        "ck_booking_export_templates_type",
        "booking_export_templates",
        "template_type IN ('MIS', 'EDIT')",
        schema="public",
    )
    op.create_unique_constraint(
        "uq_booking_export_template_org_service_type_name",
        "booking_export_templates",
        ["organisation_id", "service_id", "template_type", "name"],
        schema="public",
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.drop_constraint("uq_booking_export_template_org_service_type_name", "booking_export_templates", schema="public", type_="unique")
    op.drop_constraint("ck_booking_export_templates_type", "booking_export_templates", schema="public", type_="check")
    op.drop_column("booking_export_templates", "template_type", schema="public")
    op.create_unique_constraint(
        "uq_booking_export_template_org_service_name",
        "booking_export_templates",
        ["organisation_id", "service_id", "name"],
        schema="public",
    )
