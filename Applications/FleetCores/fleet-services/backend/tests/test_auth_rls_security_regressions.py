"""Offline regression tests for auth, RBAC, WebSocket filtering, captain market, and RLS coverage."""
from __future__ import annotations

import datetime
import importlib.util
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
import uuid

from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
import pytest

from app.auth import dependencies, zolexora
from app.core.config import settings
from app.core.websocket import ConnectionManager
from app.db.base import Base
from app.db.session import AsyncSessionLocal, _apply_tenant_context, clear_tenant_context, rls_bypass, set_tenant_context
from app.main import app
from app.modules.core.platform import admin_routes
from app.modules.identity.organisations import routes as org_routes
from app.modules.identity.organisations.schemas import OnboardingRequest, OrganisationType
from app.modules.operations.ride_requests import routes as ride_routes
from app.modules.operations.ride_requests.schemas import CaptainStatusUpdate
from auth_support import token as mock_token


class _DummyScalarResult:
    def __init__(self, value):
        self._value = value

    def scalar_one_or_none(self):
        return self._value

    def scalar(self):
        return self._value

    def scalars(self):
        return self

    def all(self):
        return self._value if isinstance(self._value, list) else ([] if self._value is None else [self._value])

    def first(self):
        if isinstance(self._value, list):
            return self._value[0] if self._value else None
        return self._value


@pytest.mark.asyncio
async def test_tenant_scoped_foreign_keys_are_migrated():
    async with AsyncSessionLocal() as db:
        result = await db.execute(text(
            "SELECT count(*) FROM pg_constraint "
            "WHERE connamespace = current_schema()::regnamespace "
            "AND contype = 'f' AND convalidated AND conname LIKE 'fk_tenant_%'"
        ))
        trigger_result = await db.execute(text(
            "SELECT count(*) FROM pg_trigger "
            "WHERE NOT tgisinternal AND tgname LIKE 'trg_party_role_%'"
        ))
    assert result.scalar_one() >= 42
    assert trigger_result.scalar_one() >= 10


@pytest.fixture(autouse=True)
def _reset_caches():
    zolexora._cache.clear()
    dependencies.invalidate_auth_caches()
    ride_routes._PIN_FAILURES.clear()
    yield
    zolexora._cache.clear()
    dependencies.invalidate_auth_caches()
    ride_routes._PIN_FAILURES.clear()


@pytest.mark.asyncio
async def test_nested_rls_bypass_uses_refcount_and_reapplies_on_after_begin():
    executed: list[tuple[str, dict | None]] = []

    class _FakeDb:
        def __init__(self):
            self.info = {}

        def in_transaction(self):
            return True

        async def execute(self, stmt, params=None):
            executed.append((str(stmt), params))

    db = _FakeDb()
    uid = uuid.uuid4()
    oid = uuid.uuid4()
    await set_tenant_context(db, oid, user_id=uid)

    async with rls_bypass(db):
        assert db.info["_rls_bypass_depth"] == 1
        async with rls_bypass(db):
            assert db.info["_rls_bypass_depth"] == 2
        # Exiting inner block must NOT turn off bypass while outer block is active.
        assert db.info["_rls_bypass_depth"] == 1
        assert not any("set_config('app.bypass_rls', 'off'" in sql for sql, _ in executed)

    assert "_rls_bypass_depth" not in db.info
    assert any("set_config('app.bypass_rls', 'off'" in sql for sql, _ in executed)

    # _apply_tenant_context re-applies org_id, user_id, and active bypass state after commit/begin.
    begin_exec: list[tuple[str, dict | None]] = []
    db.info["_rls_bypass_depth"] = 1
    conn = SimpleNamespace(execute=lambda stmt, params=None: begin_exec.append((str(stmt), params)))
    _apply_tenant_context(db, None, conn)
    sql_joined = "\n".join(sql for sql, _ in begin_exec)
    assert "app.current_organisation_id" in sql_joined
    assert "app.current_user_id" in sql_joined
    assert "app.bypass_rls" in sql_joined

    await clear_tenant_context(db)
    assert "organisation_id" not in db.info


