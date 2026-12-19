"""Allocate collision-free trip numbers with tenant-scoped sequences."""

from alembic import op
import sqlalchemy as sa


revision = "i10000000080"
down_revision = "i10000000079"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "trip_sequences",
        sa.Column("organisation_id", sa.Uuid(), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False),
        sa.Column("last_seq", sa.Integer(), nullable=False, server_default=sa.text("0")),
        sa.ForeignKeyConstraint(
            ["organisation_id"], ["organisations.id"],
            name="fk_trip_sequences_organisation_id_organisations", ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("organisation_id", "year", name="pk_trip_sequences"),
    )
    if op.get_bind().dialect.name == "postgresql":
        policy = "((SELECT public.is_app_bypass_rls()) OR organisation_id = (SELECT public.current_app_organisation_id()))"
        op.execute("ALTER TABLE public.trip_sequences ENABLE ROW LEVEL SECURITY;")
        op.execute("ALTER TABLE public.trip_sequences FORCE ROW LEVEL SECURITY;")
        op.execute(
            "CREATE POLICY tenant_isolation_policy ON public.trip_sequences "
            f"FOR ALL USING {policy} WITH CHECK {policy};"
        )


def downgrade() -> None:
    op.drop_table("trip_sequences")
