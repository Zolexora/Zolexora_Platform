"""Drop the custom vehicle type field."""
from alembic import op
import sqlalchemy as sa

revision = "i10000000068"
down_revision = "i10000000067"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL app.bypass_rls = 'on'")
    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (
                SELECT 1 FROM public.vehicles
                WHERE custom_vehicle_type IS NOT NULL
                  AND btrim(custom_vehicle_type) <> ''
            ) THEN
                RAISE EXCEPTION
                    'Cannot drop custom_vehicle_type: vehicle rows still contain custom labels';
            END IF;
        END
        $$;
        """
    )
    op.drop_column("vehicles", "custom_vehicle_type")


def downgrade() -> None:
    op.add_column("vehicles", sa.Column("custom_vehicle_type", sa.String(length=64), nullable=True))
