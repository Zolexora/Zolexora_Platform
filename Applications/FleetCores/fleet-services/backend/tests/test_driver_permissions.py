import uuid
from types import SimpleNamespace
import pytest
from fastapi import HTTPException

from app.modules.fleet.drivers import routes as driver_routes
from app.modules.operations.access_scope import (
    OperationalScope,
    ensure_staff_duty_permission,
)
from app.modules.operations.duties import service as duties_service
from app.modules.operations.duties.schemas import DutyBulkDispatchRequest, DutyUpdateRequest


def test_ensure_staff_duty_permission_blocks_persona_for_staff_writes():
    driver_scope = OperationalScope(
        is_unrestricted=False,
        driver_id=uuid.uuid4(),
    )
    driver_ctx = SimpleNamespace(
        is_commander=False,
        role_code="driver",
        has_permission=lambda perm: perm == "operations.duties.view",
    )

    # Read path may pass allow_persona=True
    ensure_staff_duty_permission(
        driver_ctx,
        driver_scope,
        "operations.duties.view",
        allow_persona=True,
    )

    # Staff write path (default allow_persona=False) must reject driver without staff permission
    with pytest.raises(HTTPException) as exc:
        ensure_staff_duty_permission(
            driver_ctx,
            driver_scope,
            "operations.dispatch.assign",
            "operations.duties.edit",
        )
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_driver_cannot_bulk_dispatch_or_update_duty(monkeypatch):
    driver_scope = OperationalScope(
        is_unrestricted=False,
        driver_id=uuid.uuid4(),
    )
    driver_ctx = SimpleNamespace(
        db=SimpleNamespace(),
        organisation_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        is_commander=False,
        role_code="driver",
        has_permission=lambda perm: perm == "operations.duties.view",
    )

    async def _driver_scope(*_args, **_kwargs):
        return driver_scope

    monkeypatch.setattr(duties_service, "resolve_operational_scope", _driver_scope)

    with pytest.raises(HTTPException) as exc1:
        await duties_service.bulk_dispatch_duties(
            driver_ctx,
            DutyBulkDispatchRequest(duty_ids=[uuid.uuid4()]),
        )
    assert exc1.value.status_code == 403

    with pytest.raises(HTTPException) as exc2:
        await duties_service.update_duty(
            driver_ctx,
            uuid.uuid4(),
            DutyUpdateRequest(notes="Driver attempt"),
        )
    assert exc2.value.status_code == 403


@pytest.mark.asyncio
async def test_get_my_driver_resolves_via_zolexora_id(monkeypatch):
    expected_driver = SimpleNamespace(id=uuid.uuid4(), zolexora_id="ZX-DRV-101")
    captured = {}

    async def _fake_find(db, org_id, email, phone, zolexora_id=None):
        captured["args"] = (org_id, email, phone, zolexora_id)
        return expected_driver

    monkeypatch.setattr(driver_routes, "find_driver_for_caller", _fake_find)

    ctx = SimpleNamespace(
        organisation_id=uuid.uuid4(),
        email=None,
        phone_number=None,
        zolexora_id="ZX-DRV-101",
    )
    res = await driver_routes.get_my_driver(ctx=ctx, db=SimpleNamespace())
    assert res is expected_driver
    assert captured["args"] == (ctx.organisation_id, None, None, "ZX-DRV-101")
