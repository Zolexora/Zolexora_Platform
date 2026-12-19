"""Restrict settlement statements to vendors."""
from alembic import op
import sqlalchemy as sa

revision = "i10000000067"
down_revision = "i10000000066"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL app.bypass_rls = 'on'")
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (
                SELECT 1
                FROM public.vendor_settlement_statements
                WHERE driver_id IS NOT NULL
            ) THEN
                RAISE EXCEPTION
                    'Vendor-only settlement migration blocked: driver settlement statements must be archived or resolved first';
            END IF;
        END
        $$;
        """
    )
    op.alter_column("vendor_settlement_statements", "vendor_id", existing_type=sa.UUID(), nullable=False)
    op.drop_constraint(
        "fk_vendor_settlement_statements_driver_id_drivers",
        "vendor_settlement_statements",
        type_="foreignkey",
    )
    op.drop_index("ix_vendor_settlement_statements_driver_id", table_name="vendor_settlement_statements")
    op.drop_column("vendor_settlement_statements", "driver_id")


def downgrade() -> None:
    op.add_column(
        "vendor_settlement_statements",
        sa.Column("driver_id", sa.UUID(), nullable=True),
    )
    op.create_foreign_key(
        "fk_vendor_settlement_statements_driver_id_drivers",
        "vendor_settlement_statements",
        "drivers",
        ["driver_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index(
        "ix_vendor_settlement_statements_driver_id",
        "vendor_settlement_statements",
        ["driver_id"],
        unique=False,
    )
    op.alter_column("vendor_settlement_statements", "vendor_id", existing_type=sa.UUID(), nullable=True)
