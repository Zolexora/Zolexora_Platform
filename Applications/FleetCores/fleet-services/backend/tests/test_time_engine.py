import datetime
import uuid
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.core.time_engine import (
    IST,
    TimeWindow,
    WindowIntervalIndex,
    assert_no_batch_overlaps,
    intervals_overlap,
    normalize_utc,
    parse_datetime,
    resolve_window,
)
from app.modules.operations.bookings import service as bookings_service
from app.modules.operations.bookings.enums import BookingStatus
from app.modules.operations.bookings.schemas import BookingBulkActionRequest
from app.modules.operations.duties import service as duty_service
from app.modules.operations.duties.schemas import DutyCreate, DutyStatus, DutyUpdateRequest
from app.modules.operations.vehicle_driver_assignments import service as vda_service
from app.modules.operations.vehicle_driver_assignments.models import VehicleDriverAssignment
from app.modules.operations.vehicle_driver_assignments.schemas import (
    VehicleDriverAssignCreate,
    VehicleDriverAssignUpdate,
    VehicleDriverBulkItem,
    VehicleDriverEndRequest,
)


class _ScalarResult:
    def __init__(self, rows):
        self._rows = list(rows)

    def scalars(self):
        return self

    def first(self):
        return self._rows[0] if self._rows else None

    def all(self):
        return list(self._rows)


def test_window_interval_index_finds_half_open_conflicts():
    start = datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc)
    index = WindowIntervalIndex()
    index.add("first", TimeWindow(start, start + datetime.timedelta(hours=1)))
    index.add("open", TimeWindow(start + datetime.timedelta(hours=2), None))

    assert index.find_overlap(TimeWindow(start + datetime.timedelta(minutes=30), start + datetime.timedelta(minutes=45)))[0] == "first"
    assert index.find_overlap(TimeWindow(start + datetime.timedelta(hours=1), start + datetime.timedelta(hours=2))) is None
    assert index.find_overlap(TimeWindow(start + datetime.timedelta(hours=3), start + datetime.timedelta(hours=4)))[0] == "open"


@pytest.mark.asyncio
async def test_bulk_booking_conflicts_are_preloaded_once_per_table_and_indexed():
    org_id = uuid.uuid4()
    vehicle_id = uuid.uuid4()
    start = datetime.datetime(2026, 1, 1, 11, 0, tzinfo=datetime.timezone.utc)
    duty = SimpleNamespace(
        vehicle_id=vehicle_id,
        duty_number="DTY-1",
        scheduled_start_time=start - datetime.timedelta(minutes=15),
        scheduled_end_time=start + datetime.timedelta(minutes=15),
    )
    booking = SimpleNamespace(
        default_vehicle_id=vehicle_id,
        booking_number="BK-1",
        duty_start_time=start - datetime.timedelta(hours=1),
        duty_end_time=None,
    )

    class _FakeDb:
        def __init__(self):
            self.calls = {"duties": 0, "bookings": 0}

        async def execute(self, stmt):
            sql = str(stmt).lower()
            if "from booking_duties" in sql:
                self.calls["duties"] += 1
                return _ScalarResult([duty])
            if "from bookings" in sql:
                self.calls["bookings"] += 1
                return _ScalarResult([booking])
            raise AssertionError(f"Unexpected query: {sql}")

    db = _FakeDb()
    duty_indexes, booking_indexes = await bookings_service._preload_booking_vehicle_conflicts(
        db,
        org_id,
        {vehicle_id},
        [TimeWindow(start, start + datetime.timedelta(hours=1))],
    )

    assert db.calls == {"duties": 1, "bookings": 1}
    candidate = TimeWindow(start, start + datetime.timedelta(minutes=10))
    assert duty_indexes[vehicle_id].find_overlap(candidate)[0] == "Duty DTY-1"
    assert booking_indexes[vehicle_id].find_overlap(candidate)[0] == "Booking BK-1"


