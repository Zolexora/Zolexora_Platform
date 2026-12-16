"""Grant runtime privileges and default privileges to NOBYPASSRLS fleetcores_app role when present.

Revision ID: i10000000059
Revises: i10000000058
Create Date: 2026-12-16
"""
from alembic import op

revision = "i10000000059"
down_revision = "i10000000058"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleetcores_app') THEN
                GRANT USAGE ON SCHEMA public TO fleetcores_app;
                GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fleetcores_app;
                GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO fleetcores_app;
                GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO fleetcores_app;
                ALTER DEFAULT PRIVILEGES IN SCHEMA public
                    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO fleetcores_app;
                ALTER DEFAULT PRIVILEGES IN SCHEMA public
                    GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO fleetcores_app;
            END IF;
        END $$;
        """
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute(
        """
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleetcores_app') THEN
                REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM fleetcores_app;
                REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM fleetcores_app;
                REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public FROM fleetcores_app;
            END IF;
        END $$;
        """
    )
