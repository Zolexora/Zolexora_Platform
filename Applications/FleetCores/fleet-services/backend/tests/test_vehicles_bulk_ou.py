import uuid
from types import SimpleNamespace
import pytest

from app.modules.fleet.vehicles import service as vehicles_service
from app.modules.fleet.vehicles.schemas import VehicleBulkEditItem


class _ScalarResult:
    def __init__(self, rows):
        self._rows = list(rows)

    def scalars(self):
        return self

    def all(self):
        return list(self._rows)


@pytest.mark.asyncio
async def test_bulk_update_vehicles_rejects_noop_rows_and_updates_operating_unit():
    org_id = uuid.uuid4()
    actor_id = uuid.uuid4()
    parent_ou_id = uuid.uuid4()
    sub_ou_id = uuid.uuid4()

    vehicle = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=org_id,
        registration_number="HR55AR9632",
        operating_unit_id=None,
        vendor_id=None,
    )
    parent_ou = SimpleNamespace(
        id=parent_ou_id,
        organisation_id=org_id,
        code="DELHI-NCR",
        name="DELHI-NCR",
        parent_operating_unit_id=None,
        status="ACTIVE",
    )
    sub_ou = SimpleNamespace(
        id=sub_ou_id,
        organisation_id=org_id,
        code="AIR INDIA T-3 PARKING",
        name="AIR INDIA T-3 PARKING",
        parent_operating_unit_id=parent_ou_id,
        status="ACTIVE",
    )

    added: list[object] = []
    commits = 0

    class _FakeDb:
        async def execute(self, stmt):
            sql = str(stmt)
            if "SELECT vehicles.fastag_id" in sql or "SELECT vehicles.gps_device_id" in sql:
                return _ScalarResult([])
            if "FROM vehicles" in sql:
                return _ScalarResult([vehicle])
            if "FROM vendors" in sql:
                return _ScalarResult([])
            if "FROM operating_units" in sql:
                return _ScalarResult([parent_ou, sub_ou])
            return _ScalarResult([])

        def add(self, obj):
            added.append(obj)

        async def commit(self):
            nonlocal commits
            commits += 1

    db = _FakeDb()

    noop_res = await vehicles_service.bulk_update_vehicles(
        org_id=org_id,
        actor_id=actor_id,
        items=[VehicleBulkEditItem(registration_number="HR55AR9632")],
        db=db,
    )
    assert noop_res.succeeded == 0
    assert noop_res.failed == 1
    assert "No updatable fields provided" in noop_res.errors[0]["error"]
    assert commits == 0
    assert vehicle.operating_unit_id is None

    ou_res = await vehicles_service.bulk_update_vehicles(
        org_id=org_id,
        actor_id=actor_id,
        items=[
            VehicleBulkEditItem(
                registration_number="HR55AR9632",
                operating_unit_code="DELHI-NCR",
                sub_operating_unit_code="AIR INDIA T-3 PARKING",
            )
        ],
        db=db,
    )
    assert ou_res.succeeded == 1
    assert ou_res.failed == 0
    assert commits == 1
    assert vehicle.operating_unit_id == sub_ou_id


