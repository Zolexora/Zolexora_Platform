"""Create booking_field_schemas table and add vendor_id, schema_name, custom_fields to bookings & booking_requests.

Revision ID: b10000000024
Revises: a10000000023
Create Date: 2026-11-29
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "b10000000024"
down_revision = "a10000000023"
branch_labels = None
depends_on = None

_RLS_POLICY = "(is_app_bypass_rls() OR organisation_id = current_app_organisation_id())"


def upgrade() -> None:
    op.create_table(
        "booking_field_schemas",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column(
            "organisation_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("organisations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("schema_scope", sa.String(length=32), nullable=False),
        sa.Column("partner_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("schema_name", sa.String(length=120), nullable=False),
        sa.Column("preset_type", sa.String(length=32), nullable=False, server_default="CUSTOM"),
        sa.Column("standard_fields", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("custom_fields", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint(
            "schema_scope IN ('ORG_SELF', 'PARTNER_CLIENT', 'PARTNER_VENDOR')",
            name="chk_booking_field_schemas_scope",
        ),
        sa.CheckConstraint(
            "preset_type IN ('PASSENGER_STANDARD', 'CARGO_STANDARD', 'CUSTOM')",
            name="chk_booking_field_schemas_preset",
        ),
        sa.UniqueConstraint(
            "organisation_id",
            "schema_scope",
            "partner_id",
            name="uq_booking_field_schemas_org_scope_partner",
        ),
        sa.UniqueConstraint(
            "organisation_id",
            "schema_name",
            name="uq_booking_field_schemas_org_name",
        ),
    )
    op.create_index("ix_booking_field_schemas_organisation_id", "booking_field_schemas", ["organisation_id"])
    op.create_index("ix_booking_field_schemas_partner_id", "booking_field_schemas", ["partner_id"])

    op.execute("ALTER TABLE booking_field_schemas ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE booking_field_schemas FORCE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY tenant_isolation_policy ON booking_field_schemas "
        f"AS PERMISSIVE FOR ALL TO PUBLIC USING ({_RLS_POLICY}) WITH CHECK ({_RLS_POLICY})"
    )

    for tbl in ("booking_requests", "bookings"):
        op.add_column(
            tbl,
            sa.Column(
                "vendor_id",
                postgresql.UUID(as_uuid=True),
                sa.ForeignKey("vendors.id", ondelete="RESTRICT"),
                nullable=True,
            ),
        )
        op.add_column(tbl, sa.Column("schema_name", sa.String(length=120), nullable=True))
        op.add_column(
            tbl,
            sa.Column(
                "custom_fields",
                postgresql.JSONB(astext_type=sa.Text()),
                nullable=False,
                server_default=sa.text("'{}'::jsonb"),
            ),
        )
        op.create_index(f"ix_{tbl}_vendor_id", tbl, ["vendor_id"])


def downgrade() -> None:
    for tbl in ("bookings", "booking_requests"):
        op.drop_index(f"ix_{tbl}_vendor_id", table_name=tbl)
        op.drop_column(tbl, "custom_fields")
        op.drop_column(tbl, "schema_name")
        op.drop_column(tbl, "vendor_id")

    op.execute("DROP POLICY IF EXISTS tenant_isolation_policy ON booking_field_schemas")
    op.execute("ALTER TABLE booking_field_schemas NO FORCE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE booking_field_schemas DISABLE ROW LEVEL SECURITY")
    op.drop_index("ix_booking_field_schemas_partner_id", table_name="booking_field_schemas")
    op.drop_index("ix_booking_field_schemas_organisation_id", table_name="booking_field_schemas")
    op.drop_table("booking_field_schemas")
