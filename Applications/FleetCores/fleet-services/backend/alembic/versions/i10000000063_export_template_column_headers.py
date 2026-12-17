"""Persist custom export column headers per template."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "i10000000063"
down_revision = "i10000000062"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "booking_export_templates",
        sa.Column(
            "column_headers",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        schema="public",
    )


def downgrade() -> None:
    op.drop_column("booking_export_templates", "column_headers", schema="public")
