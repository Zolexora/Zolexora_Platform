"""paired customer and vendor rate schedules

Revision ID: c10000000025
Revises: b10000000024
Create Date: 2026-11-30
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "c10000000025"
down_revision: Union[str, Sequence[str], None] = "b10000000024"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("rate_cards", sa.Column("currency", sa.String(length=3), nullable=False, server_default="INR"))

    op.add_column("rate_card_rules", sa.Column("side", sa.String(length=16), nullable=False, server_default="CUSTOMER"))
    op.add_column("rate_card_rules", sa.Column("vendor_id", sa.UUID(), nullable=True))
    op.create_foreign_key(
        "fk_rate_card_rules_vendor_id_vendors", "rate_card_rules", "vendors", ["vendor_id"], ["id"], ondelete="RESTRICT"
    )
    op.create_check_constraint(
        "ck_rate_card_rules_side", "rate_card_rules", "side IN ('CUSTOMER', 'VENDOR')"
    )
    op.create_check_constraint(
        "ck_rate_card_rules_side_vendor", "rate_card_rules",
        "(side = 'CUSTOMER' AND vendor_id IS NULL) OR (side = 'VENDOR' AND vendor_id IS NOT NULL)",
    )
    op.create_index(
        "ix_rate_card_rules_version_side_vendor", "rate_card_rules",
        ["rate_card_version_id", "side", "vendor_id"], unique=False,
    )

    op.add_column("financial_snapshots", sa.Column("side", sa.String(length=16), nullable=False, server_default="CUSTOMER"))
    op.add_column("financial_snapshots", sa.Column("pricing_run_id", sa.UUID(), nullable=True))
    op.add_column("financial_snapshots", sa.Column("vendor_id", sa.UUID(), nullable=True))
    op.create_foreign_key(
        "fk_financial_snapshots_vendor_id_vendors", "financial_snapshots", "vendors", ["vendor_id"], ["id"], ondelete="RESTRICT"
    )
    op.create_check_constraint(
        "ck_financial_snapshots_side", "financial_snapshots", "side IN ('CUSTOMER', 'VENDOR')"
    )
    op.create_check_constraint(
        "ck_financial_snapshots_side_vendor", "financial_snapshots",
        "(side = 'CUSTOMER' AND vendor_id IS NULL) OR (side = 'VENDOR' AND vendor_id IS NOT NULL)",
    )
    op.create_index("ix_financial_snapshots_vendor_id", "financial_snapshots", ["vendor_id"], unique=False)
    op.create_index("ix_financial_snapshots_pricing_run_id", "financial_snapshots", ["pricing_run_id"], unique=False)

    op.add_column("payables", sa.Column("financial_snapshot_id", sa.UUID(), nullable=True))
    op.create_foreign_key(
        "fk_payables_financial_snapshot_id_financial_snapshots", "payables", "financial_snapshots",
        ["financial_snapshot_id"], ["id"], ondelete="RESTRICT",
    )
    op.create_index("uq_payables_financial_snapshot_id", "payables", ["financial_snapshot_id"], unique=True)


def downgrade() -> None:
    op.drop_index("uq_payables_financial_snapshot_id", table_name="payables")
    op.drop_constraint("fk_payables_financial_snapshot_id_financial_snapshots", "payables", type_="foreignkey")
    op.drop_column("payables", "financial_snapshot_id")

    op.drop_index("ix_financial_snapshots_vendor_id", table_name="financial_snapshots")
    op.drop_index("ix_financial_snapshots_pricing_run_id", table_name="financial_snapshots")
    op.drop_constraint("ck_financial_snapshots_side_vendor", "financial_snapshots", type_="check")
    op.drop_constraint("ck_financial_snapshots_side", "financial_snapshots", type_="check")
    op.drop_constraint("fk_financial_snapshots_vendor_id_vendors", "financial_snapshots", type_="foreignkey")
    op.drop_column("financial_snapshots", "vendor_id")
    op.drop_column("financial_snapshots", "pricing_run_id")
    op.drop_column("financial_snapshots", "side")

    op.drop_index("ix_rate_card_rules_version_side_vendor", table_name="rate_card_rules")
    op.drop_constraint("ck_rate_card_rules_side_vendor", "rate_card_rules", type_="check")
    op.drop_constraint("ck_rate_card_rules_side", "rate_card_rules", type_="check")
    op.drop_constraint("fk_rate_card_rules_vendor_id_vendors", "rate_card_rules", type_="foreignkey")
    op.drop_column("rate_card_rules", "vendor_id")
    op.drop_column("rate_card_rules", "side")
    op.drop_column("rate_cards", "currency")
