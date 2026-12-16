"""Harden RLS policies for non-tenant, catalog, profile, and control-plane tables.

Revision ID: i10000000060
Revises: i10000000059
Create Date: 2026-12-16

Under a NOBYPASSRLS runtime role (fleetcores_app), PostgreSQL denies every read
and write on tables that have ENABLE ROW LEVEL SECURITY without at least one
permissive policy:
- profiles
- platform_role_templates
- platform_role_template_permissions
- tenant_database_registry
- tenant_mongodb_registry
- platform_admins
- payment_events
- alembic_version
"""
from alembic import op

revision = "i10000000060"
down_revision = "i10000000059"
branch_labels = None
depends_on = None


_BYPASS_ALL_TABLES = (
    "profiles",
    "platform_role_templates",
    "platform_role_template_permissions",
    "tenant_database_registry",
    "tenant_mongodb_registry",
    "platform_admins",
    "payment_events",
)


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    for table in _BYPASS_ALL_TABLES:
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY;")
        op.execute(f"ALTER TABLE public.{table} FORCE ROW LEVEL SECURITY;")
        op.execute(f"DROP POLICY IF EXISTS {table}_bypass_all ON public.{table};")
        op.execute(
            f"""
            CREATE POLICY {table}_bypass_all
            ON public.{table}
            FOR ALL
            USING ((SELECT public.is_app_bypass_rls()))
            WITH CHECK ((SELECT public.is_app_bypass_rls()));
            """
        )

    # profiles: user can view/update own row, or view profiles of members in active org.
    op.execute("DROP POLICY IF EXISTS profiles_self_and_org_select ON public.profiles;")
    op.execute(
        """
        CREATE POLICY profiles_self_and_org_select
        ON public.profiles
        FOR SELECT
        USING (
            id = (SELECT public.current_app_user_id())
            OR EXISTS (
                SELECT 1
                FROM public.organisation_members om
                WHERE om.user_id = profiles.id
                  AND om.organisation_id = (SELECT public.current_app_organisation_id())
            )
        );
        """
    )
    op.execute("DROP POLICY IF EXISTS profiles_self_update ON public.profiles;")
    op.execute(
        """
        CREATE POLICY profiles_self_update
        ON public.profiles
        FOR UPDATE
        USING (id = (SELECT public.current_app_user_id()))
        WITH CHECK (id = (SELECT public.current_app_user_id()));
        """
    )

    # platform role templates: read-only catalog for authenticated users/tenants; writes require bypass.
    for table in ("platform_role_templates", "platform_role_template_permissions"):
        op.execute(f"DROP POLICY IF EXISTS {table}_authenticated_select ON public.{table};")
        op.execute(
            f"""
            CREATE POLICY {table}_authenticated_select
            ON public.{table}
            FOR SELECT
            USING (
                (SELECT public.current_app_organisation_id()) IS NOT NULL
                OR (SELECT public.current_app_user_id()) IS NOT NULL
            );
            """
        )

    # tenant infrastructure registries: active tenant can read only its assigned registry rows.
    op.execute("DROP POLICY IF EXISTS tenant_database_registry_tenant_select ON public.tenant_database_registry;")
    op.execute(
        """
        CREATE POLICY tenant_database_registry_tenant_select
        ON public.tenant_database_registry
        FOR SELECT
        USING (
            assigned_organisation_id = (SELECT public.current_app_organisation_id())
            OR EXISTS (
                SELECT 1
                FROM public.organisation_database_assignments oda
                WHERE oda.database_registry_id = tenant_database_registry.id
                  AND oda.organisation_id = (SELECT public.current_app_organisation_id())
            )
        );
        """
    )
    op.execute("DROP POLICY IF EXISTS tenant_mongodb_registry_tenant_select ON public.tenant_mongodb_registry;")
    op.execute(
        """
        CREATE POLICY tenant_mongodb_registry_tenant_select
        ON public.tenant_mongodb_registry
        FOR SELECT
        USING (
            EXISTS (
                SELECT 1
                FROM public.organisation_mongodb_assignments oma
                WHERE oma.mongodb_registry_id = tenant_mongodb_registry.id
                  AND oma.organisation_id = (SELECT public.current_app_organisation_id())
            )
        );
        """
    )

    # alembic_version: keep RLS enabled without FORCE so owner-based Alembic migrations always work,
    # while non-owner runtime connections require explicit bypass.
    op.execute("ALTER TABLE public.alembic_version ENABLE ROW LEVEL SECURITY;")
    op.execute("DROP POLICY IF EXISTS alembic_version_bypass_all ON public.alembic_version;")
    op.execute(
        """
        CREATE POLICY alembic_version_bypass_all
        ON public.alembic_version
        FOR ALL
        USING ((SELECT public.is_app_bypass_rls()))
        WITH CHECK ((SELECT public.is_app_bypass_rls()));
        """
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute("DROP POLICY IF EXISTS alembic_version_bypass_all ON public.alembic_version;")
    op.execute("DROP POLICY IF EXISTS tenant_mongodb_registry_tenant_select ON public.tenant_mongodb_registry;")
    op.execute("DROP POLICY IF EXISTS tenant_database_registry_tenant_select ON public.tenant_database_registry;")
    op.execute(
        "DROP POLICY IF EXISTS platform_role_template_permissions_authenticated_select "
        "ON public.platform_role_template_permissions;"
    )
    op.execute("DROP POLICY IF EXISTS platform_role_templates_authenticated_select ON public.platform_role_templates;")
    op.execute("DROP POLICY IF EXISTS profiles_self_update ON public.profiles;")
    op.execute("DROP POLICY IF EXISTS profiles_self_and_org_select ON public.profiles;")

    for table in _BYPASS_ALL_TABLES:
        op.execute(f"DROP POLICY IF EXISTS {table}_bypass_all ON public.{table};")
        op.execute(f"ALTER TABLE public.{table} NO FORCE ROW LEVEL SECURITY;")