@pytest.mark.asyncio
async def test_onboarding_rejects_unverified_zolexora_org_id_claim_and_mismatch(monkeypatch):
    monkeypatch.setattr(org_routes, "ensure_profile", AsyncMock())
    monkeypatch.setattr(settings, "ENVIRONMENT", "test")
    req_obj = SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"), headers={})
    fake_db = AsyncMock()

    # 1. Track 1 personal user cannot arbitrarily claim a victim zolexora_org_id
    track1 = dependencies.AuthenticatedIdentity(
        id=uuid.uuid4(),
        email="attacker@example.com",
        zolexora_org_id=None,
        is_business_session=False,
        is_platform_admin=False,
    )
    with pytest.raises(HTTPException) as exc1:
        await org_routes.create_organisation_and_commander(
            request=req_obj,
            req=OnboardingRequest(
                name="Evil Fleet",
                organisation_type=OrganisationType.PVT_LTD,
                zolexora_org_id="ZX-ORG-1111-2222-3333",
            ),
            user=track1,
            db=fake_db,
        )
    assert exc1.value.status_code == 403

    # 2. Track 2 business user cannot pass a mismatching zolexora_org_id
    track2 = dependencies.AuthenticatedIdentity(
        id=uuid.uuid4(),
        email="owner@real.com",
        zolexora_org_id="ZX-ORG-AAAA-BBBB-CCCC",
        is_business_session=True,
        auth_role="owner",
    )
    with pytest.raises(HTTPException) as exc2:
        await org_routes.create_organisation_and_commander(
            request=req_obj,
            req=OnboardingRequest(
                name="Spoof Fleet",
                organisation_type=OrganisationType.PVT_LTD,
                zolexora_org_id="ZX-ORG-9999-8888-7777",
            ),
            user=track2,
            db=fake_db,
        )
    assert exc2.value.status_code == 403


@pytest.mark.asyncio
async def test_resolve_membership_track1_checks_active_org_and_suspend_invalidates(monkeypatch):
    queries: list[str] = []

    class _MappingResult:
        def mappings(self):
            return self

        def first(self):
            return None

    fake_db = AsyncMock()
    fake_db.info = {}
    fake_db.in_transaction = lambda: True

    async def _exec(stmt, params=None):
        queries.append(str(stmt))
        return _MappingResult()

    fake_db.execute = _exec
    ident = dependencies.AuthenticatedIdentity(id=uuid.uuid4(), email="track1@example.com")
    await dependencies.resolve_membership(fake_db, ident, uuid.uuid4())
    await dependencies.resolve_membership(fake_db, ident, None)

    member_queries = [q for q in queries if "organisation_members" in q]
    assert len(member_queries) == 2
    assert all("o.status = 'ACTIVE'" in q for q in member_queries)

    # Verify suspend_organisation invalidates cache and forcibly closes org WebSockets.
    org_id = uuid.uuid4()
    invalidated: list[uuid.UUID] = []
    disconnected: list[uuid.UUID] = []
    monkeypatch.setattr(admin_routes, "invalidate_auth_caches", lambda *, org_id=None, user_id=None: invalidated.append(org_id))

    async def _fake_disconnect_org(oid):
        disconnected.append(oid)

    monkeypatch.setattr(admin_routes.ws_manager, "disconnect_org", _fake_disconnect_org)

    fake_org = SimpleNamespace(id=org_id, name="Acme Fleet", status=admin_routes.OrganisationStatus.ACTIVE)
    suspend_db = AsyncMock()
    suspend_db.info = {}
    suspend_db.in_transaction = lambda: True
    suspend_db.add = MagicMock()
    suspend_db.execute = AsyncMock(return_value=_DummyScalarResult(fake_org))

    admin = dependencies.AuthenticatedIdentity(id=uuid.uuid4(), is_platform_admin=True)
    res = await admin_routes.suspend_organisation(org_id, db=suspend_db, admin=admin)
    assert "suspended" in res["message"]
    assert invalidated == [org_id]
    assert disconnected == [org_id]


@pytest.mark.asyncio
async def test_websocket_manager_sanitizes_events_for_scoped_sockets_and_disconnects_org():
    mgr = ConnectionManager()
    org_id = uuid.uuid4()
    priv_msgs: list[str] = []
    limited_msgs: list[str] = []
    closed_codes: list[int] = []

    priv_ws = SimpleNamespace(
        send_text=AsyncMock(side_effect=lambda txt: priv_msgs.append(txt)),
        close=AsyncMock(side_effect=lambda code=1000: closed_codes.append(code)),
    )
    limited_ws = SimpleNamespace(
        send_text=AsyncMock(side_effect=lambda txt: limited_msgs.append(txt)),
        close=AsyncMock(side_effect=lambda code=1000: closed_codes.append(code)),
    )

    await mgr.connect(priv_ws, org_id, privileged_ops=True)
    await mgr.connect(limited_ws, org_id, privileged_ops=False)

    await mgr.broadcast_to_org(org_id, "trip.location", {"lat": 12.9, "lng": 77.6})
    await mgr.broadcast_to_org(org_id, "trip.exception", {"event_type": "SOS_EMERGENCY"})
    await mgr.broadcast_to_org(org_id, "fastag.toll_synced", {"amount": 120})
    await mgr.broadcast_to_org(org_id, "eway_bill.expiring", {"booking_number": "BK-1"})
    await mgr.broadcast_to_org(org_id, "duty.dispatched", {"duty_id": "d1"})

    assert len(priv_msgs) == 5
    assert len(limited_msgs) == 5
    assert all('"event": "operations.changed"' in message for message in limited_msgs)
    assert all('"duty_id"' not in message and '"booking_number"' not in message for message in limited_msgs)

    mgr.set_privileged(limited_ws, True)
    await mgr.broadcast_to_org(org_id, "duty.dispatched", {"duty_id": "d2"})
    assert '"duty.dispatched"' in limited_msgs[-1]

    mgr.set_privileged(limited_ws, False)

    await mgr.disconnect_org(org_id)
    assert org_id not in mgr.active_connections
    assert closed_codes == [1008, 1008]