def test_time_engine_normalization_parsing_and_half_open_overlap():
    ist_dt = datetime.datetime(2026, 12, 12, 14, 30, tzinfo=IST)
    assert normalize_utc(ist_dt) == datetime.datetime(2026, 12, 12, 9, 0, tzinfo=datetime.timezone.utc)
    assert parse_datetime("12-12-2026 14:30", default_tz=IST) == datetime.datetime(
        2026, 12, 12, 9, 0, tzinfo=datetime.timezone.utc
    )

    t0 = datetime.datetime(2026, 12, 12, 8, 0, tzinfo=datetime.timezone.utc)
    t1 = datetime.datetime(2026, 12, 12, 10, 0, tzinfo=datetime.timezone.utc)
    t2 = datetime.datetime(2026, 12, 12, 12, 0, tzinfo=datetime.timezone.utc)

    # Touching boundary [08:00, 10:00) and [10:00, 12:00) does NOT overlap
    assert intervals_overlap(t0, t1, t1, t2) is False
    assert intervals_overlap(t0, t1, t0 + datetime.timedelta(hours=1), t2) is True
    assert intervals_overlap(t0, None, t1, t2) is True

    # Invalid window rejection
    with pytest.raises(HTTPException) as bad_order:
        resolve_window(t1, t0, label="duty")
    assert bad_order.value.status_code == 422

    with pytest.raises(HTTPException) as zero_len:
        resolve_window(t0, t0, allow_zero_length=False, label="duty")
    assert zero_len.value.status_code == 422

    assert resolve_window(t0, t0, allow_zero_length=True, label="pairing").duration == datetime.timedelta(0)

    # Batch sweep-line allows back-to-back, rejects overlap
    veh_id = uuid.uuid4()
    assert_no_batch_overlaps([
        ("Row 1", "vehicle", veh_id, TimeWindow(t0, t1)),
        ("Row 2", "vehicle", veh_id, TimeWindow(t1, t2)),
    ])
    with pytest.raises(HTTPException) as batch_exc:
        assert_no_batch_overlaps([
            ("Row 1", "vehicle", veh_id, TimeWindow(t0, t1 + datetime.timedelta(minutes=30))),
            ("Row 2", "vehicle", veh_id, TimeWindow(t1, t2)),
        ])
    assert batch_exc.value.status_code == 409


