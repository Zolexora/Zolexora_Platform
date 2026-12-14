"""Ensure the standalone toll statement registry exists.

Revision ID: i10000000050
Revises: i10000000049
Create Date: 2026-12-14
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "i10000000050"
down_revision = "i10000000049"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return

    inspector = sa.inspect(op.get_bind())
    if not inspector.has_table("toll_statements", schema="public"):
        op.create_table(
            "toll_statements",
            sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
            sa.Column("organisation_id", postgresql.UUID(as_uuid=True), nullable=False),
            sa.Column("file_name", sa.String(length=255), nullable=False),
            sa.Column("content_type", sa.String(length=128), nullable=False),
            sa.Column("file_url", sa.String(length=1024), nullable=False),
            sa.Column("file_size_bytes", sa.Integer(), nullable=False),
            sa.Column("reconciliation_status", sa.String(length=32), server_default="PENDING", nullable=False),
            sa.Column("uploaded_by_user_id", postgresql.UUID(as_uuid=True), nullable=False),
            sa.Column("uploaded_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
            sa.ForeignKeyConstraint(["organisation_id"], ["public.organisations.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id", name="pk_toll_statements"),
            schema="public",
        )

    op.execute("CREATE INDEX IF NOT EXISTS ix_toll_statements_organisation_id ON public.toll_statements (organisation_id)")
    op.execute("CREATE INDEX IF NOT EXISTS ix_toll_statements_uploaded_at ON public.toll_statements (uploaded_at)")
    op.execute("CREATE INDEX IF NOT EXISTS ix_toll_statements_status ON public.toll_statements (reconciliation_status)")
    policy = "((SELECT public.is_app_bypass_rls()) OR organisation_id = (SELECT public.current_app_organisation_id()))"
    op.execute("ALTER TABLE public.toll_statements ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE public.toll_statements FORCE ROW LEVEL SECURITY;")
    op.execute("DROP POLICY IF EXISTS tenant_isolation_policy ON public.toll_statements;")
    op.execute(
        f"CREATE POLICY tenant_isolation_policy ON public.toll_statements "
        f"FOR ALL USING {policy} WITH CHECK {policy};"
    )


def downgrade() -> None:
    # This is a repair migration for a registry introduced by the preceding revision.
    # Keep the table in place when rolling back this repair revision.
    pass
