"""Unify finance counterparty columns to party_id, add missing FKs, and align party-role triggers.

Revision ID: i10000000090
Revises: i10000000089
Create Date: 2026-12-25

Aligns the 8 remaining finance tables with bookings.party_id and
party_settlement_statements.party_id (all referencing party_profiles.id, which is
itself shared PK/FK with parties.id):
- billing_records.customer_id -> party_id
- financial_snapshots.vendor_id -> party_id
- rate_cards.customer_id -> party_id
- rate_card_rules.vendor_id -> party_id
- invoices.customer_id -> party_id
- financial_adjustment_notes.customer_id -> party_id
- payments.customer_id -> party_id
- payables.vendor_id -> party_id

Adds missing integrity foreign keys:
- billing_records.invoice_id -> invoices.id (ON DELETE SET NULL)
- billing_records (invoice_id, organisation_id) -> invoices(id, organisation_id) (ON DELETE SET NULL (invoice_id))
- financial_snapshots (booking_id, organisation_id) -> bookings(id, organisation_id) (ON DELETE SET NULL (booking_id))

Replaces all 7 finance enforce_party_profile_role triggers so they reference
party_id and accept any valid party role ('PARTY': is_client OR is_vendor OR is_self).
"""
from alembic import op

revision = "i10000000090"
down_revision = "i10000000089"
branch_labels = None
depends_on = None

# (table, old_col)
_COLUMN_RENAMES = [
    ("billing_records", "customer_id"),
    ("financial_snapshots", "vendor_id"),
    ("rate_cards", "customer_id"),
    ("rate_card_rules", "vendor_id"),
    ("invoices", "customer_id"),
    ("financial_adjustment_notes", "customer_id"),
    ("payments", "customer_id"),
    ("payables", "vendor_id"),
]

# (table, old_trigger_name, new_trigger_name, old_col, old_role)
_PARTY_ROLE_TRIGGERS = [
    ("billing_records", "trg_party_role_billing_records_customer_id_f157809a", "trg_party_role_billing_records_party_id", "customer_id", "CLIENT"),
    ("financial_snapshots", "trg_party_role_financial_snapshots_vendor_id_47eda31b", "trg_party_role_financial_snapshots_party_id", "vendor_id", "VENDOR"),
    ("rate_cards", "trg_party_role_rate_cards_customer_id_34a38d65", "trg_party_role_rate_cards_party_id", "customer_id", "CLIENT"),
    ("invoices", "trg_party_role_invoices_customer_id_7845b277", "trg_party_role_invoices_party_id", "customer_id", "CLIENT"),
    ("financial_adjustment_notes", "trg_party_role_financial_adjustment_not_customer_id_bced6be5", "trg_party_role_financial_adjustment_notes_party_id", "customer_id", "CLIENT"),
    ("payments", "trg_party_role_payments_customer_id_ee9674ed", "trg_party_role_payments_party_id", "customer_id", "CLIENT"),
    ("payables", "trg_party_role_payables_vendor_id_9161d94c", "trg_party_role_payables_party_id", "vendor_id", "VENDOR"),
]


def upgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    if is_pg:
        for table, old_trigger, new_trigger, _old_col, _old_role in _PARTY_ROLE_TRIGGERS:
            op.execute(f"DROP TRIGGER IF EXISTS {old_trigger} ON public.{table};")
            op.execute(f"DROP TRIGGER IF EXISTS {new_trigger} ON public.{table};")

    # Postgres automatically rewrites FK targets, index definitions, and CHECK
    # constraint expressions referencing the renamed column.
    for table, old_col in _COLUMN_RENAMES:
        op.alter_column(table, old_col, new_column_name="party_id")

    if is_pg:
        # Recreate all 7 party-role triggers pointing at party_id with 'PARTY'.
        for table, _old_trigger, new_trigger, _old_col, _old_role in _PARTY_ROLE_TRIGGERS:
            op.execute(
                f"""
                CREATE TRIGGER {new_trigger}
                BEFORE INSERT OR UPDATE OF party_id, organisation_id ON public.{table}
                FOR EACH ROW
                EXECUTE FUNCTION public.enforce_party_profile_role('party_id', 'PARTY', 'organisation_id');
                """
            )

        # Add missing billing_records.invoice_id single & composite tenant FKs.
        op.execute(
            """
            ALTER TABLE public.billing_records
                ADD CONSTRAINT fk_billing_records_invoice_id_invoices
                FOREIGN KEY (invoice_id) REFERENCES public.invoices (id) ON DELETE SET NULL;
            """
        )
        op.execute(
            """
            ALTER TABLE public.billing_records
                ADD CONSTRAINT fk_tenant_billing_records_invoice_id_org
                FOREIGN KEY (invoice_id, organisation_id) REFERENCES public.invoices (id, organisation_id)
                ON DELETE SET NULL (invoice_id);
            """
        )

        # Add missing financial_snapshots (booking_id, organisation_id) composite tenant FK.
        op.execute(
            """
            ALTER TABLE public.financial_snapshots
                ADD CONSTRAINT fk_tenant_financial_snapshots_booking_id_org
                FOREIGN KEY (booking_id, organisation_id) REFERENCES public.bookings (id, organisation_id)
                ON DELETE SET NULL (booking_id);
            """
        )


def downgrade() -> None:
    bind = op.get_bind()
    is_pg = bind.dialect.name == "postgresql"

    if is_pg:
        op.execute("ALTER TABLE public.financial_snapshots DROP CONSTRAINT IF EXISTS fk_tenant_financial_snapshots_booking_id_org;")
        op.execute("ALTER TABLE public.billing_records DROP CONSTRAINT IF EXISTS fk_tenant_billing_records_invoice_id_org;")
        op.execute("ALTER TABLE public.billing_records DROP CONSTRAINT IF EXISTS fk_billing_records_invoice_id_invoices;")

        for table, _old_trigger, new_trigger, _old_col, _old_role in _PARTY_ROLE_TRIGGERS:
            op.execute(f"DROP TRIGGER IF EXISTS {new_trigger} ON public.{table};")

    for table, old_col in reversed(_COLUMN_RENAMES):
        op.alter_column(table, "party_id", new_column_name=old_col)

    if is_pg:
        for table, old_trigger, _new_trigger, old_col, old_role in _PARTY_ROLE_TRIGGERS:
            op.execute(
                f"""
                CREATE TRIGGER {old_trigger}
                BEFORE INSERT OR UPDATE OF {old_col}, organisation_id ON public.{table}
                FOR EACH ROW
                EXECUTE FUNCTION public.enforce_party_profile_role('{old_col}', '{old_role}', 'organisation_id');
                """
            )
