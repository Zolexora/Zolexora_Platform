"""Allow role assignment history while enforcing one active role per member."""

from alembic import op
import sqlalchemy as sa


revision = "i10000000081"
down_revision = "i10000000080"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint("uq_active_role_assignment", "role_assignments", type_="unique")
    op.create_index(
        "uq_active_role_assignment",
        "role_assignments",
        ["organisation_id", "member_id"],
        unique=True,
        postgresql_where=sa.text("is_active IS TRUE"),
    )


def downgrade() -> None:
    op.drop_index("uq_active_role_assignment", table_name="role_assignments")
    op.create_unique_constraint(
        "uq_active_role_assignment",
        "role_assignments",
        ["organisation_id", "member_id"],
    )
