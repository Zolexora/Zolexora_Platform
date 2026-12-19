"""Rename the CLIENT workspace type to SERVICE_RECIPIENT."""
from alembic import op


revision = "i10000000074"
down_revision = "i10000000073"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TYPE workspace_type RENAME VALUE 'CLIENT' TO 'SERVICE_RECIPIENT'")


def downgrade() -> None:
    op.execute("ALTER TYPE workspace_type RENAME VALUE 'SERVICE_RECIPIENT' TO 'CLIENT'")
