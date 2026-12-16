"""Persist per-service export exclusions."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "i10000000062"
down_revision = "i10000000061"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "organisation_services",
        sa.Column(
            "export_excluded_columns",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        schema="public",
    )


def downgrade() -> None:
    op.drop_column("organisation_services", "export_excluded_columns", schema="public")
