"""Allow Fleet driver profiles to be created before license capture."""

from alembic import op

revision = "ab10000000024"
down_revision = "aa10000000023"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.alter_column("drivers", "license_number", nullable=True)


def downgrade() -> None:
    # Existing NULL records cannot be made NOT NULL without a real license.
    # Refuse the downgrade rather than inventing placeholder identity data.
    op.execute(
        """
        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM drivers WHERE license_number IS NULL) THEN
            RAISE EXCEPTION 'Cannot restore required driver licenses while NULL profiles exist';
          END IF;
        END $$;
        """
    )
    op.alter_column("drivers", "license_number", nullable=False)
