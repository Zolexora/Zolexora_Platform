"""Remove client-only names and status types from shared Party relations."""
from alembic import op


revision = "i10000000076"
down_revision = "i10000000075"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE public.party_locations ALTER COLUMN status TYPE varchar(20) USING status::text")
    for table, old, new in (
        ("party_locations", "pk_client_locations", "pk_party_locations"),
        ("party_locations", "fk_client_locations_organisation_id_organisations", "fk_party_locations_organisation_id_organisations"),
        ("party_locations", "fk_client_location_ou_org", "fk_party_location_ou_org"),
        ("party_operating_units", "pk_client_operating_units", "pk_party_operating_units"),
        ("party_operating_units", "fk_client_operating_units_organisation_id_organisations", "fk_party_operating_units_organisation_id_organisations"),
        ("party_operating_units", "fk_client_ou_ou_org", "fk_party_ou_ou_org"),
        ("operating_units_history", "pk_client_location_ou_history", "pk_operating_units_history"),
        ("operating_units_history", "fk_client_location_ou_history_organisation_id_organisations", "fk_operating_units_history_organisation_id_organisations"),
    ):
        op.execute(f'ALTER TABLE public."{table}" RENAME CONSTRAINT "{old}" TO "{new}"')


def downgrade() -> None:
    for table, current, old in (
        ("operating_units_history", "fk_operating_units_history_organisation_id_organisations", "fk_client_location_ou_history_organisation_id_organisations"),
        ("operating_units_history", "pk_operating_units_history", "pk_client_location_ou_history"),
        ("party_operating_units", "fk_party_ou_ou_org", "fk_client_ou_ou_org"),
        ("party_operating_units", "fk_party_operating_units_organisation_id_organisations", "fk_client_operating_units_organisation_id_organisations"),
        ("party_operating_units", "pk_party_operating_units", "pk_client_operating_units"),
        ("party_locations", "fk_party_location_ou_org", "fk_client_location_ou_org"),
        ("party_locations", "fk_party_locations_organisation_id_organisations", "fk_client_locations_organisation_id_organisations"),
        ("party_locations", "pk_party_locations", "pk_client_locations"),
    ):
        op.execute(f'ALTER TABLE public."{table}" RENAME CONSTRAINT "{current}" TO "{old}"')
    op.execute("ALTER TABLE public.party_locations ALTER COLUMN status TYPE public.client_status USING status::public.client_status")
