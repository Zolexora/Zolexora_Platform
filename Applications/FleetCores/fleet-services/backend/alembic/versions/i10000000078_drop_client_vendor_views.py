"""Remove client/vendor compatibility views after direct Party-table adoption."""
from alembic import op

revision = "i10000000078"
down_revision = "i10000000077"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("DROP VIEW IF EXISTS public.clients")
    op.execute("DROP VIEW IF EXISTS public.vendors")
    op.execute("DROP FUNCTION IF EXISTS public.clients_view_write()")
    op.execute("DROP FUNCTION IF EXISTS public.vendors_view_write()")


def downgrade() -> None:
    raise RuntimeError("Client/vendor views were removed; restore them from Party tables before downgrading")
