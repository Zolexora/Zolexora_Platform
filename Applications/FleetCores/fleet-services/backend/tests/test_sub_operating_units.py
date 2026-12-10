import uuid
from types import SimpleNamespace
import pytest
from fastapi import HTTPException

from app.modules.operations.operating_units.schemas import (
    OperatingUnitCreate,
    OperatingUnitUpdate,
)
from app.modules.operations.operating_units.service import OperatingUnitService


@pytest.mark.asyncio
async def test_sub_operating_unit_creation_and_hierarchy_validation():
    org_id = uuid.uuid4()
    parent_id = uuid.uuid4()
    sub_id = uuid.uuid4()
    grandchild_id = uuid.uuid4()

    store = {
        parent_id: SimpleNamespace(
            id=parent_id,
            organisation_id=org_id,
            code="MUM-HQ",
            name="Mumbai HQ",
            status="ACTIVE",
            parent_operating_unit_id=None,
        ),
        sub_id: SimpleNamespace(
            id=sub_id,
            organisation_id=org_id,
            code="MUM-SUB-1",
            name="Mumbai Airport",
            status="ACTIVE",
            parent_operating_unit_id=parent_id,
        ),
        grandchild_id: SimpleNamespace(
            id=grandchild_id,
            organisation_id=org_id,
            code="MUM-T2",
            name="Terminal 2 Desk",
            status="ACTIVE",
            parent_operating_unit_id=sub_id,
        ),
    }

    class _FakeOuRepo:
        async def get_by_id(self, ou_id):
            return store.get(ou_id)

        async def create(self, **kwargs):
            new_id = uuid.uuid4()
            obj = SimpleNamespace(id=new_id, organisation_id=org_id, **kwargs)
            store[new_id] = obj
            return obj

        async def update(self, ou_id, **kwargs):
            obj = store.get(ou_id)
            if not obj:
                return None
            for k, v in kwargs.items():
                setattr(obj, k, v)
            return obj

        async def list_units(self, parent_operating_unit_id=None, limit=500):
            items = list(store.values())
            if parent_operating_unit_id is not None:
                items = [
                    u for u in items if u.parent_operating_unit_id == parent_operating_unit_id
                ]
            return items[:limit]

    service = OperatingUnitService.__new__(OperatingUnitService)
    service.ou_repo = _FakeOuRepo()

    # Valid sub operating unit creation
    created = await service.create_operating_unit(
        OperatingUnitCreate(
            code="MUM-SUB-2",
            name="Mumbai BKC",
            parent_operating_unit_id=parent_id,
        )
    )
    assert created.parent_operating_unit_id == parent_id

    # Filter list by parent_operating_unit_id
    children = await service.list_operating_units(parent_operating_unit_id=parent_id)
    assert {c.code for c in children} == {"MUM-SUB-1", "MUM-SUB-2"}

    # Missing parent returns 404
    with pytest.raises(HTTPException) as missing_exc:
        await service.create_operating_unit(
            OperatingUnitCreate(
                code="ORPHAN",
                name="Orphan Sub Unit",
                parent_operating_unit_id=uuid.uuid4(),
            )
        )
    assert missing_exc.value.status_code == 404

    # Self-parenting returns 400
    with pytest.raises(HTTPException) as self_exc:
        await service.update_operating_unit(
            parent_id,
            OperatingUnitUpdate(parent_operating_unit_id=parent_id),
        )
    assert self_exc.value.status_code == 400

    # Circular hierarchy (setting parent_id's parent to grandchild_id) returns 400
    with pytest.raises(HTTPException) as cycle_exc:
        await service.update_operating_unit(
            parent_id,
            OperatingUnitUpdate(parent_operating_unit_id=grandchild_id),
        )
    assert cycle_exc.value.status_code == 400

    # Clearing parent promotes sub-unit back to top-level
    promoted = await service.update_operating_unit(
        sub_id,
        OperatingUnitUpdate(parent_operating_unit_id=None),
    )
    assert promoted.parent_operating_unit_id is None
