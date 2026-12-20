"""Constrain tenant quota values to supported tiers and positive limits."""
from alembic import op


revision = "i10000000084"
down_revision = "i10000000083"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_check_constraint(
        "ck_tenant_quotas_tier",
        "tenant_quotas",
        "tier IN ('FREE', 'STANDARD', 'PRO', 'ENTERPRISE')",
    )
    op.create_check_constraint(
        "ck_tenant_quotas_positive_limits",
        "tenant_quotas",
        "max_members >= 1 AND max_vehicles >= 1 AND max_duties_per_month >= 1",
    )


def downgrade() -> None:
    op.drop_constraint("ck_tenant_quotas_positive_limits", "tenant_quotas", type_="check")
    op.drop_constraint("ck_tenant_quotas_tier", "tenant_quotas", type_="check")
