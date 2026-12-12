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
