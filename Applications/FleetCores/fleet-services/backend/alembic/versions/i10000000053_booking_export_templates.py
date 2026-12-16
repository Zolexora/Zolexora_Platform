"""Create service-specific booking export templates.

Revision ID: i10000000053
Revises: i10000000052
Create Date: 2026-12-15
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "i10000000053"
down_revision = "i10000000052"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.create_table(
        "booking_export_templates",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("organisation_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("service_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("included_columns", postgresql.JSONB(astext_type=sa.Text()), server_default="[]", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["organisation_id"], ["public.organisations.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["service_id"], ["public.organisation_services.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name="pk_booking_export_templates"),
        sa.UniqueConstraint("organisation_id", "service_id", "name", name="uq_booking_export_template_org_service_name"),
        schema="public",
    )
    op.create_index("ix_booking_export_templates_organisation_id", "booking_export_templates", ["organisation_id"], schema="public")
    op.create_index("ix_booking_export_templates_service_id", "booking_export_templates", ["service_id"], schema="public")
    op.execute("ALTER TABLE public.booking_export_templates ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE public.booking_export_templates FORCE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY tenant_isolation_booking_export_templates ON public.booking_export_templates "
        "FOR ALL USING ((SELECT public.is_app_bypass_rls()) OR organisation_id = (SELECT public.current_app_organisation_id())) "
        "WITH CHECK ((SELECT public.is_app_bypass_rls()) OR organisation_id = (SELECT public.current_app_organisation_id()))"
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.drop_table("booking_export_templates", schema="public")
