"""Store service-level rules for built-in booking fields.

Revision ID: g10000000032
Revises: g10000000031
Create Date: 2026-12-01
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "g10000000032"
down_revision = "g10000000031"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "organisation_services",
        sa.Column(
            "standard_fields",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
    )


def downgrade() -> None:
    op.drop_column("organisation_services", "standard_fields")
