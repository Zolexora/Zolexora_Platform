"""Add ride_requests table and sequence for YatraaGo & Captain market.

Revision ID: g10000000034
Revises: g10000000033
Create Date: 2026-12-01
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "g10000000034"
down_revision = "g10000000033"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ride_requests",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("request_number", sa.String(32), nullable=False),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("status", sa.String(32), nullable=False, server_default="OPEN"),
        sa.Column("requester_user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("requester_name", sa.String(160), nullable=True),
        sa.Column("requester_phone", sa.String(32), nullable=True),
        sa.Column("requester_email", sa.String(160), nullable=True),
        sa.Column(
            "organisation_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("organisations.id", ondelete="CASCADE"),
            nullable=True,
        ),
        sa.Column("source_organisation_name", sa.String(160), nullable=True),
        sa.Column(
            "booking_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("bookings.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("captain_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("captain_name", sa.String(160), nullable=True),
        sa.Column("captain_phone", sa.String(32), nullable=True),
        sa.Column("vehicle_category", sa.String(32), nullable=False, server_default="SEDAN"),
        sa.Column("pickup_address", sa.String(), nullable=False),
        sa.Column("drop_address", sa.String(), nullable=False),
        sa.Column("pickup_datetime", sa.DateTime(timezone=True), nullable=True),
        sa.Column("stops", postgresql.JSONB(), nullable=False, server_default="[]"),
        sa.Column("boarding_pin", sa.String(8), nullable=True),
        sa.Column("offered_fare", sa.DECIMAL(12, 2), nullable=True),
        sa.Column("notes", sa.String(), nullable=True),
        sa.Column("metadata", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index("ix_ride_requests_request_number", "ride_requests", ["request_number"], unique=True)
    op.create_index("ix_ride_requests_kind", "ride_requests", ["kind"])
    op.create_index("ix_ride_requests_status", "ride_requests", ["status"])
    op.create_index("ix_ride_requests_requester_user_id", "ride_requests", ["requester_user_id"])
    op.create_index("ix_ride_requests_organisation_id", "ride_requests", ["organisation_id"])
    op.create_index("ix_ride_requests_booking_id", "ride_requests", ["booking_id"])
    op.create_index("ix_ride_requests_captain_user_id", "ride_requests", ["captain_user_id"])

    if op.get_bind().dialect.name == "postgresql":
        op.execute("CREATE SEQUENCE IF NOT EXISTS public.ride_request_num_seq START WITH 1 INCREMENT BY 1;")
        policy = (
            "((SELECT public.is_app_bypass_rls()) OR organisation_id IS NULL "
            "OR organisation_id = (SELECT public.current_app_organisation_id()))"
        )
        op.execute("ALTER TABLE public.ride_requests ENABLE ROW LEVEL SECURITY;")
        op.execute("ALTER TABLE public.ride_requests FORCE ROW LEVEL SECURITY;")
        op.execute("DROP POLICY IF EXISTS ride_requests_isolation_policy ON public.ride_requests;")
        op.execute(
            f"CREATE POLICY ride_requests_isolation_policy ON public.ride_requests "
            f"FOR ALL USING {policy} WITH CHECK {policy};"
        )


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP POLICY IF EXISTS ride_requests_isolation_policy ON public.ride_requests;")
        op.execute("ALTER TABLE public.ride_requests NO FORCE ROW LEVEL SECURITY;")
        op.execute("ALTER TABLE public.ride_requests DISABLE ROW LEVEL SECURITY;")
        op.execute("DROP SEQUENCE IF EXISTS public.ride_request_num_seq;")

    op.drop_index("ix_ride_requests_captain_user_id", table_name="ride_requests")
    op.drop_index("ix_ride_requests_booking_id", table_name="ride_requests")
    op.drop_index("ix_ride_requests_organisation_id", table_name="ride_requests")
    op.drop_index("ix_ride_requests_requester_user_id", table_name="ride_requests")
    op.drop_index("ix_ride_requests_status", table_name="ride_requests")
    op.drop_index("ix_ride_requests_kind", table_name="ride_requests")
    op.drop_index("ix_ride_requests_request_number", table_name="ride_requests")
    op.drop_table("ride_requests")
