"""Refactor bookings: merge booking_requests, rename organisation_id -> service_provider_id,
drop vendor_id/commercial_terms/cargo_info/route cols, require rate_card_version_id,
add sequential booking_sequences, and merge audit timestamps.

Revision ID: f10000000028
Revises: e10000000027
Create Date: 2026-11-29
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "f10000000028"
down_revision = "e10000000027"
branch_labels = None
depends_on = None

_SP_RLS_POLICY = "(is_app_bypass_rls() OR service_provider_id = (SELECT public.current_app_organisation_id()))"


def upgrade() -> None:
    op.create_table(
        "booking_sequences",
        sa.Column("service_provider_id", sa.Uuid(), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False),
        sa.Column("last_seq", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.ForeignKeyConstraint(
            ["service_provider_id"],
            ["organisations.id"],
            name="fk_booking_sequences_service_provider_id_organisations",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("service_provider_id", "year", name="pk_booking_sequences"),
    )

    op.execute("DROP POLICY IF EXISTS tenant_isolation_policy ON public.bookings;")
    op.execute("ALTER TABLE public.bookings DISABLE ROW LEVEL SECURITY;")

    op.drop_constraint("fk_bookings_booking_request_id_booking_requests", "bookings", type_="foreignkey")
    op.drop_constraint("fk_bookings_vendor_id_vendors", "bookings", type_="foreignkey")
    op.drop_constraint("fk_bookings_organisation_id_organisations", "bookings", type_="foreignkey")
    op.drop_constraint("fk_bookings_rate_card_version_id_rate_card_versions", "bookings", type_="foreignkey")
    op.drop_constraint("uq_booking_org_num", "bookings", type_="unique")
    op.drop_index("ix_bookings_vendor_id", table_name="bookings")
    op.drop_index("ix_bookings_organisation_id", table_name="bookings")

    op.drop_table("booking_requests")
    op.execute("DROP TYPE IF EXISTS booking_request_status;")

    op.alter_column("bookings", "organisation_id", new_column_name="service_provider_id")
    op.alter_column("bookings", "expected_completion_datetime", new_column_name="drop_datetime")

    for col in (
        "booking_request_id",
        "vendor_id",
        "pickup_address",
        "pickup_lat",
        "pickup_lng",
        "drop_address",
        "drop_lat",
        "drop_lng",
        "cargo_info",
        "commercial_terms",
        "created_at",
        "updated_at",
        "created_by_user_id",
    ):
        op.drop_column("bookings", col)

    op.add_column(
        "bookings",
        sa.Column(
            "audit_timestamps",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
    )
    op.execute(
        """
        DO $$
        DECLARE
            sp_id uuid;
            rc_id uuid;
            rcv_id uuid;
        BEGIN
            PERFORM set_config('app.bypass_rls', 'on', true);
            FOR sp_id IN
                SELECT DISTINCT service_provider_id
                FROM bookings
                WHERE rate_card_version_id IS NULL
            LOOP
                SELECT rcv.id INTO rcv_id
                FROM rate_card_versions rcv
                JOIN rate_cards rc ON rc.id = rcv.rate_card_id
                WHERE rc.organisation_id = sp_id
                ORDER BY rcv.version_number DESC
                LIMIT 1;

                IF rcv_id IS NULL THEN
                    rc_id := gen_random_uuid();
                    rcv_id := gen_random_uuid();
                    INSERT INTO rate_cards (id, organisation_id, name, booking_type, vehicle_type, is_active, created_at, updated_at)
                    VALUES (rc_id, sp_id, 'Default Rate Card', 'SPOT', 'STANDARD', true, now(), now());
                    INSERT INTO rate_card_versions (id, rate_card_id, version_number, is_immutable, effective_from)
                    VALUES (rcv_id, rc_id, 1, false, now());
                END IF;

                UPDATE bookings
                SET rate_card_version_id = rcv_id
                WHERE service_provider_id = sp_id
                  AND rate_card_version_id IS NULL;
            END LOOP;
        END $$;
        """
    )
    op.alter_column("bookings", "rate_card_version_id", nullable=False)

    op.create_foreign_key(
        "fk_bookings_service_provider_id_organisations",
        "bookings",
        "organisations",
        ["service_provider_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_foreign_key(
        "fk_bookings_rate_card_version_id_rate_card_versions",
        "bookings",
        "rate_card_versions",
        ["rate_card_version_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_unique_constraint("uq_booking_sp_num", "bookings", ["service_provider_id", "booking_number"])
    op.create_index("ix_bookings_service_provider_id", "bookings", ["service_provider_id"])

    op.execute("ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;")
    op.execute(
        f"CREATE POLICY tenant_isolation_policy ON public.bookings FOR ALL USING {_SP_RLS_POLICY} WITH CHECK {_SP_RLS_POLICY};"
    )


def downgrade() -> None:
    raise NotImplementedError("Downgrade not supported for bookings schema consolidation.")
