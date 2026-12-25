import datetime
import uuid
from types import SimpleNamespace
import pytest
from fastapi import HTTPException

from app.modules.operations.bookings import service as bookings_service
from app.modules.operations.bookings.enums import BookingStatus
from app.modules.operations.bookings.schemas import BookingBulkActionRequest


class _ScalarResult:
    def __init__(self, rows):
        self._rows = list(rows)

    def scalars(self):
        return self

    def first(self):
        return self._rows[0] if self._rows else None

    def all(self):
        return list(self._rows)


@pytest.mark.asyncio
async def test_resolve_duty_vehicle_and_bulk_duties_use_booking_vehicle(monkeypatch):
    org_id = uuid.uuid4()
    user_id = uuid.uuid4()
    cust_id = uuid.uuid4()
    rate_id = uuid.uuid4()
    v1 = SimpleNamespace(id=uuid.uuid4(), organisation_id=org_id, registration_number="HR55AP8407", operating_unit_id=None, vendor_id=None)
    v2 = SimpleNamespace(id=uuid.uuid4(), organisation_id=org_id, registration_number="HR55AQ8019", operating_unit_id=None, vendor_id=None)
    d1_id = uuid.uuid4()
    d2_id = uuid.uuid4()

    now = datetime.datetime(2026, 12, 12, 9, 0, tzinfo=datetime.timezone.utc)
    b1 = SimpleNamespace(
        id=uuid.uuid4(),
        booking_number="BK-2026-000101",
        service_provider_id=org_id,
        customer_id=cust_id,
        operating_unit_id=None,
        rate_card_version_id=rate_id,
        status=BookingStatus.CONFIRMED,
        is_template=False,
        duty_start_time=now,
        duty_end_time=now + datetime.timedelta(hours=4),
        default_vehicle_id=None,
        vehicle_requirements={"vehicle_registration_number": "HR55 AP-8407"},
        operational_instructions="Gate 3",
    )
    b2 = SimpleNamespace(
        id=uuid.uuid4(),
        booking_number="BK-2026-000102",
        service_provider_id=org_id,
        customer_id=cust_id,
        operating_unit_id=None,
        rate_card_version_id=rate_id,
        status=BookingStatus.CONFIRMED,
        is_template=False,
        duty_start_time=now,
        duty_end_time=now + datetime.timedelta(hours=4),
        default_vehicle_id=v2.id,
        vehicle_requirements={},
        operational_instructions=None,
    )
    b_unreg = SimpleNamespace(
        id=uuid.uuid4(),
        booking_number="BK-2026-000103",
        service_provider_id=org_id,
        customer_id=cust_id,
        operating_unit_id=None,
        rate_card_version_id=rate_id,
        status=BookingStatus.CONFIRMED,
        is_template=False,
        duty_start_time=now,
        duty_end_time=None,
        default_vehicle_id=None,
        vehicle_requirements={"vehicle_registration_number": "MH99ZZ0000"},
        operational_instructions=None,
    )
    b_na = SimpleNamespace(
        id=uuid.uuid4(),
        booking_number="BK-2026-000104",
        service_provider_id=org_id,
        customer_id=cust_id,
        operating_unit_id=None,
        rate_card_version_id=rate_id,
        status=BookingStatus.CONFIRMED,
        is_template=False,
        duty_start_time=now,
        duty_end_time=None,
        default_vehicle_id=None,
        vehicle_requirements={"vehicle_registration_number": "NA"},
        operational_instructions=None,
    )

    bookings_by_id = {b.id: b for b in (b1, b2, b_unreg, b_na)}
    added_duties: list[object] = []

    class _FakeDb:
        async def execute(self, stmt):
            sql = str(stmt)
            if "FROM vehicles" in sql:
                return _ScalarResult([v1, v2])
            if "FROM bookings" in sql:
                params = stmt.compile().params
                ids = []
                for val in params.values():
                    if isinstance(val, (list, tuple, set)):
                        ids.extend(val)
                    elif isinstance(val, uuid.UUID) and val in bookings_by_id:
                        ids.append(val)
                return _ScalarResult([bookings_by_id[i] for i in ids if i in bookings_by_id])
            if "FROM booking_duties" in sql:
                return _ScalarResult([])
            return _ScalarResult([])

        def add(self, obj):
            if hasattr(obj, "duty_number"):
                if getattr(obj, "id", None) is None:
                    obj.id = uuid.uuid4()
                added_duties.append(obj)

        async def flush(self):
            return None

        async def commit(self):
            return None

    async def _noop_scope(*_args, **_kwargs):
        return SimpleNamespace(is_ou_restricted=False, operating_unit_ids=set(), driver_id=None, customer_id=None, vendor_id=None)

    async def _noop_access(*_args, **_kwargs):
        return None

    async def _fake_resolve_driver(_db, _org_id, vehicle_id, **_kwargs):
        if vehicle_id == v1.id:
            return SimpleNamespace(driver_id=d1_id)
        if vehicle_id == v2.id:
            return SimpleNamespace(driver_id=d2_id)
        return None

    async def _noop_broadcast(*_args, **_kwargs):
        return None

    async def _allow_quota(*_args, **_kwargs):
        return None

    monkeypatch.setattr(bookings_service, "resolve_operational_scope", _noop_scope)
    monkeypatch.setattr(bookings_service, "ensure_booking_access", _noop_access)
    monkeypatch.setattr(bookings_service, "ensure_vehicle_access", _noop_access)
    monkeypatch.setattr(bookings_service, "resolve_driver_for_vehicle", _fake_resolve_driver)
    monkeypatch.setattr(bookings_service, "record_audit", lambda *_a, **_k: None)
    monkeypatch.setattr(bookings_service, "ensure_quota_capacity", _allow_quota)
    monkeypatch.setattr(bookings_service.ws_manager, "broadcast_to_org", _noop_broadcast)

    ctx = SimpleNamespace(organisation_id=org_id, user_id=user_id, is_commander=True, db=_FakeDb())

    assert await bookings_service.resolve_duty_vehicle_id(ctx, b1.id, None) == v1.id
    with pytest.raises(HTTPException) as unreg_exc:
        await bookings_service.resolve_duty_vehicle_id(ctx, b_unreg.id, None)
    assert unreg_exc.value.status_code == 422
    assert "MH99ZZ0000" in str(unreg_exc.value.detail)

    with pytest.raises(HTTPException) as na_exc:
        await bookings_service.resolve_duty_vehicle_id(ctx, b_na.id, None)
    assert na_exc.value.status_code == 422

    res = await bookings_service.bulk_create_duties_for_bookings(
        ctx,
        BookingBulkActionRequest(booking_ids=[b1.id, b2.id], vehicle_id=None),
    )
    assert res.created_duties_count == 2
    assert len(added_duties) == 2
    assert added_duties[0].vehicle_id == v1.id
    assert added_duties[0].driver_id == d1_id
    assert added_duties[1].vehicle_id == v2.id
    assert added_duties[1].driver_id == d2_id

    with pytest.raises(HTTPException) as bulk_unreg:
        await bookings_service.bulk_create_duties_for_bookings(
            ctx,
            BookingBulkActionRequest(booking_ids=[b1.id, b_unreg.id], vehicle_id=None),
        )
    assert bulk_unreg.value.status_code == 422
    assert "MH99ZZ0000" in str(bulk_unreg.value.detail)

    # Bulk confirm with create_duties=True confirms valid bookings, auto-creates their duties, and skips unregistered/NA rows cleanly
    b_draft_valid = SimpleNamespace(
        id=uuid.uuid4(),
        booking_number="BK-2026-000201",
        service_provider_id=org_id,
        customer_id=cust_id,
        booking_type="ETS",
        status=BookingStatus.DRAFT,
        rate_card_version_id=rate_id,
        audit_timestamps=[],
        source="BULK_CSV",
        parent_booking_id=None,
        duty_start_time=now,
        duty_end_time=now + datetime.timedelta(hours=4),
        default_vehicle_id=None,
        vehicle_requirements={"vehicle_registration_number": "HR55AP8407"},
        operational_instructions=None,
    )
    b_draft_na = SimpleNamespace(
        id=uuid.uuid4(),
        booking_number="BK-2026-000202",
        service_provider_id=org_id,
        customer_id=cust_id,
        booking_type="ETS",
        status=BookingStatus.DRAFT,
        rate_card_version_id=rate_id,
        audit_timestamps=[],
        source="BULK_CSV",
        parent_booking_id=None,
        duty_start_time=now,
        duty_end_time=now + datetime.timedelta(hours=4),
        default_vehicle_id=None,
        vehicle_requirements={"vehicle_registration_number": "NA"},
        operational_instructions=None,
    )
    bookings_by_id[b_draft_valid.id] = b_draft_valid
    bookings_by_id[b_draft_na.id] = b_draft_na
    added_duties.clear()

    async def _fake_select_rc(_db, **_kwargs):
        return SimpleNamespace(id=uuid.uuid4()), SimpleNamespace(id=rate_id)

    monkeypatch.setattr(bookings_service, "select_rate_card_version", _fake_select_rc)

    bc_res = await bookings_service.bulk_confirm_bookings(
        ctx,
        BookingBulkActionRequest(booking_ids=[b_draft_valid.id, b_draft_na.id], create_duties=True),
    )
    assert bc_res.confirmed_count == 1
    assert bc_res.created_duties_count == 1
    assert bc_res.skipped_count == 1
    assert bc_res.skipped_reasons == ["BK-2026-000202 (NA)"]
    assert b_draft_valid.status == BookingStatus.CONFIRMED
    assert b_draft_na.status == BookingStatus.DRAFT
    assert len(added_duties) == 1
    assert added_duties[0].vehicle_id == v1.id
    assert added_duties[0].driver_id == d1_id


