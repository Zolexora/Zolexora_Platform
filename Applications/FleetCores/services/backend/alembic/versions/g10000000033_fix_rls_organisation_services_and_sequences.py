"""Fix organisation_services RLS policy and enable forced RLS on booking_sequences & tenant_quotas.

Revision ID: g10000000033
Revises: g10000000032
Create Date: 2026-12-01
"""
from alembic import op


revision = "g10000000033"
down_revision = "g10000000032"
branch_labels = None
depends_on = None

_TABLES = (
    ("organisation_services", "organisation_id"),
    ("booking_sequences", "service_provider_id"),
    ("tenant_quotas", "organisation_id"),
)


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    op.execute("DROP POLICY IF EXISTS tenant_isolation_organisation_services ON public.organisation_services;")
    for table, col in _TABLES:
        policy = (
            f"((SELECT public.is_app_bypass_rls()) OR "
            f"{col} = (SELECT public.current_app_organisation_id()))"
        )
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY;")
        op.execute(f"ALTER TABLE public.{table} FORCE ROW LEVEL SECURITY;")
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation_policy ON public.{table};")
        op.execute(
            f"CREATE POLICY tenant_isolation_policy ON public.{table} "
            f"FOR ALL USING {policy} WITH CHECK {policy};"
        )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    for table, _ in _TABLES:
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation_policy ON public.{table};")
        op.execute(f"ALTER TABLE public.{table} NO FORCE ROW LEVEL SECURITY;")
        op.execute(f"ALTER TABLE public.{table} DISABLE ROW LEVEL SECURITY;")

    # Restore previous organisation_services policy definition from y10000000021.
    op.execute("ALTER TABLE public.organisation_services ENABLE ROW LEVEL SECURITY;")
    op.execute(
        """
        CREATE POLICY tenant_isolation_organisation_services ON public.organisation_services
        USING (
            current_setting('app.bypass_rls', true) = 'on'
            OR organisation_id = NULLIF(current_setting('app.organisation_id', true), '')::uuid
        )
        WITH CHECK (
            current_setting('app.bypass_rls', true) = 'on'
            OR organisation_id = NULLIF(current_setting('app.organisation_id', true), '')::uuid
        );
        """
    )
