"""Index pending payment reconciliation lookups.

Revision ID: i10000000040
Revises: ab10000000024
Create Date: 2026-12-04
"""
from alembic import op


revision = "i10000000040"
down_revision = "ab10000000024"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_payments_org_provider_reconciled "
        "ON public.payments (organisation_id, provider_transaction_id, reconciled_at);"
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("DROP INDEX IF EXISTS public.ix_payments_org_provider_reconciled;")
