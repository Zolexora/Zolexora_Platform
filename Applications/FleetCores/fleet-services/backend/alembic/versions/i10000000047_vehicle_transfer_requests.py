"""Add vehicle_transfer_requests table for cross-unit vehicle transfer requests and approvals.

Revision ID: i10000000047
Revises: i10000000046
Create Date: 2026-12-12
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "i10000000047"
down_revision = "i10000000046"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    op.create_table(
        "vehicle_transfer_requests",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("organisation_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("vehicle_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("from_operating_unit_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("to_operating_unit_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False, server_default="PENDING"),
        sa.Column("requested_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("requested_by_name", sa.String(length=160), nullable=True),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("reviewed_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("reviewed_by_name", sa.String(length=160), nullable=True),
        sa.Column("review_note", sa.Text(), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["organisation_id"], ["organisations.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["vehicle_id"], ["vehicles.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["from_operating_unit_id"], ["operating_units.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["to_operating_unit_id"], ["operating_units.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_vtr_organisation_id", "vehicle_transfer_requests", ["organisation_id"], unique=False)
    op.create_index("ix_vtr_vehicle_id", "vehicle_transfer_requests", ["vehicle_id"], unique=False)
    op.create_index("ix_vtr_to_operating_unit_id", "vehicle_transfer_requests", ["to_operating_unit_id"], unique=False)
    op.create_index("ix_vtr_status", "vehicle_transfer_requests", ["status"], unique=False)
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_vtr_pending_vehicle
        ON public.vehicle_transfer_requests (organisation_id, vehicle_id)
        WHERE status = 'PENDING'
        """
    )

    policy = (
        "((SELECT public.is_app_bypass_rls()) OR "
        "organisation_id = (SELECT public.current_app_organisation_id()))"
    )
    op.execute("ALTER TABLE public.vehicle_transfer_requests ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE public.vehicle_transfer_requests FORCE ROW LEVEL SECURITY;")
    op.execute("DROP POLICY IF EXISTS tenant_isolation_policy ON public.vehicle_transfer_requests;")
    op.execute(
        f"CREATE POLICY tenant_isolation_policy ON public.vehicle_transfer_requests "
        f"FOR ALL USING {policy} WITH CHECK {policy};"
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    op.execute("DROP POLICY IF EXISTS tenant_isolation_policy ON public.vehicle_transfer_requests;")
    op.execute("DROP INDEX IF EXISTS public.uq_vtr_pending_vehicle;")
    op.drop_index("ix_vtr_status", table_name="vehicle_transfer_requests")
    op.drop_index("ix_vtr_to_operating_unit_id", table_name="vehicle_transfer_requests")
    op.drop_index("ix_vtr_vehicle_id", table_name="vehicle_transfer_requests")
    op.drop_index("ix_vtr_organisation_id", table_name="vehicle_transfer_requests")
    op.drop_table("vehicle_transfer_requests")
