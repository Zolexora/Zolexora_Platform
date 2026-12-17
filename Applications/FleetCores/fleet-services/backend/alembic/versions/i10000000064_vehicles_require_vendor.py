"""Require every vehicle to reference a vendor.

Delete the existing vendorless vehicle rows as requested, then enforce the
requirement in PostgreSQL and prevent vendor deletion from orphaning vehicles.
"""

from alembic import op
import sqlalchemy as sa


revision = "i10000000064"
down_revision = "i10000000063"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("DELETE FROM public.vehicles WHERE vendor_id IS NULL")
    op.drop_constraint("fk_vehicles_vendor_id_vendors", "vehicles", type_="foreignkey")
    op.create_foreign_key(
        "fk_vehicles_vendor_id_vendors",
        "vehicles",
        "vendors",
        ["vendor_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.alter_column("vehicles", "vendor_id", existing_type=sa.UUID(), nullable=False)


def downgrade() -> None:
    op.alter_column("vehicles", "vendor_id", existing_type=sa.UUID(), nullable=True)
    op.drop_constraint("fk_vehicles_vendor_id_vendors", "vehicles", type_="foreignkey")
    op.create_foreign_key(
        "fk_vehicles_vendor_id_vendors",
        "vehicles",
        "vendors",
        ["vendor_id"],
        ["id"],
        ondelete="SET NULL",
    )
