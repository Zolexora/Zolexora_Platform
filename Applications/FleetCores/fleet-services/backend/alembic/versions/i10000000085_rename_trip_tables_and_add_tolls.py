"""Rename trip tables with booking_ prefix and add multi-toll JSONB column."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "i10000000085"
down_revision = "i10000000084"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.rename_table("trips", "booking_trips", schema="public")
    op.rename_table("trip_events", "booking_trip_events", schema="public")
    op.rename_table("trip_sequences", "booking_trip_sequences", schema="public")

    op.add_column(
        "booking_trips",
        sa.Column(
            "tolls",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        schema="public",
    )

    # Refresh booking_trip_events RLS policy to reference renamed parent table explicitly.
    op.execute(
        "DO $$ BEGIN "
        "IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'booking_trip_events' AND policyname = 'tenant_isolation_policy') THEN "
        "DROP POLICY tenant_isolation_policy ON public.booking_trip_events; "
        "CREATE POLICY tenant_isolation_policy ON public.booking_trip_events "
        "USING (EXISTS (SELECT 1 FROM public.booking_trips p WHERE p.id = trip_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))) "
        "WITH CHECK (EXISTS (SELECT 1 FROM public.booking_trips p WHERE p.id = trip_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))); "
        "END IF; "
        "END $$;"
    )


def downgrade() -> None:
    op.execute(
        "DO $$ BEGIN "
        "IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'booking_trip_events' AND policyname = 'tenant_isolation_policy') THEN "
        "DROP POLICY tenant_isolation_policy ON public.booking_trip_events; "
        "END IF; "
        "END $$;"
    )
    op.drop_column("booking_trips", "tolls", schema="public")
    op.rename_table("booking_trip_sequences", "trip_sequences", schema="public")
    op.rename_table("booking_trip_events", "trip_events", schema="public")
    op.rename_table("booking_trips", "trips", schema="public")
    op.execute(
        "DO $$ BEGIN "
        "IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'trip_events' AND rowsecurity = true) THEN "
        "CREATE POLICY tenant_isolation_policy ON public.trip_events "
        "USING (EXISTS (SELECT 1 FROM public.trips p WHERE p.id = trip_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))) "
        "WITH CHECK (EXISTS (SELECT 1 FROM public.trips p WHERE p.id = trip_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))); "
        "END IF; "
        "END $$;"
    )