@pytest.mark.asyncio
async def test_ou_supervisor_blocked_on_cross_unit_vehicle_in_csv_and_single_confirm(monkeypatch):
    from app.modules.operations.access_scope import OperationalScope, ensure_vehicle_access
    from app.modules.operations.booking_field_schemas import schemas as field_schemas

    org_id = uuid.uuid4()
    user_id = uuid.uuid4()
    cust_id = uuid.uuid4()
    ou_a = uuid.uuid4()
    ou_b = uuid.uuid4()
    veh_a = SimpleNamespace(id=uuid.uuid4(), organisation_id=org_id, registration_number="HR55AP8407", operating_unit_id=ou_a, vendor_id=None)
    veh_b = SimpleNamespace(id=uuid.uuid4(), organisation_id=org_id, registration_number="HR55BE4567", operating_unit_id=ou_b, vendor_id=None)

    class _DualResult:
        def __init__(self, rows):
            self._rows = list(rows)

        def scalars(self):
            return self

        def first(self):
            return self._rows[0] if self._rows else None

        def all(self):
            return list(self._rows)

    class _FakeDb:
        async def execute(self, stmt):
            sql = str(stmt)
            if "client_party_records" in sql:
                return _DualResult([SimpleNamespace(id=cust_id, client_code="C1", zolexora_id="C1")])
            if "FROM organisation_services" in sql:
                return _DualResult([SimpleNamespace(code="ETS", client_id=cust_id, operating_unit_id=ou_a)])
            if "FROM vehicles" in sql:
                return _DualResult([veh_a, veh_b])
            return _DualResult([])

    scope_a = OperationalScope(
        is_unrestricted=False,
        is_ou_restricted=True,
        operating_unit_ids=frozenset({ou_a}),
    )

    async def fake_scope(*_args, **_kwargs):
        return scope_a

    async def fake_schema(*_args, **_kwargs):
        return field_schemas.ResolvedBookingFieldSchemaResponse(
            standard_fields={"duty_start_time": "OPTIONAL", "route_info": "OPTIONAL"},
            custom_fields=[],
        )

    async def fake_master_row(*_args, **_kwargs):
        return None

    async def fake_master_sheet(*_args, **_kwargs):
        return field_schemas.MasterSheetResponse(columns=[])

    monkeypatch.setattr(bookings_service, "resolve_operational_scope", fake_scope)
    monkeypatch.setattr(bookings_service, "ensure_vehicle_access", ensure_vehicle_access)
    monkeypatch.setattr(bookings_service, "resolve_effective_schema", fake_schema)
    monkeypatch.setattr("app.modules.operations.booking_field_schemas.master_sheet._get_master_sheet_row", fake_master_row)
    monkeypatch.setattr("app.modules.operations.booking_field_schemas.master_sheet.get_master_sheet", fake_master_sheet)

    ctx = SimpleNamespace(organisation_id=org_id, user_id=user_id, is_commander=False, role_code="supervisor", permissions=[], db=_FakeDb())

    with pytest.raises(HTTPException) as csv_exc:
        await bookings_service.bulk_create_bookings(
            ctx,
            [
                {
                    "booking_group": "G1",
                    "customer_id": str(cust_id),
                    "booking_type": "ETS",
                    "service_type": "PASSENGER",
                    "vehicle_requirements.vehicle_registration_number": "HR55BE4567",
                }
            ],
        )
    assert csv_exc.value.status_code == 422
    assert "HR55BE4567" in str(csv_exc.value.detail)
    assert "outside your assigned Operating Unit scope" in str(csv_exc.value.detail)

    # Single confirm must also enforce ensure_vehicle_access when default_vehicle_id was set
    b_cross = SimpleNamespace(
        id=uuid.uuid4(),
        booking_number="BK-2026-000301",
        service_provider_id=org_id,
        customer_id=cust_id,
        operating_unit_id=ou_a,
        booking_type="ETS",
        status=BookingStatus.DRAFT,
        rate_card_version_id=None,
        audit_timestamps=[],
        source="BULK_CSV",
        parent_booking_id=None,
        default_vehicle_id=veh_b.id,
        vehicle_requirements={"vehicle_registration_number": "HR55BE4567"},
    )

    async def fake_get(*_args, **_kwargs):
        return b_cross

    async def fake_confirm_inner(*_args, **_kwargs):
        return None

    monkeypatch.setattr(bookings_service, "_get", fake_get)
    monkeypatch.setattr(bookings_service, "_confirm_booking", fake_confirm_inner)

    with pytest.raises(HTTPException) as conf_exc:
        await bookings_service.confirm_booking(ctx, b_cross.id)
    assert conf_exc.value.status_code == 403
