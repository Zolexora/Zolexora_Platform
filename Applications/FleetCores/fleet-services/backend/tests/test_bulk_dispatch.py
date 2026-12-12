import datetime
import uuid
from types import SimpleNamespace
import pytest
from fastapi import HTTPException

from app.modules.operations.duties import service as duties_service
from app.modules.operations.duties.routes import router as duties_router
from app.modules.operations.duties.models import DutyStatus
from app.modules.operations.duties.schemas import DutyBulkDispatchRequest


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
async def test_bulk_dispatch_duties_dispatches_eligible_and_skips_ineligible(monkeypatch):
    org_id = uuid.uuid4()
    user_id = uuid.uuid4()
    driver_id = uuid.uuid4()
    vehicle_id = uuid.uuid4()
    booking_id = uuid.uuid4()

    d_assigned = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=org_id,
        booking_id=booking_id,
        duty_number="DT-2026-000001",
        status=DutyStatus.ASSIGNED,
        driver_id=driver_id,
        vehicle_id=vehicle_id,
        dispatched_at=None,
        dispatched_by_user_id=None,
    )
    d_accepted = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=org_id,
        booking_id=booking_id,
        duty_number="DT-2026-000002",
        status=DutyStatus.ACCEPTED,
        driver_id=driver_id,
        vehicle_id=vehicle_id,
        dispatched_at=None,
        dispatched_by_user_id=None,
    )
    d_unassigned = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=org_id,
        booking_id=booking_id,
        duty_number="DT-2026-000003",
        status=DutyStatus.UNASSIGNED,
        driver_id=None,
        vehicle_id=vehicle_id,
        dispatched_at=None,
        dispatched_by_user_id=None,
    )
    d_missing_driver = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=org_id,
        booking_id=booking_id,
        duty_number="DT-2026-000004",
        status=DutyStatus.ASSIGNED,
        driver_id=None,
        vehicle_id=vehicle_id,
        dispatched_at=None,
        dispatched_by_user_id=None,
    )

    duties = [d_assigned, d_accepted, d_unassigned, d_missing_driver]

    class _FakeDb:
        def __init__(self):
            self.commits = 0
            self.added = []

        async def execute(self, _stmt):
            return _ScalarResult(duties)

        def add(self, obj):
            self.added.append(obj)

        async def commit(self):
            self.commits += 1

    fake_db = _FakeDb()
    ctx = SimpleNamespace(
        db=fake_db,
        organisation_id=org_id,
        user_id=user_id,
        has_permission=lambda perm: perm == "operations.dispatch.assign",
    )

    async def _noop_scope(*_args, **_kwargs):
        return SimpleNamespace(is_unrestricted=True, is_persona_scoped=False, unit_ids=set())

    async def _allow_access(*_args, **_kwargs):
        return None

    ws_events = []
    pushes = []
    notified = []

    async def _fake_ws(oid, event, payload):
        ws_events.append((oid, event, payload))

    async def _fake_push(_ctx, duty, event):
        pushes.append((duty.id, event))

    async def _fake_notify(_db, duty, **kwargs):
        notified.append((duty.id, kwargs.get("stage")))
        return {}

    monkeypatch.setattr(duties_service, "resolve_operational_scope", _noop_scope)
    monkeypatch.setattr(duties_service, "ensure_duty_access", _allow_access)
    monkeypatch.setattr(duties_service.ws_manager, "broadcast_to_org", _fake_ws)
    monkeypatch.setattr(duties_service, "_push_to_driver", _fake_push)
    monkeypatch.setattr(duties_service, "notify_passengers_for_duty", _fake_notify)

    res = await duties_service.bulk_dispatch_duties(
        ctx,
        DutyBulkDispatchRequest(duty_ids=[d.id for d in duties]),
    )

    assert res.dispatched_count == 2
    assert res.skipped_count == 2
    assert res.duty_ids == [d_assigned.id, d_accepted.id]
    assert len(res.skipped_reasons) == 2
    assert "UNASSIGNED" in res.skipped_reasons[0]
    assert "assign both driver and vehicle" in res.skipped_reasons[1]

    assert d_assigned.status == DutyStatus.DISPATCHED
    assert d_accepted.status == DutyStatus.DISPATCHED
    assert isinstance(d_assigned.dispatched_at, datetime.datetime)
    assert d_assigned.dispatched_by_user_id == user_id
    assert d_unassigned.status == DutyStatus.UNASSIGNED
    assert d_missing_driver.status == DutyStatus.ASSIGNED

    assert fake_db.commits == 2
    assert len(ws_events) == 1
    assert ws_events[0][1] == "duties.bulk_dispatched"
    assert len(pushes) == 2
    assert len(notified) == 2


@pytest.mark.asyncio
async def test_bulk_dispatch_duties_requires_permission(monkeypatch):
    ctx = SimpleNamespace(
        db=SimpleNamespace(),
        organisation_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        has_permission=lambda _perm: False,
    )

    async def _noop_scope(*_args, **_kwargs):
        return SimpleNamespace(is_unrestricted=True, is_persona_scoped=False, unit_ids=set())

    monkeypatch.setattr(duties_service, "resolve_operational_scope", _noop_scope)

    with pytest.raises(HTTPException) as exc:
        await duties_service.bulk_dispatch_duties(
            ctx,
            DutyBulkDispatchRequest(duty_ids=[uuid.uuid4()]),
        )
    assert exc.value.status_code == 403


def test_bulk_dispatch_route_registered():
    paths = {(getattr(r, "path", None), tuple(sorted(getattr(r, "methods", None) or []))) for r in duties_router.routes}
    assert ("/api/v1/duties/bulk-dispatch", ("POST",)) in paths
