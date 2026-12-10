"""Add operating_unit_members table, booking operating_unit_id, and optional booking customer_id.

Revision ID: i10000000044
Revises: i10000000043
Create Date: 2026-12-10
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "i10000000044"
down_revision = "i10000000043"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    op.create_table(
        "operating_unit_members",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("organisation_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("operating_unit_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("member_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("zolexora_id", sa.String(length=64), nullable=True),
        sa.Column("member_name", sa.String(length=160), nullable=True),
        sa.Column("member_email", sa.String(length=160), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["organisation_id"], ["organisations.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(
            ["operating_unit_id", "organisation_id"],
            ["operating_units.id", "operating_units.organisation_id"],
            name="fk_ou_members_ou_org",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "organisation_id",
            "operating_unit_id",
            "member_id",
            name="uq_ou_member_org_unit_member",
        ),
    )
    op.create_index("ix_ou_members_organisation_id", "operating_unit_members", ["organisation_id"])
    op.create_index("ix_ou_members_operating_unit_id", "operating_unit_members", ["operating_unit_id"])
    op.create_index("ix_ou_members_member_id", "operating_unit_members", ["member_id"])
    op.create_index("ix_ou_members_user_id", "operating_unit_members", ["user_id"])

    policy = (
        "((SELECT public.is_app_bypass_rls()) OR "
        "organisation_id = (SELECT public.current_app_organisation_id()))"
    )
    op.execute("ALTER TABLE public.operating_unit_members ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE public.operating_unit_members FORCE ROW LEVEL SECURITY;")
    op.execute("DROP POLICY IF EXISTS tenant_isolation_policy ON public.operating_unit_members;")
    op.execute(
        f"CREATE POLICY tenant_isolation_policy ON public.operating_unit_members "
        f"FOR ALL USING {policy} WITH CHECK {policy};"
    )

    op.alter_column(
        "bookings",
        "customer_id",
        existing_type=postgresql.UUID(as_uuid=True),
        nullable=True,
    )
    op.add_column(
        "bookings",
        sa.Column("operating_unit_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_index("ix_bookings_operating_unit_id", "bookings", ["operating_unit_id"])
    op.create_foreign_key(
        "fk_bookings_ou_org",
        "bookings",
        "operating_units",
        ["operating_unit_id", "service_provider_id"],
        ["id", "organisation_id"],
        ondelete="SET NULL",
    )
    op.execute(
        """
        UPDATE bookings AS b
        SET operating_unit_id = os.operating_unit_id
        FROM organisation_services AS os
        WHERE b.service_provider_id = os.organisation_id
          AND b.booking_type = os.code
          AND b.operating_unit_id IS NULL
          AND os.operating_unit_id IS NOT NULL;
        """
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    op.drop_constraint("fk_bookings_ou_org", "bookings", type_="foreignkey")
    op.drop_index("ix_bookings_operating_unit_id", table_name="bookings")
    op.drop_column("bookings", "operating_unit_id")
    # Note: customer_id nullable cannot be reversed safely if clientless bookings exist.

    op.execute("DROP POLICY IF EXISTS tenant_isolation_policy ON public.operating_unit_members;")
    op.execute("ALTER TABLE public.operating_unit_members NO FORCE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE public.operating_unit_members DISABLE ROW LEVEL SECURITY;")
    op.drop_index("ix_ou_members_user_id", table_name="operating_unit_members")
    op.drop_index("ix_ou_members_member_id", table_name="operating_unit_members")
    op.drop_index("ix_ou_members_operating_unit_id", table_name="operating_unit_members")
    op.drop_index("ix_ou_members_organisation_id", table_name="operating_unit_members")
    op.drop_table("operating_unit_members")