@pytest.mark.asyncio
async def test_capabilities_sync_requires_platform_admin_and_fastag_checks_permissions(monkeypatch):
    org_id = uuid.uuid4()
    uid = uuid.uuid4()

    async def _fake_membership(_db, _ident, _req_org):
        return {
            "member_id": uuid.uuid4(),
            "organisation_id": org_id,
            "workspace_type": "SERVICE_PROVIDER",
            "is_creator": False,
            "is_commander": False,
        }

    async def _no_perms(_db, _org, _member):
        return ("Viewer", set())

    monkeypatch.setattr(dependencies, "resolve_membership", _fake_membership)
    monkeypatch.setattr(dependencies, "_resolve_member_permissions", _no_perms)
    monkeypatch.setattr(dependencies, "ensure_profile", AsyncMock())

    transport = ASGITransport(app=app)
    headers = {"Authorization": f"Bearer {mock_token(uid, 'staff@example.com')}"}
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # Even a tenant admin/user cannot call global capability sync without platform_admin.
        res_sync = await client.post("/api/v1/capabilities/sync", headers=headers)
        assert res_sync.status_code == 403

        # Zero-permission org member cannot access FASTag endpoints.
        res_fastag = await client.get("/api/v1/integrations/fastag/transactions", headers=headers)
        assert res_fastag.status_code == 403


@pytest.mark.asyncio
async def test_captain_market_blocks_self_accept_masks_open_pii_and_rate_limits_pin():
    rider_id = uuid.uuid4()
    captain_id = uuid.uuid4()
    ride_id = uuid.uuid4()

    now = datetime.datetime.now(datetime.timezone.utc)
    open_ride = SimpleNamespace(
        id=ride_id,
        request_number="YG-2026-000001",
        kind="YATRAAGO_RIDE",
        status="OPEN",
        requester_user_id=rider_id,
        requester_name="Aarav",
        requester_phone="+919999900000",
        requester_email="aarav@example.com",
        organisation_id=None,
        source_organisation_name=None,
        booking_id=None,
        captain_user_id=None,
        captain_name=None,
        captain_phone=None,
        vehicle_category="SEDAN",
        pickup_address="MG Road",
        drop_address="Airport",
        duty_start_time=None,
        stops=[],
        boarding_pin="4321",
        offered_fare=500,
        notes=None,
        accepted_at=None,
        started_at=None,
        completed_at=None,
        cancelled_at=None,
        created_at=now,
        updated_at=now,
    )

    fake_db = AsyncMock()
    fake_db.info = {}
    fake_db.in_transaction = lambda: True

    # Open listing masks requester contact for non-requester captains
    masked = await ride_routes._enrich_rides(fake_db, [open_ride], expose_pin=False, mask_open_contact_for=captain_id)
    assert masked[0].requester_phone is None
    assert masked[0].requester_email is None
    assert masked[0].boarding_pin is None

    # Self-acceptance is rejected with 403
    fake_db.execute = AsyncMock(return_value=_DummyScalarResult(open_ride))
    with pytest.raises(HTTPException) as self_exc:
        await ride_routes.accept_captain_request(
            ride_id,
            identity=dependencies.AuthenticatedIdentity(id=rider_id, email="aarav@example.com"),
            db=fake_db,
        )
    assert self_exc.value.status_code == 403

    # Wrong PIN hits rate limit (429) on the 6th attempt
    open_ride.status = "ACCEPTED_BY_CAPTAIN"
    open_ride.captain_user_id = captain_id
    cap_ident = dependencies.AuthenticatedIdentity(id=captain_id, email="cap@example.com")
    for _ in range(5):
        with pytest.raises(HTTPException) as bad_pin_exc:
            await ride_routes.update_captain_request_status(
                ride_id,
                CaptainStatusUpdate(status="IN_PROGRESS", boarding_pin="0000"),
                identity=cap_ident,
                db=fake_db,
            )
        assert bad_pin_exc.value.status_code == 400

    with pytest.raises(HTTPException) as throttled_exc:
        await ride_routes.update_captain_request_status(
            ride_id,
            CaptainStatusUpdate(status="IN_PROGRESS", boarding_pin="4321"),
            identity=cap_ident,
            db=fake_db,
        )
    assert throttled_exc.value.status_code == 429