@pytest.mark.asyncio
async def test_duty_overlap_checks_block_vehicle_and_driver_double_booking(monkeypatch):
    org_id = uuid.uuid4()
    user_id = uuid.uuid4()
    cust_id = uuid.uuid4()
    veh_id = uuid.uuid4()
    other_veh_id = uuid.uuid4()
    drv_id = uuid.uuid4()
    b1_id = uuid.uuid4()
    b2_id = uuid.uuid4()
    t0 = datetime.datetime(2026, 12, 12, 8, 0, tzinfo=datetime.timezone.utc)
    t1 = datetime.datetime(2026, 12, 12, 10, 0, tzinfo=datetime.timezone.utc)
    t2 = datetime.datetime(2026, 12, 12, 12, 0, tzinfo=datetime.timezone.utc)

    bookings = {
        b1_id: SimpleNamespace(
            id=b1_id,
            service_provider_id=org_id,
            customer_id=cust_id,
            operating_unit_id=None,
            status=BookingStatus.CONFIRMED,
            rate_card_version_id=uuid.uuid4(),
        ),
        b2_id: SimpleNamespace(
            id=b2_id,
            service_provider_id=org_id,
            customer_id=cust_id,
            operating_unit_id=None,
            status=BookingStatus.CONFIRMED,
            rate_card_version_id=uuid.uuid4(),
        ),
    }
    duties: list[object] = []

    async def allow_quota(*_args, **_kwargs):
        return None

    class _FakeDb:
        async def execute(self, stmt):
            sql = str(stmt)
            params = stmt.compile().params
            if "FROM bookings" in sql:
                bid = next((v for v in params.values() if isinstance(v, uuid.UUID) and v in bookings), None)
                return _ScalarResult([bookings[bid]] if bid else [])
            if "FROM drivers" in sql:
                return _ScalarResult([SimpleNamespace(id=drv_id, organisation_id=org_id)])
            if "FROM booking_duties" in sql:
                # Filter by exclude_duty_id if present in params (`id_1`)
                excl_id = params.get("id_1")
                return _ScalarResult([
                    d for d in duties
                    if d.status not in (DutyStatus.CANCELLED, DutyStatus.DUTY_COMPLETED) and d.id != excl_id
                ])
            return _ScalarResult([])

        def add(self, obj):
            if hasattr(obj, "duty_number"):
                if getattr(obj, "id", None) is None:
                    obj.id = uuid.uuid4()
                obj.created_at = getattr(obj, "created_at", None) or t0
                obj.updated_at = getattr(obj, "updated_at", None) or t0
                duties.append(obj)

        async def flush(self):
            pass

        async def commit(self):
            pass

        async def refresh(self, _obj):
            pass

    async def _noop(*_a, **_k):
        return None

    async def _noop_scope(*_a, **_k):
        return SimpleNamespace(is_ou_restricted=False, operating_unit_ids=frozenset(), driver_id=None, customer_id=None, vendor_id=None)

    async def _fake_enrich(_db, ds):
        return ds

    async def _fake_resolve_driver(_db, _org_id, vehicle_id, *, at_time=None):
        if vehicle_id in (veh_id, other_veh_id):
            return SimpleNamespace(driver_id=drv_id)
        return None

    monkeypatch.setattr(duty_service, "resolve_operational_scope", _noop_scope)
    monkeypatch.setattr(duty_service, "ensure_booking_access", _noop)
    monkeypatch.setattr(duty_service, "_ensure_vehicle_in_scope", _noop)
    monkeypatch.setattr(duty_service, "_ensure_in_org", _noop)
    monkeypatch.setattr(duty_service, "resolve_driver_for_vehicle", _fake_resolve_driver)
    monkeypatch.setattr(duty_service, "_audit", lambda *_a, **_k: None)
    monkeypatch.setattr(duty_service, "enrich_duties", _fake_enrich)
    monkeypatch.setattr(duty_service, "ensure_quota_capacity", allow_quota)
    monkeypatch.setattr(duty_service.ws_manager, "broadcast_to_org", _noop)

    ctx = SimpleNamespace(organisation_id=org_id, user_id=user_id, is_commander=True, db=_FakeDb())

    # 1. Create Duty 1 on veh_id (paired with drv_id) [08:00, 10:00)
    d1 = await duty_service.create_duty(
        ctx,
        DutyCreate(
            booking_id=b1_id,
            vehicle_id=veh_id,
            scheduled_start_time=t0,
            scheduled_end_time=t1,
        ),
    )
    assert len(duties) == 1
    assert d1.driver_id == drv_id

    # 2. Overlapping duty on SAME vehicle fails 409
    with pytest.raises(HTTPException) as veh_conflict:
        await duty_service.create_duty(
            ctx,
            DutyCreate(
                booking_id=b2_id,
                vehicle_id=veh_id,
                scheduled_start_time=t0 + datetime.timedelta(minutes=30),
                scheduled_end_time=t1 + datetime.timedelta(minutes=30),
            ),
        )
    assert veh_conflict.value.status_code == 409
    assert "vehicle" in str(veh_conflict.value.detail).lower()

    # 3. Overlapping duty on DIFFERENT vehicle paired to SAME driver fails 409
    with pytest.raises(HTTPException) as drv_conflict:
        await duty_service.create_duty(
            ctx,
            DutyCreate(
                booking_id=b2_id,
                vehicle_id=other_veh_id,
                scheduled_start_time=t0 + datetime.timedelta(minutes=30),
                scheduled_end_time=t1 + datetime.timedelta(minutes=30),
            ),
        )
    assert drv_conflict.value.status_code == 409
    assert "driver" in str(drv_conflict.value.detail).lower()

    # 4. Touching back-to-back duty [10:00, 12:00) succeeds
    d2 = await duty_service.create_duty(
        ctx,
        DutyCreate(
            booking_id=b2_id,
            vehicle_id=veh_id,
            scheduled_start_time=t1,
            scheduled_end_time=t2,
        ),
    )
    assert len(duties) == 2

    # 5. Editing d2 start time back to 09:30 overlaps d1 -> fails 409
    monkeypatch.setattr(duty_service, "_get", lambda _c, did, **_k: _async_return(d2))
    with pytest.raises(HTTPException) as upd_conflict:
        await duty_service.update_duty(
            ctx,
            d2.id,
            DutyUpdateRequest(
                scheduled_start_time=t1 - datetime.timedelta(minutes=30),
                scheduled_end_time=t2,
            ),
        )
    assert upd_conflict.value.status_code == 409


async def _async_return(val):
    return val


