"""Clean driver indexes, audit PII, and preserve vendor links."""
from alembic import op

revision = "i10000000069"
down_revision = "i10000000068"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL app.bypass_rls = 'on'")

    # The original unique constraints already enforce both rules.
    op.execute("DROP INDEX IF EXISTS public.uq_drivers_org_phone")
    op.execute("DROP INDEX IF EXISTS public.uq_drivers_org_license")

    # Preserve driver/vendor associations if a hard delete is attempted.
    op.drop_constraint("fk_drivers_vendor_id_vendors", "drivers", type_="foreignkey")
    op.create_foreign_key(
        "fk_drivers_vendor_id_vendors",
        "drivers",
        "vendors",
        ["vendor_id"],
        ["id"],
        ondelete="RESTRICT",
    )

    # Remove sensitive values written by the old driver audit implementation.
    op.execute(
        """
        UPDATE public.audit_logs
        SET metadata = metadata - 'driver_name' - 'license'
        WHERE entity_type = 'driver'
          AND metadata ?| ARRAY['driver_name', 'license']
        """
    )


def downgrade() -> None:
    op.execute("SET LOCAL app.bypass_rls = 'on'")
    op.drop_constraint("fk_drivers_vendor_id_vendors", "drivers", type_="foreignkey")
    op.create_foreign_key(
        "fk_drivers_vendor_id_vendors",
        "drivers",
        "vendors",
        ["vendor_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_drivers_org_phone
        ON public.drivers (organisation_id, phone)
        WHERE phone IS NOT NULL AND phone <> ''
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_drivers_org_license
        ON public.drivers (organisation_id, license_number)
        WHERE license_number IS NOT NULL AND license_number <> ''
        """
    )
