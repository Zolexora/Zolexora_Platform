"""Add service trip-completion fields and persisted trip completion data."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "i10000000061"
down_revision = "i10000000060"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "organisation_services",
        sa.Column("completion_fields", postgresql.JSONB(astext_type=sa.Text()), server_default=sa.text("'[]'::jsonb"), nullable=False),
        schema="public",
    )
    op.add_column(
        "trips",
        sa.Column("completion_data", postgresql.JSONB(astext_type=sa.Text()), server_default=sa.text("'{}'::jsonb"), nullable=False),
        schema="public",
    )
    op.add_column(
        "trips",
        sa.Column("completion_fields", postgresql.JSONB(astext_type=sa.Text()), server_default=sa.text("'[]'::jsonb"), nullable=False),
        schema="public",
    )


def downgrade() -> None:
    op.drop_column("trips", "completion_fields", schema="public")
    op.drop_column("trips", "completion_data", schema="public")
    op.drop_column("organisation_services", "completion_fields", schema="public")
