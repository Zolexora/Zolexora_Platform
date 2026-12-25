"""Refresh booking_trip_events RLS policy name and preserve is_app_bypass_rls().

Revision ID: i10000000086
Revises: i10000000085
Create Date: 2026-12-25

Migration i10000000085 looked for policy ``tenant_isolation_policy`` on
``booking_trip_events``, which was actually named ``trip_events_tenant_policy``
(created in i10000000058). Its policy refresh block was therefore a no-op and
would also have dropped ``is_app_bypass_rls()`` if it had matched.
"""
from alembic import op

revision = "i10000000086"
down_revision = "i10000000085"
branch_labels = None
depends_on = None

_PREDICATE = (
    "((SELECT public.is_app_bypass_rls()) OR "
    "EXISTS (SELECT 1 FROM public.booking_trips p "
    "WHERE p.id = trip_id AND p.organisation_id = (SELECT public.current_app_organisation_id())))"
)


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute("ALTER TABLE public.booking_trip_events ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE public.booking_trip_events FORCE ROW LEVEL SECURITY;")
    op.execute("DROP POLICY IF EXISTS trip_events_tenant_policy ON public.booking_trip_events;")
    op.execute("DROP POLICY IF EXISTS tenant_isolation_policy ON public.booking_trip_events;")
    op.execute("DROP POLICY IF EXISTS booking_trip_events_tenant_policy ON public.booking_trip_events;")
    op.execute(
        f"CREATE POLICY booking_trip_events_tenant_policy ON public.booking_trip_events "
        f"FOR ALL USING {_PREDICATE} WITH CHECK {_PREDICATE};"
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute("DROP POLICY IF EXISTS booking_trip_events_tenant_policy ON public.booking_trip_events;")
    op.execute(
        f"CREATE POLICY trip_events_tenant_policy ON public.booking_trip_events "
        f"FOR ALL USING {_PREDICATE} WITH CHECK {_PREDICATE};"
    )
