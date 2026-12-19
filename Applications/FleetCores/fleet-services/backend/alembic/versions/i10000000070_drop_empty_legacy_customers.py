"""Drop the unused legacy customers table after migrating to clients."""
from alembic import op
import sqlalchemy as sa

revision = "i10000000070"
down_revision = "i10000000069"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL app.bypass_rls = 'on'")
    op.execute(
        """
        DO $$
        BEGIN
            IF to_regclass('public.customers') IS NULL THEN
                RETURN;
            END IF;
            IF EXISTS (SELECT 1 FROM public.customers) THEN
                RAISE EXCEPTION
                    'Cannot drop legacy customers: rows remain; migrate them to clients first';
            END IF;
            IF EXISTS (
                SELECT 1
                FROM pg_constraint
                WHERE contype = 'f'
                  AND confrelid = 'public.customers'::regclass
            ) THEN
                RAISE EXCEPTION
                    'Cannot drop legacy customers: foreign keys still reference it';
            END IF;
        END
        $$;
        """
    )
    op.drop_table("customers", if_exists=True)


def downgrade() -> None:
    op.create_table(
        "customers",
        sa.Column("id", sa.UUID(), nullable=False),
        sa.Column("organisation_id", sa.UUID(), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("contact_person", sa.String(length=120), nullable=True),
        sa.Column("email", sa.String(length=160), nullable=True),
        sa.Column("phone", sa.String(length=32), nullable=True),
        sa.Column("billing_address", sa.Text(), nullable=True),
        sa.Column("gstin", sa.String(length=15), nullable=True),
        sa.Column("pan", sa.String(length=10), nullable=True),
        sa.Column("payment_terms_days", sa.Integer(), nullable=False),
        sa.Column("credit_limit", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("status", sa.Enum("ACTIVE", "INACTIVE", name="customer_status", create_type=False), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("length(trim(name)) between 2 and 160", name="ck_customers_ck_customer_name_len"),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["organisations.id"],
            name="fk_customers_organisation_id_organisations", ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_customers"),
    )
    op.create_index("ix_customers_organisation_id", "customers", ["organisation_id"], unique=False)