def test_rls_migration_covers_every_tenant_child_table_and_device_tokens():
    import ast
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    backend_dir = Path(__file__).resolve().parents[1]
    versions_dir = backend_dir / "alembic" / "versions"
    mig_path = versions_dir / "i10000000058_harden_rls_child_tables_and_policies.py"
    spec = importlib.util.spec_from_file_location("rls_mig_058", mig_path)
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)

    # Walk migrations applied after i10000000058 so table renames preserve coverage tracking.
    covered_children = {tbl for tbl, _, _ in mod._CHILD_POLICIES}
    alembic_cfg = Config(str(backend_dir / "alembic.ini"))
    alembic_cfg.set_main_option("script_location", str(backend_dir / "alembic"))
    script = ScriptDirectory.from_config(alembic_cfg)
    lineage = list(reversed(list(script.walk_revisions(base="i10000000058", head="heads"))))
    for rev in lineage:
        if rev.revision == "i10000000058":
            continue
        tree = ast.parse(Path(rev.path).read_text())
        for node in tree.body:
            if isinstance(node, ast.FunctionDef) and node.name == "upgrade":
                for call in ast.walk(node):
                    if (
                        isinstance(call, ast.Call)
                        and isinstance(call.func, ast.Attribute)
                        and isinstance(call.func.value, ast.Name)
                        and call.func.value.id == "op"
                        and call.func.attr == "rename_table"
                        and len(call.args) >= 2
                        and all(isinstance(arg, ast.Constant) and isinstance(arg.value, str) for arg in call.args[:2])
                    ):
                        old_name, new_name = call.args[0].value, call.args[1].value
                        if old_name in covered_children:
                            covered_children.discard(old_name)
                            covered_children.add(new_name)

    # Ensure the follow-up migration keeps booking_trip_events RLS policy aligned and bypass-safe.
    mig_086 = (versions_dir / "i10000000086_fix_booking_trip_events_rls_policy.py").read_text()
    assert "booking_trip_events_tenant_policy" in mig_086
    assert "is_app_bypass_rls()" in mig_086
    assert "public.booking_trips" in mig_086

    # Ensure booking/rate-card/party-role triggers match the renamed organisation_id and party_id columns.
    mig_089 = (versions_dir / "i10000000089_fix_booking_triggers_after_org_party_rename.py").read_text()
    assert "NEW.organisation_id" in mig_089
    assert "booking.organisation_id" in mig_089
    assert "enforce_party_profile_role('party_id', 'PARTY', 'organisation_id')" in mig_089

    # Ensure finance counterparty columns, missing FKs, and party-role triggers are unified to party_id.
    mig_090 = (versions_dir / "i10000000090_unify_finance_party_id_and_fks.py").read_text()
    assert "fk_billing_records_invoice_id_invoices" in mig_090
    assert "fk_tenant_billing_records_invoice_id_org" in mig_090
    assert "fk_tenant_financial_snapshots_booking_id_org" in mig_090
    assert "enforce_party_profile_role('party_id', 'PARTY', 'organisation_id')" in mig_090

    # Ensure party_profiles hardening constraints, unique self-party index, and settlement trigger exist.
    mig_091 = (versions_dir / "i10000000091_harden_party_profiles.py").read_text()
    assert "uq_party_profiles_self_org" in mig_091
    assert "ck_party_profiles_self_matches_org" in mig_091
    assert "ck_party_profiles_credit_limit_non_neg" in mig_091
    assert "ck_party_profiles_payment_terms_non_neg" in mig_091
    assert "trg_party_role_party_settlement_statements_party_id" in mig_091

    # Ensure drivers, vehicles, and organisation_services use party_id with preserved role checks.
    mig_092 = (versions_dir / "i10000000092_rename_remaining_fks_to_party_id.py").read_text()
    assert "trg_party_role_drivers_party_id" in mig_092
    assert "trg_party_role_vehicles_party_id" in mig_092
    assert "trg_party_role_organisation_services_party_id" in mig_092

    # Ensure party_profiles is merged into parties and all inbound FKs/triggers target parties.
    mig_093 = (versions_dir / "i10000000093_merge_party_profiles_into_parties.py").read_text()
    assert "FROM public.parties profile" in mig_093
    assert "DROP TABLE public.party_profiles;" in mig_093
    assert "ck_parties_self_matches_org" in mig_093
    assert "uq_parties_self_org" in mig_093

    # Ensure rate_cards.billing_model only allows PER_DUTY / PER_BOOKING and billing_records supports both scopes.
    mig_094 = (versions_dir / "i10000000094_rate_card_billing_model_and_scope.py").read_text()
    assert "CHECK (billing_model IN ('PER_DUTY', 'PER_BOOKING'))" in mig_094
    assert "uq_billing_booking" in mig_094
    assert "fk_tenant_billing_records_booking_id_org" in mig_094

    # Ensure Sub ratecards (rate_card_rules) can override billing_model independently.
    mig_095 = (versions_dir / "i10000000095_sub_rate_card_billing_model.py").read_text()
    assert "CHECK (billing_model IN ('PER_DUTY', 'PER_BOOKING'))" in mig_095

    non_tenant_or_explicit_tables = {
        "organisations",
        "device_tokens",
        "profiles",
        "platform_admins",
        "platform_audit_logs",
        "platform_role_templates",
        "platform_role_template_permissions",
        "tenant_database_registry",
        "tenant_mongodb_registry",
        "tenant_migrations",
        "tenant_provisioning_jobs",
        "payment_events",
        "party_locations",
        "operating_units_history",
        "party_operating_units",
        "operating_unit_locations",
        "operating_unit_members",
    }

    uncovered = []
    for table_name, table in Base.metadata.tables.items():
        if "organisation_id" in table.c:
            continue
        if table_name in covered_children or table_name in non_tenant_or_explicit_tables:
            continue
        uncovered.append(table_name)

    assert not uncovered, f"Tenant-child tables missing from RLS hardening migration: {sorted(uncovered)}"


