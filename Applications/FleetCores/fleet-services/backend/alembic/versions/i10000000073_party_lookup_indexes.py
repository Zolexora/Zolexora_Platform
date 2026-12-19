"""Add lookup indexes for shared Party and role profile tables."""
from alembic import op


revision = "i10000000073"
down_revision = "i10000000072"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Keep the common CRM list and identity lookups indexed after the table split.
    op.execute("CREATE INDEX ix_parties_org_lower_email ON public.parties (organisation_id, lower(email)) WHERE email IS NOT NULL")
    op.execute("CREATE INDEX ix_parties_org_lower_name ON public.parties (organisation_id, lower(name))")
    op.execute("CREATE INDEX ix_client_profiles_org_status_created ON public.client_party_profiles (organisation_id, status, created_at DESC)")
    op.execute("CREATE INDEX ix_vendor_profiles_org_status_created ON public.vendor_party_profiles (organisation_id, status, created_at DESC)")
    # The unique partial index already supports this prefix lookup.
    op.execute("DROP INDEX IF EXISTS public.ix_vendor_party_profiles_vendor_code")


def downgrade() -> None:
    op.execute("CREATE INDEX ix_vendor_party_profiles_vendor_code ON public.vendor_party_profiles (organisation_id, vendor_code)")
    op.execute("DROP INDEX IF EXISTS public.ix_vendor_profiles_org_status_created")
    op.execute("DROP INDEX IF EXISTS public.ix_client_profiles_org_status_created")
    op.execute("DROP INDEX IF EXISTS public.ix_parties_org_lower_name")
    op.execute("DROP INDEX IF EXISTS public.ix_parties_org_lower_email")
