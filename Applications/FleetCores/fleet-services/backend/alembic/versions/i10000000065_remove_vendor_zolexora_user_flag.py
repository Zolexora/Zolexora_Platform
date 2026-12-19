"""Remove connected Zolexora user fields from vendors."""
from alembic import op
import sqlalchemy as sa

revision = "i10000000065"
down_revision = "i10000000064"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_column("vendors", "zolexora_org_id")
    op.drop_column("vendors", "is_zolexora_user")


def downgrade() -> None:
    op.add_column(
        "vendors",
        sa.Column(
            "is_zolexora_user",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
    )
    op.add_column(
        "vendors",
        sa.Column("zolexora_org_id", sa.String(length=64), nullable=True),
    )
