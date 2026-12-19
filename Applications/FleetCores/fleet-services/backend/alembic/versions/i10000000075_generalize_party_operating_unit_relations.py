"""Generalize client locations and OU links to shared Party records."""
from alembic import op


revision = "i10000000075"
down_revision = "i10000000074"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Change the client-role foreign keys to the shared Party identity before
    # renaming the tables. This preserves rows and all operating-unit links.
    op.drop_constraint("fk_client_location_client_org", "client_locations", type_="foreignkey")
    op.drop_constraint("fk_client_ou_client_org", "client_operating_units", type_="foreignkey")
    op.drop_constraint("fk_history_client_location_org", "client_location_ou_history", type_="foreignkey")
    op.drop_constraint("uq_client_ou", "client_operating_units", type_="unique")

    op.alter_column("client_locations", "client_id", new_column_name="party_id")
    op.alter_column("client_operating_units", "client_id", new_column_name="party_id")
    op.alter_column("client_location_ou_history", "client_location_id", new_column_name="party_location_id")

    op.rename_table("client_locations", "party_locations")
    op.rename_table("client_operating_units", "party_operating_units")
    op.rename_table("client_location_ou_history", "operating_units_history")

    op.create_foreign_key(
        "fk_party_location_party_org", "party_locations", "parties",
        ["party_id", "organisation_id"], ["id", "organisation_id"], ondelete="CASCADE",
    )
    op.create_foreign_key(
        "fk_party_ou_party_org", "party_operating_units", "parties",
        ["party_id", "organisation_id"], ["id", "organisation_id"], ondelete="CASCADE",
    )
    op.create_foreign_key(
        "fk_operating_units_history_party_location_org", "operating_units_history", "party_locations",
        ["party_location_id", "organisation_id"], ["id", "organisation_id"], ondelete="CASCADE",
    )
    op.create_unique_constraint("uq_party_ou", "party_operating_units", ["party_id", "operating_unit_id"])
    op.execute('ALTER TABLE public.party_locations RENAME CONSTRAINT "uq_client_location_id_organisation_id" TO "uq_party_location_id_organisation_id"')

    # Keep index names aligned with their generalized table and column names.
    for old, new in (
        ("ix_client_locations_client_id", "ix_party_locations_party_id"),
        ("ix_client_locations_organisation_id", "ix_party_locations_organisation_id"),
        ("ix_client_locations_operating_unit_id", "ix_party_locations_operating_unit_id"),
        ("ix_client_operating_units_client_id", "ix_party_operating_units_party_id"),
        ("ix_client_operating_units_operating_unit_id", "ix_party_operating_units_operating_unit_id"),
        ("ix_client_operating_units_organisation_id", "ix_party_operating_units_organisation_id"),
        ("ix_client_location_ou_history_client_location_id", "ix_operating_units_history_party_location_id"),
        ("ix_client_location_ou_history_organisation_id", "ix_operating_units_history_organisation_id"),
    ):
        op.execute(f'ALTER INDEX IF EXISTS public."{old}" RENAME TO "{new}"')


def downgrade() -> None:
    op.execute('ALTER TABLE public.party_locations RENAME CONSTRAINT "uq_party_location_id_organisation_id" TO "uq_client_location_id_organisation_id"')
    op.drop_constraint("uq_party_ou", "party_operating_units", type_="unique")
    op.drop_constraint("fk_operating_units_history_party_location_org", "operating_units_history", type_="foreignkey")
    op.drop_constraint("fk_party_ou_party_org", "party_operating_units", type_="foreignkey")
    op.drop_constraint("fk_party_location_party_org", "party_locations", type_="foreignkey")

    op.alter_column("operating_units_history", "party_location_id", new_column_name="client_location_id")
    op.alter_column("party_operating_units", "party_id", new_column_name="client_id")
    op.alter_column("party_locations", "party_id", new_column_name="client_id")
    op.rename_table("operating_units_history", "client_location_ou_history")
    op.rename_table("party_operating_units", "client_operating_units")
    op.rename_table("party_locations", "client_locations")

    op.create_foreign_key("fk_client_location_client_org", "client_locations", "client_party_profiles", ["client_id", "organisation_id"], ["id", "organisation_id"], ondelete="CASCADE")
    op.create_foreign_key("fk_client_ou_client_org", "client_operating_units", "client_party_profiles", ["client_id", "organisation_id"], ["id", "organisation_id"], ondelete="CASCADE")
    op.create_foreign_key("fk_history_client_location_org", "client_location_ou_history", "client_locations", ["client_location_id", "organisation_id"], ["id", "organisation_id"], ondelete="CASCADE")
    op.create_unique_constraint("uq_client_ou", "client_operating_units", ["client_id", "operating_unit_id"])

