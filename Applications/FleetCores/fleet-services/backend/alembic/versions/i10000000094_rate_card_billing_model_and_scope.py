"""Add billing_model to rate_cards and booking-level billing support to billing_records.

Revision ID: i10000000094
Revises: i10000000093
Create Date: 2026-12-25

- rate_cards.billing_model: 'PER_DUTY' | 'PER_BOOKING' (no 'BOTH' option).
  Default 'PER_DUTY' preserves all existing contracts.
- billing_records: add booking_id (nullable, composite tenant FK to bookings),
  billing_scope ('DUTY' | 'BOOKING', default 'DUTY'), make duty_id nullable,
  enforce scope/FK presence CHECK, and replace uq_billing_duty with partial
  unique indexes per scope (uq_billing_duty, uq_billing_booking).
"""
from alembic import op

revision = "i10000000094"
down_revision = "i10000000093"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    # 1. rate_cards.billing_model ('PER_DUTY' | 'PER_BOOKING')
    op.execute(
        "ALTER TABLE public.rate_cards "
        "ADD COLUMN IF NOT EXISTS billing_model varchar(16) NOT NULL DEFAULT 'PER_DUTY'"
    )
    op.execute(
        "ALTER TABLE public.rate_cards "
        "DROP CONSTRAINT IF EXISTS ck_rate_cards_billing_model"
    )
    op.execute(
        "ALTER TABLE public.rate_cards "
        "ADD CONSTRAINT ck_rate_cards_billing_model "
        "CHECK (billing_model IN ('PER_DUTY', 'PER_BOOKING'))"
    )

    # 2. billing_records: booking_id + billing_scope + nullable duty_id
    op.execute(
        "ALTER TABLE public.billing_records "
        "ADD COLUMN IF NOT EXISTS booking_id uuid"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "ADD COLUMN IF NOT EXISTS billing_scope varchar(16) NOT NULL DEFAULT 'DUTY'"
    )
    op.execute(
        """
        UPDATE public.billing_records br
        SET booking_id = d.booking_id
        FROM public.booking_duties d
        WHERE d.id = br.duty_id AND br.booking_id IS NULL
        """
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "ALTER COLUMN duty_id DROP NOT NULL"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "DROP CONSTRAINT IF EXISTS ck_billing_records_scope"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "ADD CONSTRAINT ck_billing_records_scope "
        "CHECK (billing_scope IN ('DUTY', 'BOOKING'))"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "DROP CONSTRAINT IF EXISTS ck_billing_records_scope_target"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "ADD CONSTRAINT ck_billing_records_scope_target "
        "CHECK ((billing_scope = 'DUTY' AND duty_id IS NOT NULL) "
        "OR (billing_scope = 'BOOKING' AND booking_id IS NOT NULL))"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "DROP CONSTRAINT IF EXISTS fk_billing_records_booking_id_bookings"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "ADD CONSTRAINT fk_billing_records_booking_id_bookings "
        "FOREIGN KEY (booking_id) REFERENCES public.bookings(id) ON DELETE RESTRICT"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "DROP CONSTRAINT IF EXISTS fk_tenant_billing_records_booking_id_org"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "ADD CONSTRAINT fk_tenant_billing_records_booking_id_org "
        "FOREIGN KEY (booking_id, organisation_id) REFERENCES public.bookings(id, organisation_id) ON DELETE RESTRICT"
    )

    # 3. Replace uq_billing_duty unique constraint with partial unique indexes
    op.execute(
        "ALTER TABLE public.billing_records "
        "DROP CONSTRAINT IF EXISTS uq_billing_duty"
    )
    op.execute("DROP INDEX IF EXISTS public.uq_billing_duty")
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_duty "
        "ON public.billing_records (duty_id) "
        "WHERE billing_scope = 'DUTY' AND duty_id IS NOT NULL"
    )
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_booking "
        "ON public.billing_records (booking_id) "
        "WHERE billing_scope = 'BOOKING' AND booking_id IS NOT NULL"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_billing_records_booking_id "
        "ON public.billing_records (booking_id)"
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute("DROP INDEX IF EXISTS public.ix_billing_records_booking_id")
    op.execute("DROP INDEX IF EXISTS public.uq_billing_booking")
    op.execute("DROP INDEX IF EXISTS public.uq_billing_duty")
    op.execute(
        "ALTER TABLE public.billing_records "
        "ADD CONSTRAINT uq_billing_duty UNIQUE (duty_id)"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "DROP CONSTRAINT IF EXISTS fk_tenant_billing_records_booking_id_org"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "DROP CONSTRAINT IF EXISTS fk_billing_records_booking_id_bookings"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "DROP CONSTRAINT IF EXISTS ck_billing_records_scope_target"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "DROP CONSTRAINT IF EXISTS ck_billing_records_scope"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "ALTER COLUMN duty_id SET NOT NULL"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "DROP COLUMN IF EXISTS billing_scope"
    )
    op.execute(
        "ALTER TABLE public.billing_records "
        "DROP COLUMN IF EXISTS booking_id"
    )
    op.execute(
        "ALTER TABLE public.rate_cards "
        "DROP CONSTRAINT IF EXISTS ck_rate_cards_billing_model"
    )
    op.execute(
        "ALTER TABLE public.rate_cards "
        "DROP COLUMN IF EXISTS billing_model"
    )
