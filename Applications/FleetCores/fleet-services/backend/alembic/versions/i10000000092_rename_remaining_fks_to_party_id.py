"""Rename remaining legacy party FKs (drivers, vehicles, organisation_services) to party_id.

Revision ID: i10000000092
Revises: i10000000091
Create Date: 2026-12-25

Completes party_id unification across all inbound FKs to party_profiles:
- drivers.vendor_id -> party_id (keeps VENDOR role check)
- vehicles.vendor_id -> party_id (keeps VENDOR role check)
- organisation_services.client_id -> party_id (keeps CLIENT role check)
"""
from alembic import op

revision = "i10000000092"
down_revision = "i10000000091"
branch_labels = None
depends_on = None

# (table, old_col, old_trigger, new_trigger, role)
_TARGETS = [
    ("drivers", "vendor_id", "trg_party_role_drivers_vendor_id_6b56f5d9", "trg_party_role_drivers_party_id", "VENDOR"),
    ("vehicles", "vendor_id", "trg_party_role_vehicles_vendor_id_03d7065e", "trg_party_role_vehicles_party_id", "VENDOR"),
    ("organisation_services", "client_id", "trg_party_role_organisation_services_client_id_7360b20e", "trg_party_role_organisation_services_party_id", "CLIENT"),
]


def upgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    if is_pg:
        for table, _old_col, old_trigger, new_trigger, _role in _TARGETS:
            op.execute(f"DROP TRIGGER IF EXISTS {old_trigger} ON public.{table};")
            op.execute(f"DROP TRIGGER IF EXISTS {new_trigger} ON public.{table};")

    for table, old_col, _old_trigger, _new_trigger, _role in _TARGETS:
        op.alter_column(table, old_col, new_column_name="party_id")

    if is_pg:
        for table, _old_col, _old_trigger, new_trigger, role in _TARGETS:
            op.execute(
                f"""
                CREATE TRIGGER {new_trigger}
                BEFORE INSERT OR UPDATE OF party_id, organisation_id ON public.{table}
                FOR EACH ROW
                EXECUTE FUNCTION public.enforce_party_profile_role('party_id', '{role}', 'organisation_id');
                """
            )


def downgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    if is_pg:
        for table, _old_col, _old_trigger, new_trigger, _role in _TARGETS:
            op.execute(f"DROP TRIGGER IF EXISTS {new_trigger} ON public.{table};")

    for table, old_col, _old_trigger, _new_trigger, _role in reversed(_TARGETS):
        op.alter_column(table, "party_id", new_column_name=old_col)

    if is_pg:
        for table, old_col, old_trigger, _new_trigger, role in _TARGETS:
            op.execute(
                f"""
                CREATE TRIGGER {old_trigger}
                BEFORE INSERT OR UPDATE OF {old_col}, organisation_id ON public.{table}
                FOR EACH ROW
                EXECUTE FUNCTION public.enforce_party_profile_role('{old_col}', '{role}', 'organisation_id');
                """
            )
