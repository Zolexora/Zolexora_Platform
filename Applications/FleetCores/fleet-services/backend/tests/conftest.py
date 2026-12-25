import json
import logging
import os
import uuid

if os.environ.get("INFISICAL_ENV") != "test" or os.environ.get("NODE_ENV") != "test":
    raise RuntimeError(
        "FleetCores backend tests must run with the Infisical test environment and NODE_ENV=test."
    )

import httpx
import pytest_asyncio
from sqlalchemy import event, text
from sqlalchemy.orm import Session

from app.auth import dependencies, zolexora
from app.db import models as _db_models  # noqa: F401 -- register every declarative model for tests
from app.db.session import AsyncSessionLocal, engine, rls_bypass
from app.modules.identity.organisations.membership_models import OrganisationMember
from app.modules.identity.organisations.models import Organisation
from app.modules.identity.users.models import Profile
from auth_support import claims_from_token

logger = logging.getLogger(__name__)

_AUTH_TRANSPORT_TESTS = {"test_auth_hardening.py", "test_auth_service.py"}
_TRACKED_ORG_IDS: set[uuid.UUID] = set()
_TRACKED_USER_IDS: set[uuid.UUID] = set()

# Child-before-parent delete statements for tearing down ONLY orgs created by this pytest session.
# Safe when CI runs multiple pytest shards concurrently against the shared test database.
_INDIRECT_ORG_DELETES: tuple[str, ...] = (
    "DELETE FROM public.application_actions WHERE application_id IN (SELECT id FROM public.organisation_applications WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.application_approvals WHERE application_id IN (SELECT id FROM public.organisation_applications WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.application_configurations WHERE application_id IN (SELECT id FROM public.organisation_applications WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.application_forms WHERE application_id IN (SELECT id FROM public.organisation_applications WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.application_modules WHERE application_id IN (SELECT id FROM public.organisation_applications WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.application_pages WHERE application_id IN (SELECT id FROM public.organisation_applications WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.application_reports WHERE application_id IN (SELECT id FROM public.organisation_applications WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.application_rules WHERE application_id IN (SELECT id FROM public.organisation_applications WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.application_workflows WHERE application_id IN (SELECT id FROM public.organisation_applications WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.organisation_role_permissions WHERE version_id IN (SELECT v.id FROM public.organisation_role_versions v JOIN public.organisation_roles r ON r.id = v.role_id WHERE r.organisation_id = ANY(:org_ids))",
    "DELETE FROM public.organisation_role_versions WHERE role_id IN (SELECT id FROM public.organisation_roles WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.settlements WHERE payable_id IN (SELECT id FROM public.payables WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.payable_lines WHERE payable_id IN (SELECT id FROM public.payables WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.payment_allocations WHERE payment_id IN (SELECT id FROM public.payments WHERE organisation_id = ANY(:org_ids)) OR invoice_id IN (SELECT id FROM public.invoices WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.financial_adjustment_note_tax_lines WHERE note_id IN (SELECT id FROM public.financial_adjustment_notes WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.financial_adjustment_note_lines WHERE note_id IN (SELECT id FROM public.financial_adjustment_notes WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.invoice_tax_lines WHERE invoice_id IN (SELECT id FROM public.invoices WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.invoice_lines WHERE invoice_id IN (SELECT id FROM public.invoices WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.financial_snapshot_lines WHERE snapshot_id IN (SELECT id FROM public.financial_snapshots WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.rate_card_rules WHERE rate_card_version_id IN (SELECT v.id FROM public.rate_card_versions v JOIN public.rate_cards c ON c.id = v.rate_card_id WHERE c.organisation_id = ANY(:org_ids))",
    "DELETE FROM public.rate_card_versions WHERE rate_card_id IN (SELECT id FROM public.rate_cards WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.booking_trip_events WHERE trip_id IN (SELECT id FROM public.booking_trips WHERE organisation_id = ANY(:org_ids))",
    "DELETE FROM public.duty_assignments WHERE duty_id IN (SELECT id FROM public.booking_duties WHERE organisation_id = ANY(:org_ids))",
)

_DIRECT_ORG_DELETES: tuple[tuple[str, str], ...] = (
    ("financial_audit_logs", "organisation_id"),
    ("compliance_verifications", "organisation_id"),
    ("compliance_records", "organisation_id"),
    ("compliance_requirements", "organisation_id"),
    ("expenses", "organisation_id"),
    ("toll_statements", "organisation_id"),
    ("party_settlement_statements", "organisation_id"),
    ("payables", "organisation_id"),
    ("payments", "organisation_id"),
    ("financial_adjustment_notes", "organisation_id"),
    ("invoices", "organisation_id"),
    ("billing_records", "organisation_id"),
    ("financial_snapshots", "organisation_id"),
    ("financial_periods", "organisation_id"),
    ("fastag_transactions", "organisation_id"),
    ("booking_trips", "organisation_id"),
    ("booking_trip_sequences", "organisation_id"),
    ("booking_duties", "organisation_id"),
    ("ride_requests", "organisation_id"),
    ("bookings", "service_provider_id"),
    ("booking_sequences", "service_provider_id"),
    ("booking_export_templates", "organisation_id"),
    ("booking_field_schemas", "organisation_id"),
    ("organisation_services", "organisation_id"),
    ("rate_cards", "organisation_id"),
    ("vehicle_transfer_requests", "organisation_id"),
    ("vehicle_driver_assignments", "organisation_id"),
    ("vehicles", "organisation_id"),
    ("drivers", "organisation_id"),
    ("party_operating_units", "organisation_id"),
    ("party_locations", "organisation_id"),
    ("party_profiles", "organisation_id"),
    ("parties", "organisation_id"),
    ("operating_units_history", "organisation_id"),
    ("operating_unit_members", "organisation_id"),
    ("operating_unit_locations", "organisation_id"),
    ("operating_units", "organisation_id"),
    ("user_permission_overrides", "organisation_id"),
    ("role_assignments", "organisation_id"),
    ("organisation_roles", "organisation_id"),
    ("organisation_applications", "organisation_id"),
    ("organisation_invitations", "organisation_id"),
    ("organisation_members", "organisation_id"),
    ("organisation_database_assignments", "organisation_id"),
    ("organisation_mongodb_assignments", "organisation_id"),
    ("organisation_storage_assignments", "organisation_id"),
    ("platform_audit_logs", "organisation_id"),
    ("audit_logs", "organisation_id"),
    ("organisations", "id"),
)


