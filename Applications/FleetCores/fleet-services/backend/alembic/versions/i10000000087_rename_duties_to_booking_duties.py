"""Rename duties table to booking_duties and refresh duty_assignments RLS policy.

Revision ID: i10000000087
Revises: i10000000086
Create Date: 2026-12-25
"""
from alembic import op

revision = "i10000000087"
down_revision = "i10000000086"
branch_labels = None
depends_on = None

_DUTY_ASSIGNMENTS_PREDICATE = (
    "((SELECT public.is_app_bypass_rls()) OR "
    "EXISTS (SELECT 1 FROM public.booking_duties p "
    "WHERE p.id = duty_id AND p.organisation_id = (SELECT public.current_app_organisation_id())))"
)

_DUTY_ASSIGNMENTS_DOWN_PREDICATE = (
    "((SELECT public.is_app_bypass_rls()) OR "
    "EXISTS (SELECT 1 FROM public.duties p "
    "WHERE p.id = duty_id AND p.organisation_id = (SELECT public.current_app_organisation_id())))"
)


def upgrade() -> None:
    op.rename_table("duties", "booking_duties", schema="public")

    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    # Refresh duty_assignments child RLS policy to explicitly reference public.booking_duties
    # while preserving is_app_bypass_rls().
    op.execute("ALTER TABLE public.booking_duties ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE public.booking_duties FORCE ROW LEVEL SECURITY;")
    op.execute("DROP POLICY IF EXISTS duty_assignments_tenant_policy ON public.duty_assignments;")
    op.execute(
        f"CREATE POLICY duty_assignments_tenant_policy ON public.duty_assignments "
        f"FOR ALL USING {_DUTY_ASSIGNMENTS_PREDICATE} WITH CHECK {_DUTY_ASSIGNMENTS_PREDICATE};"
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("DROP POLICY IF EXISTS duty_assignments_tenant_policy ON public.duty_assignments;")

    op.rename_table("booking_duties", "duties", schema="public")

    if bind.dialect.name == "postgresql":
        op.execute(
            f"CREATE POLICY duty_assignments_tenant_policy ON public.duty_assignments "
            f"FOR ALL USING {_DUTY_ASSIGNMENTS_DOWN_PREDICATE} WITH CHECK {_DUTY_ASSIGNMENTS_DOWN_PREDICATE};"
        )
