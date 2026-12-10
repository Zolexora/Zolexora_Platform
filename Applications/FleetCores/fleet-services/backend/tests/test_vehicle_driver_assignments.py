import datetime
import uuid
from types import SimpleNamespace
import pytest
from fastapi import HTTPException

from app.modules.operations.duties import service as duty_service
from app.modules.operations.duties.schemas import DutyAssignRequest, DutyStatus
from app.modules.operations.vehicle_driver_assignments import service as vda_service
from app.modules.operations.vehicle_driver_assignments.models import VehicleDriverAssignment
from app.modules.operations.vehicle_driver_assignments.schemas import (
    VehicleDriverAssignCreate,
    VehicleDriverAssignUpdate,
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


@pytest.mark.asyncio
async def test_vehicle_driver_assignment_auto_timestamp_handover_and_edit():
    org_id = uuid.uuid4()
    actor_id = uuid.uuid4()
    veh1_id = uuid.uuid4()
    veh2_id = uuid.uuid4()
    drv1_id = uuid.uuid4()
    drv2_id = uuid.uuid4()

    now = datetime.datetime(2026, 12, 10, 8, 0, tzinfo=datetime.timezone.utc)
    later = datetime.datetime(2026, 12, 10, 14, 0, tzinfo=datetime.timezone.utc)
    edited_start = datetime.datetime(2026, 12, 10, 7, 30, tzinfo=datetime.timezone.utc)

    vehicles = {
        veh1_id: SimpleNamespace(id=veh1_id, organisation_id=org_id, registration_number="KA01AB1234", vehicle_type="SEDAN", custom_vehicle_type=None),
        veh2_id: SimpleNamespace(id=veh2_id, organisation_id=org_id, registration_number="KA01CD5678", vehicle_type="SUV", custom_vehicle_type=None),
    }
    drivers = {
        drv1_id: SimpleNamespace(id=drv1_id, organisation_id=org_id, full_name="Ravi Kumar", phone="+919900001111", zolexora_id="DRV-1"),
        drv2_id: SimpleNamespace(id=drv2_id, organisation_id=org_id, full_name="Suresh Nair", phone="+919900002222", zolexora_id="DRV-2"),
    }
    assignments: list[VehicleDriverAssignment] = []

    class _FakeDb:
        async def execute(self, stmt):
            sql = str(stmt)
            params = stmt.compile().params
            if "FROM vehicles" in sql:
                for v in params.values():
                    if isinstance(v, (list, tuple, set)):
                        return _ScalarResult([vehicles[i] for i in v if i in vehicles])
                vid = next((v for v in params.values() if isinstance(v, uuid.UUID) and v in vehicles), None)
                return _ScalarResult([vehicles[vid]] if vid else list(vehicles.values()))
            if "FROM drivers" in sql:
                for v in params.values():
                    if isinstance(v, (list, tuple, set)):
                        return _ScalarResult([drivers[i] for i in v if i in drivers])
                did = next((v for v in params.values() if isinstance(v, uuid.UUID) and v in drivers), None)
                return _ScalarResult([drivers[did]] if did else list(drivers.values()))
            if "FROM vehicle_driver_assignments" in sql:
                if "id !=" in sql:
                    excluded_id = params.get("id_1")
                    matches = [
                        a for a in assignments
                        if a.id != excluded_id
                        and a.unassigned_at is None
                        and (a.vehicle_id in params.values() or a.driver_id in params.values())
                    ]
                    return _ScalarResult(matches)
                if "WHERE vehicle_driver_assignments.id =" in sql:
                    aid = params.get("id_1")
                    return _ScalarResult([a for a in assignments if a.id == aid])
                # Active conflict lookup during create
                matches = [
                    a for a in assignments
                    if a.unassigned_at is None
                    and (a.vehicle_id in params.values() or a.driver_id in params.values())
                ]
                return _ScalarResult(matches)
            return _ScalarResult([])

        def add(self, obj):
            if getattr(obj, "id", None) is None:
                obj.id = uuid.uuid4()
            obj.created_at = getattr(obj, "created_at", None) or now
            obj.updated_at = getattr(obj, "updated_at", None) or now
            assignments.append(obj)

        async def flush(self):
            pass

        async def commit(self):
            pass

        async def refresh(self, _obj):
            pass

        async def delete(self, obj):
            assignments.remove(obj)

    db = _FakeDb()

    # 1. Create with auto timestamp (assigned_at omitted)
    a1 = await vda_service.create_assignment(
        db,
        org_id,
        actor_id,
        VehicleDriverAssignCreate(vehicle_id=veh1_id, driver_id=drv1_id, notes="Morning shift"),
    )
    assert a1.is_active is True
    assert a1.assigned_at is not None
    assert a1.vehicle_registration == "KA01AB1234"
    assert a1.driver_name == "Ravi Kumar"

    # Normalize a1.assigned_at to `now` via edit so handover timestamps are deterministic
    edited = await vda_service.update_assignment(
        db,
        org_id,
        a1.id,
        VehicleDriverAssignUpdate(assigned_at=edited_start, notes="Adjusted start time"),
    )
    assert edited.assigned_at == edited_start
    assert edited.notes == "Adjusted start time"

    # 2. Invalid edit where unassigned_at < assigned_at fails with 400
    with pytest.raises(HTTPException) as bad_ts:
        await vda_service.update_assignment(
            db,
            org_id,
            a1.id,
            VehicleDriverAssignUpdate(unassigned_at=edited_start - datetime.timedelta(minutes=5)),
        )
    assert bad_ts.value.status_code == 400

    # 3. Handover: assign veh1_id to drv2_id at `later` -> auto-closes a1 at `later`
    a2 = await vda_service.create_assignment(
        db,
        org_id,
        actor_id,
        VehicleDriverAssignCreate(vehicle_id=veh1_id, driver_id=drv2_id, assigned_at=later),
    )
    assert a2.is_active is True
    assert assignments[0].unassigned_at == later

    # 4. End active assignment with timestamp
    ended = await vda_service.end_assignment(
        db,
        org_id,
        a2.id,
        VehicleDriverEndRequest(unassigned_at=later + datetime.timedelta(hours=4)),
    )
    assert ended.is_active is False
    assert ended.unassigned_at == later + datetime.timedelta(hours=4)

    # Suppress unused warning on veh2_id
    assert veh2_id in vehicles


@pytest.mark.asyncio
async def test_assign_duty_auto_resolves_driver_from_vehicle_pairing(monkeypatch):
    org_id = uuid.uuid4()
    user_id = uuid.uuid4()
    duty_id = uuid.uuid4()
    veh_id = uuid.uuid4()
    paired_driver_id = uuid.uuid4()

    duty = SimpleNamespace(
        id=duty_id,
        duty_number="DTY-2026-00000001",
        organisation_id=org_id,
        booking_id=uuid.uuid4(),
        status=DutyStatus.UNASSIGNED,
        scheduled_start_time=datetime.datetime(2026, 12, 10, 10, 0, tzinfo=datetime.timezone.utc),
        driver_id=None,
        vehicle_id=None,
        supervisor_id=None,
        supervisor_name=None,
        supervisor_phone=None,
    )

    async def fake_get(_ctx, _duty_id, *, scope=None):
        return duty

    async def fake_ensure(_ctx, _model, _entity_id, _label):
        return SimpleNamespace(id=_entity_id)

    async def fake_ensure_vehicle(_ctx, _vehicle_id, *, scope=None):
        return SimpleNamespace(id=_vehicle_id)

    async def fake_resolve(_db, _org_id, _vehicle_id, *, at_time=None):
        if _vehicle_id == veh_id:
            return SimpleNamespace(driver_id=paired_driver_id)
        return None

    async def fake_commit_and_broadcast(_ctx, target_duty, _event):
        return target_duty

    monkeypatch.setattr(duty_service, "_get", fake_get)
    monkeypatch.setattr(duty_service, "_ensure_in_org", fake_ensure)
    monkeypatch.setattr(duty_service, "_ensure_vehicle_in_scope", fake_ensure_vehicle)
    monkeypatch.setattr(duty_service, "_audit", lambda *args, **kwargs: None)
    monkeypatch.setattr(duty_service, "resolve_driver_for_vehicle", fake_resolve)
    monkeypatch.setattr(duty_service, "_commit_and_broadcast", fake_commit_and_broadcast)

    ctx = SimpleNamespace(organisation_id=org_id, user_id=user_id, is_commander=True, db=SimpleNamespace())

    # Assigning vehicle without specifying driver_id resolves paired driver automatically
    res = await duty_service.assign_duty(ctx, duty_id, DutyAssignRequest(vehicle_id=veh_id))
    assert res.vehicle_id == veh_id
    assert res.driver_id == paired_driver_id
    assert res.status == DutyStatus.ASSIGNED

    # Assigning an unpaired vehicle without driver_id raises 422
    with pytest.raises(HTTPException) as exc:
        await duty_service.assign_duty(ctx, duty_id, DutyAssignRequest(vehicle_id=uuid.uuid4()))
    assert exc.value.status_code == 422