@event.listens_for(Session, "after_flush")
def _track_test_entities(session, _flush_context):
    for obj in session.new:
        if isinstance(obj, Organisation) and obj.id:
            _TRACKED_ORG_IDS.add(obj.id)
        elif isinstance(obj, OrganisationMember):
            if obj.organisation_id:
                _TRACKED_ORG_IDS.add(obj.organisation_id)
            if obj.user_id:
                _TRACKED_USER_IDS.add(obj.user_id)
        elif isinstance(obj, Profile) and obj.id:
            _TRACKED_USER_IDS.add(obj.id)


async def _cleanup_tracked_test_data() -> None:
    if os.environ.get("INFISICAL_ENV") != "test" or os.environ.get("NODE_ENV") != "test":
        return
    if not _TRACKED_ORG_IDS and not _TRACKED_USER_IDS:
        return

    org_ids = set(_TRACKED_ORG_IDS)
    user_ids = set(_TRACKED_USER_IDS)
    _TRACKED_ORG_IDS.clear()
    _TRACKED_USER_IDS.clear()

    async with AsyncSessionLocal() as db, rls_bypass(db):
        if user_ids:
            extra_orgs = (
                await db.execute(
                    text("SELECT DISTINCT organisation_id FROM public.organisation_members WHERE user_id = ANY(:uids)"),
                    {"uids": list(user_ids)},
                )
            ).scalars().all()
            org_ids.update(extra_orgs)

        if org_ids:
            params = {"org_ids": list(org_ids)}
            for stmt in _INDIRECT_ORG_DELETES:
                await db.execute(text(stmt), params)
            for table_name, column_name in _DIRECT_ORG_DELETES:
                await db.execute(
                    text(f"DELETE FROM public.{table_name} WHERE {column_name} = ANY(:org_ids)"),  # nosec B608
                    params,
                )

        if user_ids:
            # Remove only unreferenced profiles minted in this pytest session.
            cols = (
                await db.execute(
                    text(
                        """
                        SELECT table_name, column_name
                        FROM information_schema.columns
                        WHERE table_schema = 'public' AND data_type = 'uuid'
                          AND (
                            column_name LIKE '%user_id%'
                            OR column_name IN ('created_by', 'updated_by', 'uploaded_by', 'owner_id', 'verified_by', 'actor_id')
                          )
                        """
                    )
                )
            ).fetchall()
            ref_queries = [
                f"SELECT {col}::uuid AS uid FROM public.{tbl} WHERE {col} IS NOT NULL"  # nosec B608
                for tbl, col in cols
            ]
            ref_queries.append("SELECT id AS uid FROM public.drivers")
            ref_queries.append("SELECT id AS uid FROM public.parties")
            union_sql = " UNION ".join(ref_queries)
            await db.execute(
                text(f"DELETE FROM public.profiles WHERE id = ANY(:uids) AND id NOT IN ({union_sql})"),  # nosec B608
                {"uids": list(user_ids)},
            )
        await db.commit()


@pytest_asyncio.fixture(autouse=True)
async def mock_auth_gateway(request, monkeypatch):
    """Keep API integration tests independent of AuthGuard credentials and network state."""
    if request.path.name in _AUTH_TRANSPORT_TESTS:
        yield
        return

    def handler(http_request: httpx.Request) -> httpx.Response:
        if http_request.url.path == "/api/v1/partners/reserve-id":
            payload = json.loads(http_request.content or b"{}")
            return httpx.Response(200, json={"zolexora_id": payload.get("zolexora_id")})
        return httpx.Response(404)

    async def introspect_token(value: str):
        claims = claims_from_token(value)
        if not claims:
            raise zolexora.InvalidToken("mock auth rejected token")
        try:
            _TRACKED_USER_IDS.add(uuid.UUID(str(claims["uid"])))
        except (ValueError, KeyError, TypeError):
            pass
        return claims

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        monkeypatch.setattr(dependencies, "introspect", introspect_token)
        monkeypatch.setattr(zolexora, "_get_client", lambda: client)
        zolexora._cache.clear()
        dependencies.invalidate_auth_caches()
        yield
        zolexora._cache.clear()
        dependencies.invalidate_auth_caches()


@pytest_asyncio.fixture(scope="session", autouse=True)
async def cleanup_engine():
    yield
    try:
        await _cleanup_tracked_test_data()
    except Exception as exc:
        logger.warning("Session test-data cleanup skipped: %s", exc)
    await engine.dispose()
