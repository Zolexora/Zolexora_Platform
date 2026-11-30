"""Add deterministic rate rule conflict resolution.

Revision ID: e10000000027
Revises: d10000000026
Create Date: 2026-11-30
"""
from alembic import op
import sqlalchemy as sa


revision = "e10000000027"
down_revision = "d10000000026"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "rate_card_rules",
        sa.Column("application_mode", sa.String(length=16), nullable=False, server_default="STACK"),
    )
    op.add_column("rate_card_rules", sa.Column("conflict_group", sa.String(length=64), nullable=True))
    op.add_column(
        "rate_card_rules",
        sa.Column("priority", sa.Integer(), nullable=False, server_default="0"),
    )
    op.create_check_constraint(
        "ck_rate_card_rules_application_mode",
        "rate_card_rules",
        "application_mode IN ('STACK', 'EXCLUSIVE')",
    )
    op.create_check_constraint(
        "ck_rate_card_rules_exclusive_group",
        "rate_card_rules",
        "application_mode = 'STACK' OR (conflict_group IS NOT NULL AND length(trim(conflict_group)) > 0)",
    )


def downgrade() -> None:
    op.drop_constraint("ck_rate_card_rules_exclusive_group", "rate_card_rules", type_="check")
    op.drop_constraint("ck_rate_card_rules_application_mode", "rate_card_rules", type_="check")
    op.drop_column("rate_card_rules", "priority")
    op.drop_column("rate_card_rules", "conflict_group")
    op.drop_column("rate_card_rules", "application_mode")
