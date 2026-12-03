"""Merge shift_rosters into bookings (is_template rows) and rename passenger_info -> route_info.

Revision ID: g10000000029
Revises: f10000000028
Create Date: 2026-11-30
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "g10000000029"
down_revision = "f10000000028"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE booking_operational_status ADD VALUE IF NOT EXISTS 'TEMPLATE'")

    op.alter_column("bookings", "passenger_info", new_column_name="route_info")
    op.alter_column("bookings", "pickup_datetime", nullable=True)

    op.add_column("bookings", sa.Column("is_template", sa.Boolean(), nullable=False, server_default=sa.text("false")))
    op.add_column("bookings", sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.text("true")))
    op.add_column("bookings", sa.Column("route_code", sa.String(length=64), nullable=True))
    op.add_column("bookings", sa.Column("route_name", sa.String(length=128), nullable=True))
    op.add_column("bookings", sa.Column("shift_label", sa.String(length=64), nullable=True))
    op.add_column("bookings", sa.Column("shift_time", sa.String(length=16), nullable=True))
    op.add_column("bookings", sa.Column("duration_minutes", sa.Integer(), nullable=True))
    op.add_column("bookings", sa.Column("weekdays", postgresql.JSONB(astext_type=sa.Text()), nullable=True))
    op.add_column("bookings", sa.Column("default_driver_id", sa.Uuid(), nullable=True))
    op.add_column("bookings", sa.Column("default_vehicle_id", sa.Uuid(), nullable=True))
    op.add_column("bookings", sa.Column("parent_booking_id", sa.Uuid(), nullable=True))

    op.create_foreign_key(
        "fk_bookings_default_driver_id_drivers", "bookings", "drivers", ["default_driver_id"], ["id"], ondelete="SET NULL"
    )
    op.create_foreign_key(
        "fk_bookings_default_vehicle_id_vehicles", "bookings", "vehicles", ["default_vehicle_id"], ["id"], ondelete="SET NULL"
    )
    op.create_foreign_key(
        "fk_bookings_parent_booking_id_bookings", "bookings", "bookings", ["parent_booking_id"], ["id"], ondelete="SET NULL"
    )
    op.create_index("ix_bookings_is_template", "bookings", ["is_template"])
    op.create_index("ix_bookings_parent_booking_id", "bookings", ["parent_booking_id"])
    op.execute(
        "CREATE UNIQUE INDEX uq_booking_sp_route_code ON bookings (service_provider_id, route_code) WHERE is_template = true"
    )

    op.execute(
        """
        DO $$
        DECLARE
            r RECORD;
            rc_id uuid;
            rcv_id uuid;
        BEGIN
            PERFORM set_config('app.bypass_rls', 'on', true);
            FOR r IN SELECT * FROM shift_rosters LOOP
                rcv_id := NULL;
                SELECT rcv.id INTO rcv_id
                FROM rate_card_versions rcv
                JOIN rate_cards rc ON rc.id = rcv.rate_card_id
                WHERE rc.organisation_id = r.organisation_id
                  AND rc.customer_id = r.customer_id
                  AND rc.is_active = true
                ORDER BY rcv.version_number DESC
                LIMIT 1;

                IF rcv_id IS NULL THEN
                    SELECT rcv.id INTO rcv_id
                    FROM rate_card_versions rcv
                    JOIN rate_cards rc ON rc.id = rcv.rate_card_id
                    WHERE rc.organisation_id = r.organisation_id
                    ORDER BY rcv.version_number DESC
                    LIMIT 1;
                END IF;

                IF rcv_id IS NULL THEN
                    rc_id := gen_random_uuid();
                    rcv_id := gen_random_uuid();
                    INSERT INTO rate_cards (id, organisation_id, customer_id, name, booking_type, vehicle_type, is_active, created_at, updated_at)
                    VALUES (rc_id, r.organisation_id, r.customer_id, 'Default Rate Card', r.booking_type, 'STANDARD', true, now(), now());
                    INSERT INTO rate_card_versions (id, rate_card_id, version_number, is_immutable, effective_from)
                    VALUES (rcv_id, rc_id, 1, false, now());
                END IF;

                INSERT INTO bookings (
                    id, booking_number, service_provider_id, customer_id, rate_card_version_id,
                    booking_type, service_type, pickup_datetime, drop_datetime,
                    route_info, vehicle_requirements, driver_requirements,
                    status, source, metadata, audit_timestamps,
                    stops, escort_required, custom_fields,
                    is_template, active, route_code, route_name, shift_label,
                    shift_time, duration_minutes, weekdays,
                    default_driver_id, default_vehicle_id
                ) VALUES (
                    r.id,
                    'TPL-' || left(r.route_code, 55),
                    r.organisation_id,
                    r.customer_id,
                    rcv_id,
                    r.booking_type,
                    'PASSENGER',
                    NULL,
                    NULL,
                    jsonb_strip_nulls(jsonb_build_object(
                        'pickup_address', r.pickup_address,
                        'pickup_lat', r.pickup_lat,
                        'pickup_lng', r.pickup_lng,
                        'drop_address', r.drop_address,
                        'drop_lat', r.drop_lat,
                        'drop_lng', r.drop_lng
                    )),
                    '{}'::jsonb,
                    '{}'::jsonb,
                    'TEMPLATE',
                    'ROSTER_TEMPLATE',
                    '{}'::jsonb,
                    jsonb_build_array(jsonb_build_object('event', 'CREATED', 'at', r.created_at)),
                    COALESCE(r.stops, '[]'::jsonb),
                    r.escort_required,
                    '{}'::jsonb,
                    true,
                    r.active,
                    r.route_code,
                    r.route_name,
                    r.shift_label,
                    r.shift_time,
                    r.duration_minutes,
                    r.weekdays,
                    r.default_driver_id,
                    r.default_vehicle_id
                );
            END LOOP;
        END $$;
        """
    )

    op.execute("DROP POLICY IF EXISTS tenant_isolation_policy ON public.shift_rosters;")
    op.execute("ALTER TABLE public.shift_rosters DISABLE ROW LEVEL SECURITY;")
    op.drop_table("shift_rosters")


def downgrade() -> None:
    raise NotImplementedError("Downgrade not supported for shift_rosters merge.")
