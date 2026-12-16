"""Drop leftover toll_statements column from public.duties if present.

Revision ID: i10000000054
Revises: i10000000053
Create Date: 2026-12-16
"""
from alembic import op


revision = "i10000000054"
down_revision = "i10000000053"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("ALTER TABLE public.duties DROP COLUMN IF EXISTS toll_statements")


def downgrade() -> None:
    # Cleanup of a pre-rewrite legacy column on duties; do not re-introduce it.
    pass