@pytest.mark.asyncio
async def test_vehicle_driver_pairing_prevents_historical_and_csv_overlaps():
    org_id = uuid.uuid4()
    actor_id = uuid.uuid4()
    veh1_id = uuid.uuid4()
    veh2_id = uuid.uuid4()
    drv1_id = uuid.uuid4()
    drv2_id = uuid.uuid4()

    t0 = datetime.datetime(2026, 12, 10, 8, 0, tzinfo=datetime.timezone.utc)
    t1 = datetime.datetime(2026, 12, 10, 12, 0, tzinfo=datetime.timezone.utc)
    t2 = datetime.datetime(2026, 12, 10, 16, 0, tzinfo=datetime.timezone.utc)

    vehicles = {
        veh1_id: SimpleNamespace(id=veh1_id, organisation_id=org_id, registration_number="HR55AP8407", vehicle_type="SEDAN", operating_unit_id=None),
        veh2_id: SimpleNamespace(id=veh2_id, organisation_id=org_id, registration_number="HR55AQ8019", vehicle_type="SEDAN", operating_unit_id=None),
    }
    drivers = {
        drv1_id: SimpleNamespace(id=drv1_id, organisation_id=org_id, full_name="Driver One", phone="+919900001111", zolexora_id="DRV-1"),
        drv2_id: SimpleNamespace(id=drv2_id, organisation_id=org_id, full_name="Driver Two", phone="+919900002222", zolexora_id="DRV-2"),
    }
    assignments: list[VehicleDriverAssignment] = []

    class _FakeVdaDb:
        async def execute(self, stmt):
            sql = str(stmt)
            params = stmt.compile().params
            if "FROM vehicles" in sql:
                values = {item for value in params.values() if isinstance(value, (list, tuple, set)) for item in value}
                if values:
                    return _ScalarResult([
                        vehicle for vehicle in vehicles.values()
                        if vehicle.id in values or vehicle.registration_number.replace("-", "").replace(" ", "").upper() in values
                    ])
                vid = next((v for v in params.values() if isinstance(v, uuid.UUID) and v in vehicles), None)
                return _ScalarResult([vehicles[vid]] if vid else list(vehicles.values()))
            if "FROM drivers" in sql:
                values = {item for value in params.values() if isinstance(value, (list, tuple, set)) for item in value}
                if values:
                    return _ScalarResult([
                        driver for driver in drivers.values()
                        if driver.id in values or getattr(driver, "zolexora_id", "").lower() in values
                    ])
                did = next((v for v in params.values() if isinstance(v, uuid.UUID) and v in drivers), None)
                return _ScalarResult([drivers[did]] if did else list(drivers.values()))
            if "FROM vehicle_driver_assignments" in sql:
                if "WHERE vehicle_driver_assignments.id =" in sql:
                    aid = params.get("id_1")
                    return _ScalarResult([a for a in assignments if a.id == aid])
                return _ScalarResult(list(assignments))
            return _ScalarResult([])

        def add(self, obj):
            if getattr(obj, "id", None) is None:
                obj.id = uuid.uuid4()
            obj.created_at = getattr(obj, "created_at", None) or t0
            obj.updated_at = getattr(obj, "updated_at", None) or t0
            assignments.append(obj)

        async def flush(self):
            pass

        async def commit(self):
            pass

        async def refresh(self, _obj):
            pass

    db = _FakeVdaDb()

    # Historical closed pairing [08:00, 12:00)
    a1 = await vda_service.create_assignment(
        db, org_id, actor_id,
        VehicleDriverAssignCreate(vehicle_id=veh1_id, driver_id=drv1_id, assigned_at=t0, unassigned_at=t1),
    )
    # Historical overlapping pairing on SAME vehicle [10:00, 14:00) -> 409
    with pytest.raises(HTTPException) as hist_veh_exc:
        await vda_service.create_assignment(
            db, org_id, actor_id,
            VehicleDriverAssignCreate(
                vehicle_id=veh1_id,
                driver_id=drv2_id,
                assigned_at=t0 + datetime.timedelta(hours=2),
                unassigned_at=t1 + datetime.timedelta(hours=2),
            ),
        )
    assert hist_veh_exc.value.status_code == 409

    # Touching subsequent pairing [12:00, 16:00) succeeds
    a2 = await vda_service.create_assignment(
        db, org_id, actor_id,
        VehicleDriverAssignCreate(vehicle_id=veh1_id, driver_id=drv2_id, assigned_at=t1, unassigned_at=t2),
    )

    # Editing a1 end time past 12:00 into 13:00 overlaps a2 -> 409
    with pytest.raises(HTTPException) as edit_hist_exc:
        await vda_service.end_assignment(
            db, org_id, a1.id, VehicleDriverEndRequest(unassigned_at=t1 + datetime.timedelta(hours=1)),
        )
    assert edit_hist_exc.value.status_code == 409

    # Editing a2 start time back into 11:00 overlaps a1 -> 409
    with pytest.raises(HTTPException) as upd_hist_exc:
        await vda_service.update_assignment(
            db, org_id, a2.id, VehicleDriverAssignUpdate(assigned_at=t1 - datetime.timedelta(hours=1)),
        )
    assert upd_hist_exc.value.status_code == 409

    # Bulk CSV rejects intra-batch overlapping historical driver assignment while allowing non-overlapping
    bulk_res = await vda_service.bulk_create_assignments(
        db,
        org_id,
        actor_id,
        [
            VehicleDriverBulkItem(
                vehicle_registration="HR55AQ8019",
                driver_zolexora_id="DRV-1",
                assigned_at=(t1 + datetime.timedelta(hours=1)).isoformat(),
                unassigned_at=(t2 + datetime.timedelta(hours=1)).isoformat(),
            ),
            VehicleDriverBulkItem(
                vehicle_registration="HR55AQ8019",
                driver_zolexora_id="DRV-2",
                assigned_at=(t1 + datetime.timedelta(hours=2)).isoformat(),
                unassigned_at=(t2 + datetime.timedelta(hours=2)).isoformat(),
            ),
        ],
    )
    assert bulk_res.succeeded == 1
    assert bulk_res.failed == 1
    assert bulk_res.errors[0].row == 2
    assert "conflict" in bulk_res.errors[0].error.lower()


