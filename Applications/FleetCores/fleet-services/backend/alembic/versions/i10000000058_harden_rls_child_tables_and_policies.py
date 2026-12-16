"""Harden RLS on tenant-child tables, device_tokens, organisations, bookings, and ride_requests.

Revision ID: i10000000058
Revises: i10000000057
Create Date: 2026-12-16
"""
from alembic import op

revision = "i10000000058"
down_revision = "i10000000057"
branch_labels = None
depends_on = None

# (table_name, policy_name, exists_predicate_with_org_fn)
_CHILD_POLICIES: list[tuple[str, str, str]] = [
    (
        "duty_assignments",
        "duty_assignments_tenant_policy",
        "EXISTS (SELECT 1 FROM public.duties p WHERE p.id = duty_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "trip_events",
        "trip_events_tenant_policy",
        "EXISTS (SELECT 1 FROM public.trips p WHERE p.id = trip_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "financial_snapshot_lines",
        "financial_snapshot_lines_tenant_policy",
        "EXISTS (SELECT 1 FROM public.financial_snapshots p WHERE p.id = snapshot_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "rate_card_versions",
        "rate_card_versions_tenant_policy",
        "EXISTS (SELECT 1 FROM public.rate_cards p WHERE p.id = rate_card_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "rate_card_rules",
        "rate_card_rules_tenant_policy",
        "EXISTS (SELECT 1 FROM public.rate_card_versions v JOIN public.rate_cards p ON p.id = v.rate_card_id WHERE v.id = rate_card_version_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "invoice_lines",
        "invoice_lines_tenant_policy",
        "EXISTS (SELECT 1 FROM public.invoices p WHERE p.id = invoice_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "invoice_tax_lines",
        "invoice_tax_lines_tenant_policy",
        "EXISTS (SELECT 1 FROM public.invoices p WHERE p.id = invoice_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "financial_adjustment_note_lines",
        "financial_adjustment_note_lines_tenant_policy",
        "EXISTS (SELECT 1 FROM public.financial_adjustment_notes p WHERE p.id = note_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "financial_adjustment_note_tax_lines",
        "financial_adjustment_note_tax_lines_tenant_policy",
        "EXISTS (SELECT 1 FROM public.financial_adjustment_notes p WHERE p.id = note_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "payable_lines",
        "payable_lines_tenant_policy",
        "EXISTS (SELECT 1 FROM public.payables p WHERE p.id = payable_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "settlements",
        "settlements_tenant_policy",
        "EXISTS (SELECT 1 FROM public.payables p WHERE p.id = payable_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "payment_allocations",
        "payment_allocations_tenant_policy",
        "EXISTS (SELECT 1 FROM public.payments p WHERE p.id = payment_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "organisation_role_versions",
        "organisation_role_versions_tenant_policy",
        "EXISTS (SELECT 1 FROM public.organisation_roles p WHERE p.id = role_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "organisation_role_permissions",
        "organisation_role_permissions_tenant_policy",
        "EXISTS (SELECT 1 FROM public.organisation_role_versions v JOIN public.organisation_roles p ON p.id = v.role_id WHERE v.id = version_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "application_modules",
        "application_modules_tenant_policy",
        "EXISTS (SELECT 1 FROM public.organisation_applications p WHERE p.id = application_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "application_pages",
        "application_pages_tenant_policy",
        "EXISTS (SELECT 1 FROM public.organisation_applications p WHERE p.id = application_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "application_actions",
        "application_actions_tenant_policy",
        "EXISTS (SELECT 1 FROM public.organisation_applications p WHERE p.id = application_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "application_configurations",
        "application_configurations_tenant_policy",
        "EXISTS (SELECT 1 FROM public.organisation_applications p WHERE p.id = application_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "application_workflows",
        "application_workflows_tenant_policy",
        "EXISTS (SELECT 1 FROM public.organisation_applications p WHERE p.id = application_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "application_rules",
        "application_rules_tenant_policy",
        "EXISTS (SELECT 1 FROM public.organisation_applications p WHERE p.id = application_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "application_forms",
        "application_forms_tenant_policy",
        "EXISTS (SELECT 1 FROM public.organisation_applications p WHERE p.id = application_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "application_reports",
        "application_reports_tenant_policy",
        "EXISTS (SELECT 1 FROM public.organisation_applications p WHERE p.id = application_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
    (
        "application_approvals",
        "application_approvals_tenant_policy",
        "EXISTS (SELECT 1 FROM public.organisation_applications p WHERE p.id = application_id AND p.organisation_id = (SELECT public.current_app_organisation_id()))",
    ),
]


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    # Helper exposing current authenticated user id for user/member-scoped RLS policies
    op.execute(
        """
        CREATE OR REPLACE FUNCTION public.current_app_user_id()
        RETURNS uuid LANGUAGE sql STABLE AS $$
            SELECT NULLIF(current_setting('app.current_user_id', true), '')::uuid;
        $$;
        """
    )

    # Ensure FORCE ROW LEVEL SECURITY on organisations and bookings
    op.execute("ALTER TABLE public.organisations FORCE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE public.bookings FORCE ROW LEVEL SECURITY;")

    # Tighten ride_requests policy: remove `organisation_id IS NULL` wildcard access
    op.execute("DROP POLICY IF EXISTS ride_requests_isolation_policy ON public.ride_requests;")
    op.execute(
        """
        CREATE POLICY ride_requests_isolation_policy ON public.ride_requests
        FOR ALL
        USING (
            (SELECT public.is_app_bypass_rls())
            OR (
                organisation_id IS NOT NULL
                AND organisation_id = (SELECT public.current_app_organisation_id())
            )
        )
        WITH CHECK (
            (SELECT public.is_app_bypass_rls())
            OR (
                organisation_id IS NOT NULL
                AND organisation_id = (SELECT public.current_app_organisation_id())
            )
        );
        """
    )

    # Enable & force RLS on all 23 tenant-child tables via parent organisation_id
    for table_name, policy_name, predicate in _CHILD_POLICIES:
        expr = f"((SELECT public.is_app_bypass_rls()) OR {predicate})"
        op.execute(f"ALTER TABLE public.{table_name} ENABLE ROW LEVEL SECURITY;")
        op.execute(f"ALTER TABLE public.{table_name} FORCE ROW LEVEL SECURITY;")
        op.execute(f"DROP POLICY IF EXISTS {policy_name} ON public.{table_name};")
        op.execute(
            f"CREATE POLICY {policy_name} ON public.{table_name} "
            f"FOR ALL USING {expr} WITH CHECK {expr};"
        )

    # Enable & force RLS on device_tokens scoped by current_app_user_id or active org membership
    op.execute("ALTER TABLE public.device_tokens ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE public.device_tokens FORCE ROW LEVEL SECURITY;")
    op.execute("DROP POLICY IF EXISTS device_tokens_isolation_policy ON public.device_tokens;")
    op.execute(
        """
        CREATE POLICY device_tokens_isolation_policy ON public.device_tokens
        FOR ALL
        USING (
            (SELECT public.is_app_bypass_rls())
            OR user_id = (SELECT public.current_app_user_id())
            OR EXISTS (
                SELECT 1 FROM public.organisation_members om
                WHERE om.user_id = device_tokens.user_id
                  AND om.organisation_id = (SELECT public.current_app_organisation_id())
                  AND om.status = 'ACTIVE'
            )
        )
        WITH CHECK (
            (SELECT public.is_app_bypass_rls())
            OR user_id = (SELECT public.current_app_user_id())
        );
        """
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute("DROP POLICY IF EXISTS device_tokens_isolation_policy ON public.device_tokens;")
    op.execute("ALTER TABLE public.device_tokens NO FORCE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE public.device_tokens DISABLE ROW LEVEL SECURITY;")

    for table_name, policy_name, _ in reversed(_CHILD_POLICIES):
        op.execute(f"DROP POLICY IF EXISTS {policy_name} ON public.{table_name};")
        op.execute(f"ALTER TABLE public.{table_name} NO FORCE ROW LEVEL SECURITY;")
        op.execute(f"ALTER TABLE public.{table_name} DISABLE ROW LEVEL SECURITY;")

    # Restore prior ride_requests policy
    legacy_policy = (
        "((SELECT public.is_app_bypass_rls()) OR organisation_id IS NULL "
        "OR organisation_id = (SELECT public.current_app_organisation_id()))"
    )
    op.execute("DROP POLICY IF EXISTS ride_requests_isolation_policy ON public.ride_requests;")
    op.execute(
        f"CREATE POLICY ride_requests_isolation_policy ON public.ride_requests "
        f"FOR ALL USING {legacy_policy} WITH CHECK {legacy_policy};"
    )

    op.execute("ALTER TABLE public.organisations NO FORCE ROW LEVEL SECURITY;")
    op.execute("DROP FUNCTION IF EXISTS public.current_app_user_id();")
