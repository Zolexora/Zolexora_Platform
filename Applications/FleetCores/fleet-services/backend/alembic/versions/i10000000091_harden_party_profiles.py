"""Harden party_profiles constraints, indexes, credit_limit precision, and settlement trigger.

Revision ID: i10000000091
Revises: i10000000090
Create Date: 2026-12-25

- Enforce at most one self-party per organisation (uq_party_profiles_self_org)
  and require self-party id == organisation_id (ck_party_profiles_self_matches_org).
- Tighten credit_limit from unbounded numeric to numeric(12, 2) and add
  non-negative checks on credit_limit and payment_terms_days.
- Make uq_party_profiles_client_code and uq_party_profiles_vendor_code
  trimmed and case-insensitive (matching gstin, pan, and zolexora_id).
- Add missing enforce_party_profile_role('party_id', 'PARTY', 'organisation_id')
  trigger on party_settlement_statements.
"""
from alembic import op

revision = "i10000000091"
down_revision = "i10000000090"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    # 1. Self-party uniqueness & identity invariant
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_party_profiles_self_org
        ON public.party_profiles (organisation_id)
        WHERE is_self;
        """
    )
    op.execute(
        """
        ALTER TABLE public.party_profiles
            DROP CONSTRAINT IF EXISTS ck_party_profiles_self_matches_org,
            ADD CONSTRAINT ck_party_profiles_self_matches_org
                CHECK (NOT is_self OR id = organisation_id);
        """
    )

    # 2. Financial precision & non-negative checks
    op.execute(
        """
        ALTER TABLE public.party_profiles
            ALTER COLUMN credit_limit TYPE numeric(12, 2) USING credit_limit::numeric(12, 2),
            DROP CONSTRAINT IF EXISTS ck_party_profiles_credit_limit_non_neg,
            ADD CONSTRAINT ck_party_profiles_credit_limit_non_neg
                CHECK (credit_limit IS NULL OR credit_limit >= 0),
            DROP CONSTRAINT IF EXISTS ck_party_profiles_payment_terms_non_neg,
            ADD CONSTRAINT ck_party_profiles_payment_terms_non_neg
                CHECK (payment_terms_days IS NULL OR payment_terms_days >= 0);
        """
    )

    # 3. Trimmed, case-insensitive unique indexes for client_code / vendor_code
    op.execute("DROP INDEX IF EXISTS public.uq_party_profiles_client_code;")
    op.execute(
        """
        CREATE UNIQUE INDEX uq_party_profiles_client_code
        ON public.party_profiles (organisation_id, upper(btrim(client_code)))
        WHERE is_client AND client_code IS NOT NULL AND btrim(client_code) <> '';
        """
    )
    op.execute("DROP INDEX IF EXISTS public.uq_party_profiles_vendor_code;")
    op.execute(
        """
        CREATE UNIQUE INDEX uq_party_profiles_vendor_code
        ON public.party_profiles (organisation_id, upper(btrim(vendor_code)))
        WHERE is_vendor AND vendor_code IS NOT NULL AND btrim(vendor_code) <> '';
        """
    )

    # 4. Missing party-role trigger on party_settlement_statements
    op.execute("DROP TRIGGER IF EXISTS trg_party_role_party_settlement_statements_party_id ON public.party_settlement_statements;")
    op.execute(
        """
        CREATE TRIGGER trg_party_role_party_settlement_statements_party_id
        BEFORE INSERT OR UPDATE OF party_id, organisation_id ON public.party_settlement_statements
        FOR EACH ROW
        EXECUTE FUNCTION public.enforce_party_profile_role('party_id', 'PARTY', 'organisation_id');
        """
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute("DROP TRIGGER IF EXISTS trg_party_role_party_settlement_statements_party_id ON public.party_settlement_statements;")

    op.execute("DROP INDEX IF EXISTS public.uq_party_profiles_vendor_code;")
    op.execute(
        """
        CREATE UNIQUE INDEX uq_party_profiles_vendor_code
        ON public.party_profiles (organisation_id, vendor_code)
        WHERE is_vendor AND vendor_code IS NOT NULL;
        """
    )
    op.execute("DROP INDEX IF EXISTS public.uq_party_profiles_client_code;")
    op.execute(
        """
        CREATE UNIQUE INDEX uq_party_profiles_client_code
        ON public.party_profiles (organisation_id, client_code)
        WHERE is_client AND client_code IS NOT NULL;
        """
    )

    op.execute(
        """
        ALTER TABLE public.party_profiles
            DROP CONSTRAINT IF EXISTS ck_party_profiles_payment_terms_non_neg,
            DROP CONSTRAINT IF EXISTS ck_party_profiles_credit_limit_non_neg,
            ALTER COLUMN credit_limit TYPE numeric,
            DROP CONSTRAINT IF EXISTS ck_party_profiles_self_matches_org;
        """
    )
    op.execute("DROP INDEX IF EXISTS public.uq_party_profiles_self_org;")