@pytest.mark.asyncio
async def test_bulk_confirm_rejects_overlapping_bookings_for_same_vehicle(monkeypatch):
    org_id = uuid.uuid4()
    user_id = uuid.uuid4()
    cust_id = uuid.uuid4()
    rate_id = uuid.uuid4()
    veh = SimpleNamespace(id=uuid.uuid4(), organisation_id=org_id, registration_number="HR55AP8407", operating_unit_id=None, vendor_id=None)
    t0 = datetime.datetime(2026, 12, 12, 9, 0, tzinfo=datetime.timezone.utc)

    b1 = SimpleNamespace(
        id=uuid.uuid4(),
        booking_number="BK-2026-000001",
        service_provider_id=org_id,
        customer_id=cust_id,
        booking_type="ETS",
        status=BookingStatus.DRAFT,
        rate_card_version_id=rate_id,
        audit_timestamps=[],
        source="BULK_CSV",
        parent_booking_id=None,
        duty_start_time=t0,
        duty_end_time=t0 + datetime.timedelta(hours=3),
        default_vehicle_id=veh.id,
        vehicle_requirements={"vehicle_registration_number": "HR55AP8407"},
        operational_instructions=None,
    )
    b2 = SimpleNamespace(
        id=uuid.uuid4(),
        booking_number="BK-2026-000002",
        service_provider_id=org_id,
        customer_id=cust_id,
        booking_type="ETS",
        status=BookingStatus.DRAFT,
        rate_card_version_id=rate_id,
        audit_timestamps=[],
        source="BULK_CSV",
        parent_booking_id=None,
        duty_start_time=t0 + datetime.timedelta(hours=1),
        duty_end_time=t0 + datetime.timedelta(hours=4),
        default_vehicle_id=veh.id,
        vehicle_requirements={"vehicle_registration_number": "HR55AP8407"},
        operational_instructions=None,
    )
    by_id = {b1.id: b1, b2.id: b2}

    async def allow_quota(*_args, **_kwargs):
        return None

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
            if "FROM vehicles" in sql:
                return _DualResult([veh])
            if "FROM bookings" in sql:
                return _DualResult(list(by_id.values()))
            return _DualResult([])

        def add(self, _obj):
            pass

        async def flush(self):
            pass

        async def commit(self):
            pass

    async def _noop(*_a, **_k):
        return None

    async def _noop_scope(*_a, **_k):
        return SimpleNamespace(is_ou_restricted=False, operating_unit_ids=frozenset(), driver_id=None, customer_id=None, vendor_id=None)

    async def _fake_rc(*_a, **_k):
        return SimpleNamespace(id=uuid.uuid4()), SimpleNamespace(id=rate_id)

    monkeypatch.setattr(bookings_service, "resolve_operational_scope", _noop_scope)
    monkeypatch.setattr(bookings_service, "ensure_booking_access", _noop)
    monkeypatch.setattr(bookings_service, "ensure_vehicle_access", _noop)
    monkeypatch.setattr(bookings_service, "resolve_driver_for_vehicle", _noop)
    monkeypatch.setattr(bookings_service, "select_rate_card_version", _fake_rc)
    monkeypatch.setattr(bookings_service, "record_audit", lambda *_a, **_k: None)
    monkeypatch.setattr(bookings_service, "ensure_quota_capacity", allow_quota)

    ctx = SimpleNamespace(organisation_id=org_id, user_id=user_id, is_commander=True, db=_FakeDb())
    with pytest.raises(HTTPException) as exc:
        await bookings_service.bulk_confirm_bookings(
            ctx,
            BookingBulkActionRequest(booking_ids=[b1.id, b2.id], create_duties=True),
        )
    assert exc.value.status_code == 409
    assert "overlap" in str(exc.value.detail).lower()
