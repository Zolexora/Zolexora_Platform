"""Add independent billing_model to rate_card_rules for Sub ratecards.

Revision ID: i10000000095
Revises: i10000000094
Create Date: 2026-12-25

Allows each Sub ratecard schedule on a RateCardVersion to specify its own
billing_model ('PER_DUTY' | 'PER_BOOKING'), independent of the parent RateCard.
"""
from alembic import op

revision = "i10000000095"
down_revision = "i10000000094"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute(
        "ALTER TABLE public.rate_card_rules "
        "ADD COLUMN IF NOT EXISTS billing_model varchar(16) NOT NULL DEFAULT 'PER_DUTY'"
    )
    op.execute(
        """
        UPDATE public.rate_card_rules r
        SET billing_model = rc.billing_model
        FROM public.rate_card_versions v
        JOIN public.rate_cards rc ON rc.id = v.rate_card_id
        WHERE v.id = r.rate_card_version_id
        """
    )
    op.execute(
        "ALTER TABLE public.rate_card_rules "
        "DROP CONSTRAINT IF EXISTS ck_rate_card_rules_billing_model"
    )
    op.execute(
        "ALTER TABLE public.rate_card_rules "
        "ADD CONSTRAINT ck_rate_card_rules_billing_model "
        "CHECK (billing_model IN ('PER_DUTY', 'PER_BOOKING'))"
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute(
        "ALTER TABLE public.rate_card_rules "
        "DROP CONSTRAINT IF EXISTS ck_rate_card_rules_billing_model"
    )
    op.execute(
        "ALTER TABLE public.rate_card_rules "
        "DROP COLUMN IF EXISTS billing_model"
    )
