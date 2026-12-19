"""Replace legacy email-style vendor codes with internal VND codes."""
from alembic import op

revision = "i10000000066"
down_revision = "i10000000065"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL app.bypass_rls = 'on'")
    op.execute(
        """
        UPDATE vendors
        SET vendor_code = 'VND-' || substring(vendor_code FROM 2 FOR 8)
        WHERE vendor_code ~* '^[vV][0-9]{8}@zolexora[.]com$'
        """
    )


def downgrade() -> None:
    op.execute("SET LOCAL app.bypass_rls = 'on'")
    op.execute(
        """
        UPDATE vendors
        SET vendor_code = 'v' || substring(vendor_code FROM 5 FOR 8) || '@zolexora.com'
        WHERE vendor_code ~ '^VND-[0-9]{8}$'
        """
    )
