"""Add vehicle_driver_assignments table with RLS and active pairing constraints.

Revision ID: i10000000043
Revises: i10000000042
Create Date: 2026-12-10
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "i10000000043"
down_revision = "i10000000042"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    op.create_table(
        "vehicle_driver_assignments",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("organisation_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("vehicle_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("driver_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("assigned_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("unassigned_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("assigned_by_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["organisation_id"], ["organisations.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["vehicle_id"], ["vehicles.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["driver_id"], ["drivers.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint(
            "unassigned_at IS NULL OR unassigned_at >= assigned_at",
            name="ck_vda_time_range",
        ),
    )
    op.create_index("ix_vda_organisation_id", "vehicle_driver_assignments", ["organisation_id"])
    op.create_index("ix_vda_vehicle_id", "vehicle_driver_assignments", ["vehicle_id"])
    op.create_index("ix_vda_driver_id", "vehicle_driver_assignments", ["driver_id"])
    op.create_index(
        "ix_vda_org_vehicle_active",
        "vehicle_driver_assignments",
        ["organisation_id", "vehicle_id", "unassigned_at"],
    )
    op.create_index(
        "ix_vda_org_driver_active",
        "vehicle_driver_assignments",
        ["organisation_id", "driver_id", "unassigned_at"],
    )
    op.create_index(
        "uq_vda_active_vehicle",
        "vehicle_driver_assignments",
        ["organisation_id", "vehicle_id"],
        unique=True,
        postgresql_where=sa.text("unassigned_at IS NULL"),
    )
    op.create_index(
        "uq_vda_active_driver",
        "vehicle_driver_assignments",
        ["organisation_id", "driver_id"],
        unique=True,
        postgresql_where=sa.text("unassigned_at IS NULL"),
    )

    policy = (
        "((SELECT public.is_app_bypass_rls()) OR "
        "organisation_id = (SELECT public.current_app_organisation_id()))"
    )
    op.execute("ALTER TABLE public.vehicle_driver_assignments ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE public.vehicle_driver_assignments FORCE ROW LEVEL SECURITY;")
    op.execute("DROP POLICY IF EXISTS tenant_isolation_policy ON public.vehicle_driver_assignments;")
    op.execute(
        f"CREATE POLICY tenant_isolation_policy ON public.vehicle_driver_assignments "
        f"FOR ALL USING {policy} WITH CHECK {policy};"
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    op.execute("DROP POLICY IF EXISTS tenant_isolation_policy ON public.vehicle_driver_assignments;")
    op.execute("ALTER TABLE public.vehicle_driver_assignments NO FORCE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE public.vehicle_driver_assignments DISABLE ROW LEVEL SECURITY;")
    op.drop_index("uq_vda_active_driver", table_name="vehicle_driver_assignments")
    op.drop_index("uq_vda_active_vehicle", table_name="vehicle_driver_assignments")
    op.drop_index("ix_vda_org_driver_active", table_name="vehicle_driver_assignments")
    op.drop_index("ix_vda_org_vehicle_active", table_name="vehicle_driver_assignments")
    op.drop_index("ix_vda_driver_id", table_name="vehicle_driver_assignments")
    op.drop_index("ix_vda_vehicle_id", table_name="vehicle_driver_assignments")
    op.drop_index("ix_vda_organisation_id", table_name="vehicle_driver_assignments")
    op.drop_table("vehicle_driver_assignments")
