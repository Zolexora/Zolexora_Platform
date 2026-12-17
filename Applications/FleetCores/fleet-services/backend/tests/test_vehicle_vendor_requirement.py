import uuid

import pytest
from pydantic import ValidationError

from app.modules.fleet.vehicles.schemas import VehicleBulkCreateItem, VehicleCreate, VehicleUpdate


def test_vehicle_create_requires_vendor_id():
    with pytest.raises(ValidationError):
        VehicleCreate(registration_number="KA01AB1234")

    created = VehicleCreate(registration_number="KA01AB1234", vendor_id=uuid.uuid4())
    assert created.vendor_id


def test_bulk_vehicle_create_requires_vendor_reference():
    with pytest.raises(ValidationError, match="Vendor code or Vendor Zolexora ID is required"):
        VehicleBulkCreateItem(registration_number="KA01AB1234")

    item = VehicleBulkCreateItem(registration_number="KA01AB1234", vendor_code="SUP-1")
    assert item.vendor_code == "SUP-1"


def test_vehicle_update_allows_omitted_vendor_but_rejects_explicit_null():
    assert VehicleUpdate(registration_number="KA01AB1234").model_dump(exclude_unset=True) == {
        "registration_number": "KA01AB1234"
    }
    assert VehicleUpdate(vendor_id=uuid.uuid4()).vendor_id
    with pytest.raises(ValidationError, match="Vendor is required and cannot be cleared"):
        VehicleUpdate(vendor_id=None)


@pytest.mark.asyncio
async def test_update_vehicle_prefers_valid_vendor_id_over_blank_vendor_code(monkeypatch):
    from types import SimpleNamespace
    from fastapi import HTTPException
    from app.modules.fleet.vehicles import service as vehicle_service

    org_id = uuid.uuid4()
    old_vendor_id = uuid.uuid4()
    new_vendor_id = uuid.uuid4()
    vehicle = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=org_id,
        vendor_id=old_vendor_id,
        operating_unit_id=None,
        registration_number="KA01AB1234",
    )

    class _FakeScalarResult:
        def __init__(self, obj):
            self._obj = obj

        def first(self):
            return self._obj

    class _FakeExecResult:
        def __init__(self, obj):
            self._obj = obj

        def scalars(self):
            return _FakeScalarResult(self._obj)

    class _FakeDb:
        def __init__(self):
            self.added = []
            self.committed = False

        async def execute(self, _stmt):
            return _FakeExecResult(vehicle)

        def add(self, obj):
            self.added.append(obj)

        async def commit(self):
            self.committed = True

        async def refresh(self, _obj):
            pass

    async def fake_check_unique(*_args, **_kwargs):
        return None

    async def fake_resolve_vendor(_org_id, vendor_id, vendor_code, vendor_zid, _db):
        if vendor_id == new_vendor_id:
            return new_vendor_id
        if vendor_code and vendor_code.strip():
            return new_vendor_id
        if vendor_zid and vendor_zid.strip():
            return new_vendor_id
        return None

    async def fake_hydrate(vehicles, _db):
        return vehicles

    monkeypatch.setattr(vehicle_service, "_check_unique_fields", fake_check_unique)
    monkeypatch.setattr(vehicle_service, "_resolve_vendor_id", fake_resolve_vendor)
    monkeypatch.setattr(vehicle_service, "_hydrate_vehicles", fake_hydrate)

    db = _FakeDb()
    updated = await vehicle_service.update_vehicle(
        org_id,
        vehicle.id,
        uuid.uuid4(),
        VehicleUpdate(vendor_id=new_vendor_id, vendor_code=""),
        db,
    )
    assert updated.vendor_id == new_vendor_id
    assert db.committed is True

    with pytest.raises(HTTPException) as exc:
        await vehicle_service.update_vehicle(
            org_id,
            vehicle.id,
            uuid.uuid4(),
            VehicleUpdate(vendor_code=""),
            db,
        )
    assert exc.value.status_code == 422