@pytest.mark.asyncio
async def test_cross_unit_vehicle_directory_and_transfer_workflow(monkeypatch):
    import datetime
    from fastapi import HTTPException
    from app.modules.fleet.vehicles.models import VehicleTransferRequest
    from app.modules.fleet.vehicles.schemas import VehicleTransferRequestCreate, VehicleTransferReviewRequest
    from app.modules.operations.access_scope import OperationalScope

    org_id = uuid.uuid4()
    sup_a_id = uuid.uuid4()
    sup_b_id = uuid.uuid4()
    approver_id = uuid.uuid4()
    ou_a = uuid.uuid4()
    ou_b = uuid.uuid4()
    now = datetime.datetime(2026, 12, 12, 8, 30, tzinfo=datetime.timezone.utc)

    ou_a_obj = SimpleNamespace(id=ou_a, organisation_id=org_id, code="UNIT-A", name="Unit A", parent_operating_unit_id=None, status="ACTIVE")
    ou_b_obj = SimpleNamespace(id=ou_b, organisation_id=org_id, code="UNIT-B", name="Unit B", parent_operating_unit_id=None, status="ACTIVE")
    veh_a = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=org_id,
        vendor_id=uuid.uuid4(),
        operating_unit_id=ou_a,
        registration_number="HR55AP8407",
        vehicle_type="SEDAN",
        custom_vehicle_type=None,
        ownership_type="OWNED",
        make="Maruti",
        model="Dzire",
        year=2024,
        fuel_type="CNG",
        payload_capacity_kg=None,
        volume_cft=None,
        odometer_km=0,
        fastag_id=None,
        gps_device_id=None,
        rc_number=None,
        rc_expiry=None,
        fitness_expiry=None,
        permit_expiry=None,
        insurance_expiry=None,
        puc_expiry=None,
        status="AVAILABLE",
        documents={},
        created_at=now,
        updated_at=now,
    )
    veh_b = SimpleNamespace(**{**veh_a.__dict__, "id": uuid.uuid4(), "operating_unit_id": ou_b, "registration_number": "HR55BE4567"})
    transfers: list[VehicleTransferRequest] = []

    class _FakeExec:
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
            params = stmt.compile().params
            if "FROM vehicle_transfer_requests" in sql:
                if "vehicle_transfer_requests.id =" in sql:
                    tid = next((v for v in params.values() if isinstance(v, uuid.UUID) and v != org_id), None)
                    return _FakeExec([t for t in transfers if t.id == tid])
                if "status =" in sql or "PENDING" in sql:
                    return _FakeExec([t for t in transfers if t.status == "PENDING"])
                return _FakeExec(list(transfers))
            if "FROM operating_units" in sql:
                if "operating_units.id =" in sql:
                    ou_id = next((v for v in params.values() if isinstance(v, uuid.UUID) and v != org_id), None)
                    return _FakeExec([o for o in (ou_a_obj, ou_b_obj) if o.id == ou_id])
                return _FakeExec([ou_a_obj, ou_b_obj])
            if "FROM vehicles" in sql:
                if "vehicles.id =" in sql:
                    vid = next((v for v in params.values() if isinstance(v, uuid.UUID) and v != org_id), None)
                    return _FakeExec([v for v in (veh_a, veh_b) if v.id == vid])
                if "operating_unit_id IN" in sql:
                    return _FakeExec([veh_a])
                return _FakeExec([veh_a, veh_b])
            return _FakeExec([])

        def add(self, obj):
            if isinstance(obj, VehicleTransferRequest):
                if getattr(obj, "created_at", None) is None:
                    obj.created_at = now
                if getattr(obj, "updated_at", None) is None:
                    obj.updated_at = now
                transfers.append(obj)

        async def commit(self):
            return None

        async def refresh(self, _obj):
            return None

    scope_a = OperationalScope(is_unrestricted=False, is_ou_restricted=True, operating_unit_ids=frozenset({ou_a}))
    scope_b = OperationalScope(is_unrestricted=False, is_ou_restricted=True, operating_unit_ids=frozenset({ou_b}))

    async def fake_scope(caller_ctx, _db):
        if caller_ctx.user_id == sup_a_id:
            return scope_a
        if caller_ctx.user_id == sup_b_id:
            return scope_b
        return scope_a

    monkeypatch.setattr(vehicles_service, "resolve_operational_scope", fake_scope)
    db = _FakeDb()

    sup_a_no_view_all = SimpleNamespace(organisation_id=org_id, user_id=sup_a_id, is_commander=False, role_code="supervisor", permissions={"fleet.vehicles.view"}, full_name="Sup A", zolexora_id="sup-a", email=None)
    sup_a_view_all = SimpleNamespace(organisation_id=org_id, user_id=sup_a_id, is_commander=False, role_code="supervisor", permissions={"fleet.vehicles.view", "fleet.vehicles.view_all", "fleet.vehicles.transfer_request"}, full_name="Sup A", zolexora_id="sup-a", email=None)
    sup_b = SimpleNamespace(organisation_id=org_id, user_id=sup_b_id, is_commander=False, role_code="supervisor", permissions={"fleet.vehicles.view", "fleet.vehicles.transfer_request"}, full_name="Sup B", zolexora_id="sup-b", email=None)
    global_approver = SimpleNamespace(organisation_id=org_id, user_id=approver_id, is_commander=False, role_code="fleet_lead", permissions={"fleet.vehicles.transfer_approve"}, full_name="Fleet Lead", zolexora_id="lead-1", email=None)

    # Without view_all, include_all_units=True is rejected (403)
    with pytest.raises(HTTPException) as deny_dir:
        await vehicles_service.list_vehicles(org_id, db, caller_ctx=sup_a_no_view_all, include_all_units=True)
    assert deny_dir.value.status_code == 403

    # With view_all, Unit A supervisor sees both vehicles, knows Unit B is out-of-scope (in_scope=False)
    all_rows = await vehicles_service.list_vehicles(org_id, db, caller_ctx=sup_a_view_all, include_all_units=True)
    by_reg = {r.registration_number: r for r in all_rows}
    assert by_reg["HR55AP8407"].in_scope is True
    assert by_reg["HR55BE4567"].in_scope is False
    assert by_reg["HR55BE4567"].operating_unit_label == "Unit B (UNIT-B)"

    # Sup A requests transfer of Unit B's vehicle into Unit A
    tr = await vehicles_service.create_transfer_request(
        org_id,
        sup_a_id,
        VehicleTransferRequestCreate(vehicle_id=veh_b.id, to_operating_unit_id=ou_a, reason="Need sedan for AI route"),
        db,
        caller_ctx=sup_a_view_all,
    )
    assert tr.status == "PENDING"
    assert tr.from_operating_unit_id == ou_b
    assert tr.to_operating_unit_id == ou_a

    # Sup A (requesting unit) cannot approve their own request (403)
    with pytest.raises(HTTPException) as self_approve:
        await vehicles_service.review_transfer_request(
            org_id,
            tr.id,
            sup_a_id,
            VehicleTransferReviewRequest(action="APPROVE"),
            db,
            caller_ctx=sup_a_view_all,
        )
    assert self_approve.value.status_code == 403

    # Sup B sees can_approve=True in queue and approves -> vehicle moves from Unit B to Unit A
    queue_b = await vehicles_service.list_transfer_requests(org_id, db, caller_ctx=sup_b)
    assert len(queue_b) == 1
    assert queue_b[0].can_approve is True

    approved = await vehicles_service.review_transfer_request(
        org_id,
        tr.id,
        sup_b_id,
        VehicleTransferReviewRequest(action="APPROVE", review_note="Handed over"),
        db,
        caller_ctx=sup_b,
    )
    assert approved.status == "APPROVED"
    assert veh_b.operating_unit_id == ou_a

    # Global approver permission can also approve a subsequent transfer
    tr2 = await vehicles_service.create_transfer_request(
        org_id,
        sup_b_id,
        VehicleTransferRequestCreate(vehicle_id=veh_b.id, to_operating_unit_id=ou_b, reason="Return to Unit B"),
        db,
        caller_ctx=sup_b,
    )
    approved2 = await vehicles_service.review_transfer_request(
        org_id,
        tr2.id,
        approver_id,
        VehicleTransferReviewRequest(action="APPROVE"),
        db,
        caller_ctx=global_approver,
    )
    assert approved2.status == "APPROVED"
    assert veh_b.operating_unit_id == ou_b
