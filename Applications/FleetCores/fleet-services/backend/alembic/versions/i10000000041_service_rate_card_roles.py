"""Add rate_card_roles JSONB column to organisation_services.

Revision ID: i10000000041
Revises: i10000000040
Create Date: 2026-12-09
"""
from alembic import op


revision = "i10000000041"
down_revision = "i10000000040"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute(
        "ALTER TABLE public.organisation_services "
        "ADD COLUMN IF NOT EXISTS rate_card_roles JSONB NOT NULL DEFAULT '{}'::jsonb;"
    )


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute(
        "ALTER TABLE public.organisation_services "
        "DROP COLUMN IF EXISTS rate_card_roles;"
    )
