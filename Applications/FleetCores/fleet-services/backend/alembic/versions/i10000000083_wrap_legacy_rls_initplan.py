"""Wrap legacy RLS policy helper calls in (SELECT ...) for per-query initPlan caching."""

from alembic import op


revision = "i10000000083"
down_revision = "i10000000082"
branch_labels = None
depends_on = None

_POLICIES = (
    ("booking_field_schemas", "organisation_id"),
    ("bookings", "service_provider_id"),
    ("fastag_transactions", "organisation_id"),
)


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    for table, col in _POLICIES:
        policy = (
            f"((SELECT public.is_app_bypass_rls()) OR "
            f"{col} = (SELECT public.current_app_organisation_id()))"
        )
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation_policy ON public.{table};")
        op.execute(
            f"CREATE POLICY tenant_isolation_policy ON public.{table} "
            f"FOR ALL USING {policy} WITH CHECK {policy};"
        )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    legacy_policies = (
        (
            "booking_field_schemas",
            "(is_app_bypass_rls() OR organisation_id = current_app_organisation_id())",
        ),
        (
            "bookings",
            "(is_app_bypass_rls() OR service_provider_id = (SELECT public.current_app_organisation_id()))",
        ),
        (
            "fastag_transactions",
            "(is_app_bypass_rls() OR organisation_id = current_app_organisation_id())",
        ),
    )
    for table, policy in legacy_policies:
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation_policy ON public.{table};")
        op.execute(
            f"CREATE POLICY tenant_isolation_policy ON public.{table} "
            f"FOR ALL USING {policy} WITH CHECK {policy};"
        )
