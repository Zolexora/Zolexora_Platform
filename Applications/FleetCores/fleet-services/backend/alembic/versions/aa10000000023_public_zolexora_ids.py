"""Add stable public Zolexora IDs to local partner and driver profiles."""

from alembic import op
import sqlalchemy as sa

revision = "aa10000000023"
down_revision = "h10000000039"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL app.bypass_rls = 'on'")
    for table in ("clients", "vendors", "drivers"):
        op.add_column(table, sa.Column("zolexora_id", sa.String(length=64), nullable=True))
        op.execute(
            f"CREATE UNIQUE INDEX IF NOT EXISTS uq_{table}_org_zolexora_id "
            f"ON {table} (organisation_id, zolexora_id) "
            "WHERE zolexora_id IS NOT NULL AND zolexora_id <> ''"
        )

    # Older connected client/vendor records stored their public handle in the
    # legacy column. Preserve that identity when it is available.
    op.execute(
        "UPDATE clients SET zolexora_id = zolexora_org_id "
        "WHERE is_zolexora_user = TRUE AND zolexora_id IS NULL AND zolexora_org_id IS NOT NULL"
    )
    op.execute(
        "UPDATE vendors SET zolexora_id = zolexora_org_id "
        "WHERE is_zolexora_user = TRUE AND zolexora_id IS NULL AND zolexora_org_id IS NOT NULL"
    )


def downgrade() -> None:
    for table in ("drivers", "vendors", "clients"):
        op.execute(f"DROP INDEX IF EXISTS uq_{table}_org_zolexora_id")
        op.drop_column(table, "zolexora_id")