def test_migration_database_url_precedence_and_validation(monkeypatch):
    from app.core.config import Settings

    for env_key in (
        "DATABASE_URL",
        "DATABASE_MIGRATION_URL",
        "MIGRATION_DATABASE_URL",
        "DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_USER",
        "DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_PASSWORD",
    ):
        monkeypatch.delenv(env_key, raising=False)

    base_kwargs = {
        "DATABASE_ZOLEXORA_FLEETCORES_HOST": "pooler.example",
        "DATABASE_ZOLEXORA_FLEETCORES_PORT": 6543,
        "DATABASE_ZOLEXORA_FLEETCORES_NAME": "postgres",
        "DATABASE_ZOLEXORA_FLEETCORES_USER": "fleetcores_app.ref",
        "DATABASE_ZOLEXORA_FLEETCORES_PASSWORD": "app-password",
    }

    # Falls back cleanly to runtime DATABASE_URL when no migration user/url override is set.
    s_default = Settings(**base_kwargs)
    assert s_default.MIGRATION_DATABASE_URL == s_default.DATABASE_URL
    assert s_default.ASYNC_MIGRATION_DATABASE_URL.startswith("postgresql+asyncpg://fleetcores_app.ref:")

    # Uses dedicated migration credentials for Alembic while leaving runtime URL scoped to fleetcores_app.
    s_split = Settings(
        **base_kwargs,
        DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_USER="postgres.ref",
        DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_PASSWORD="mig-password",
    )
    assert "fleetcores_app.ref:" in s_split.DATABASE_URL
    assert s_split.MIGRATION_DATABASE_URL == "postgresql://postgres.ref:mig-password@pooler.example:6543/postgres"
    assert s_split.ASYNC_MIGRATION_DATABASE_URL == "postgresql+asyncpg://postgres.ref:mig-password@pooler.example:6543/postgres"

    # Fails loudly if migration user is set without migration password.
    s_missing_pw = Settings(**base_kwargs, DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_USER="postgres.ref")
    with pytest.raises(ValueError, match="DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_PASSWORD"):
        _ = s_missing_pw.MIGRATION_DATABASE_URL

    # Explicit DATABASE_MIGRATION_URL override wins over field parts.
    s_override = Settings(
        **base_kwargs,
        DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_USER="postgres.ref",
        DATABASE_ZOLEXORA_FLEETCORES_MIGRATION_PASSWORD="mig-password",
        DATABASE_MIGRATION_URL="postgres://admin:secret@db.example:6543/postgres",
    )
    assert s_override.ASYNC_MIGRATION_DATABASE_URL == "postgresql+asyncpg://admin:secret@db.example:6543/postgres"
