"""Unify bookings/booking_sequences tenant column to organisation_id, add self-party support, and rename bookings.customer_id to party_id.

Revision ID: i10000000088
Revises: i10000000087
Create Date: 2026-12-25
"""
from alembic import op
import sqlalchemy as sa

revision = "i10000000088"
down_revision = "i10000000087"
branch_labels = None
depends_on = None

_TENANT_POLICY_ORG = (
    "((SELECT public.is_app_bypass_rls()) OR "
    "(organisation_id = (SELECT public.current_app_organisation_id())))"
)

_TENANT_POLICY_SP = (
    "((SELECT public.is_app_bypass_rls()) OR "
    "(service_provider_id = (SELECT public.current_app_organisation_id())))"
)


def upgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    # 1. Allow self-party rows in party_profiles (id == organisation_id, is_self = true)
    #    so same-organisation bookings satisfy party_id == organisation_id with full FK integrity.
    op.add_column(
        "party_profiles",
        sa.Column("is_self", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        schema="public" if is_pg else None,
    )
    if is_pg:
        op.execute("ALTER TABLE public.party_profiles DROP CONSTRAINT IF EXISTS ck_party_profiles_has_role;")
        op.execute(
            "ALTER TABLE public.party_profiles "
            "ADD CONSTRAINT ck_party_profiles_has_role CHECK (is_client OR is_vendor OR is_self);"
        )
    else:
        op.drop_constraint("ck_party_profiles_has_role", "party_profiles", type_="check")
        op.create_check_constraint("ck_party_profiles_has_role", "party_profiles", "is_client OR is_vendor OR is_self")

    if is_pg:
        # Backfill a self-party identity for every existing organisation (id == organisation_id).
        op.execute(
            """
            INSERT INTO public.parties (id, organisation_id, name, created_at, updated_at)
            SELECT o.id, o.id, o.name, o.created_at, o.updated_at
            FROM public.organisations o
            ON CONFLICT (id) DO NOTHING;
            """
        )
        op.execute(
            """
            INSERT INTO public.party_profiles (
                id, organisation_id, is_client, is_vendor, is_self, created_at, updated_at
            )
            SELECT o.id, o.id, false, false, true, o.created_at, o.updated_at
            FROM public.organisations o
            WHERE EXISTS (
                SELECT 1 FROM public.parties p
                WHERE p.id = o.id AND p.organisation_id = o.id
            )
            ON CONFLICT (id) DO UPDATE SET is_self = true;
            """
        )

    # 2. Rename service_provider_id -> organisation_id and bookings.customer_id -> party_id.
    #    PostgreSQL automatically updates all FKs, indexes, unique/PK constraints to renamed columns.
    op.alter_column(
        "booking_sequences",
        "service_provider_id",
        new_column_name="organisation_id",
        schema="public" if is_pg else None,
    )
    op.alter_column(
        "bookings",
        "service_provider_id",
        new_column_name="organisation_id",
        schema="public" if is_pg else None,
    )
    op.alter_column(
        "bookings",
        "customer_id",
        new_column_name="party_id",
        schema="public" if is_pg else None,
    )

    if is_pg:
        for table_name in ("booking_sequences", "bookings"):
            op.execute(f"ALTER TABLE public.{table_name} ENABLE ROW LEVEL SECURITY;")
            op.execute(f"ALTER TABLE public.{table_name} FORCE ROW LEVEL SECURITY;")
            op.execute(f"DROP POLICY IF EXISTS tenant_isolation_policy ON public.{table_name};")
            op.execute(
                f"CREATE POLICY tenant_isolation_policy ON public.{table_name} "
                f"FOR ALL USING {_TENANT_POLICY_ORG} WITH CHECK {_TENANT_POLICY_ORG};"
            )


def downgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    if is_pg:
        for table_name in ("bookings", "booking_sequences"):
            op.execute(f"DROP POLICY IF EXISTS tenant_isolation_policy ON public.{table_name};")

    op.alter_column(
        "bookings",
        "party_id",
        new_column_name="customer_id",
        schema="public" if is_pg else None,
    )
    op.alter_column(
        "bookings",
        "organisation_id",
        new_column_name="service_provider_id",
        schema="public" if is_pg else None,
    )
    op.alter_column(
        "booking_sequences",
        "organisation_id",
        new_column_name="service_provider_id",
        schema="public" if is_pg else None,
    )

    if is_pg:
        for table_name in ("booking_sequences", "bookings"):
            op.execute(
                f"CREATE POLICY tenant_isolation_policy ON public.{table_name} "
                f"FOR ALL USING {_TENANT_POLICY_SP} WITH CHECK {_TENANT_POLICY_SP};"
            )
        op.execute(
            "DELETE FROM public.party_profiles "
            "WHERE is_self = true AND is_client = false AND is_vendor = false;"
        )
        op.execute(
            "DELETE FROM public.parties p "
            "WHERE p.id = p.organisation_id "
            "AND NOT EXISTS (SELECT 1 FROM public.party_profiles pp WHERE pp.id = p.id);"
        )

    if is_pg:
        op.execute("ALTER TABLE public.party_profiles DROP CONSTRAINT IF EXISTS ck_party_profiles_has_role;")
        op.execute(
            "ALTER TABLE public.party_profiles "
            "ADD CONSTRAINT ck_party_profiles_has_role CHECK (is_client OR is_vendor);"
        )
    else:
        op.drop_constraint("ck_party_profiles_has_role", "party_profiles", type_="check")
        op.create_check_constraint("ck_party_profiles_has_role", "party_profiles", "is_client OR is_vendor")
    op.drop_column("party_profiles", "is_self", schema="public" if is_pg else None)
