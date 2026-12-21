import datetime
import uuid
from types import SimpleNamespace
import pytest
from fastapi import HTTPException

from app.modules.operations.bookings.enums import BookingStatus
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

    d_cancelled_booking = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=org_id,
        booking_id=uuid.uuid4(),
        duty_number="DT-2026-000005",
        status=DutyStatus.ASSIGNED,
        driver_id=driver_id,
        vehicle_id=vehicle_id,
        dispatched_at=None,
        dispatched_by_user_id=None,
    )

    duties = [d_assigned, d_accepted, d_unassigned, d_missing_driver, d_cancelled_booking]

    class _FakeDb:
        def __init__(self):
            self.commits = 0
            self.added = []
            self.calls = 0

        async def execute(self, _stmt):
            self.calls += 1
            if self.calls == 1:
                return _ScalarResult(duties)
            return _ScalarResult([
                (booking_id, BookingStatus.CONFIRMED),
                (d_cancelled_booking.booking_id, BookingStatus.CANCELLED),
            ])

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
    assert res.skipped_count == 3
    assert res.duty_ids == [d_assigned.id, d_accepted.id]
    assert len(res.skipped_reasons) == 3
    assert "UNASSIGNED" in res.skipped_reasons[0]
    assert "assign both driver and vehicle" in res.skipped_reasons[1]
    assert "CANCELLED" in res.skipped_reasons[2]
    assert d_cancelled_booking.status == DutyStatus.ASSIGNED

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


@pytest.mark.asyncio
async def test_bulk_complete_hides_unexpected_finance_error_details(monkeypatch, caplog):
    from app.modules.finance.invoices import routes as invoice_routes

    org_id = uuid.uuid4()
    duty_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    duty = SimpleNamespace(
        id=duty_id,
        organisation_id=org_id,
        booking_id=booking_id,
        duty_number="DT-2026-000099",
        status=DutyStatus.DISPATCHED,
    )
    booking = SimpleNamespace(id=booking_id)

    class _Result:
        def __init__(self, rows):
            self.rows = rows

        def scalars(self):
            return self

        def all(self):
            return self.rows

    class _NestedTransaction:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return False

    class _FakeDb:
        def __init__(self):
            self.calls = 0

        async def execute(self, _stmt):
            self.calls += 1
            return _Result(([duty], [], [booking])[self.calls - 1])

        def begin_nested(self):
            return _NestedTransaction()

    async def _noop(*_args, **_kwargs):
        return None

    def _noop_sync(*_args, **_kwargs):
        return None

    async def _fake_preload(*_args, **_kwargs):
        return {}

    async def _raise_finance_error(*_args, **_kwargs):
        raise RuntimeError("database constraint leaked detail")

    monkeypatch.setattr(duties_service, "resolve_operational_scope", _noop)
    monkeypatch.setattr(duties_service, "ensure_duty_access", _noop)
    monkeypatch.setattr(duties_service, "ensure_safe_drop_satisfied", _noop)
    monkeypatch.setattr(duties_service, "validate_booking_completion_requirements", _noop)
    monkeypatch.setattr(duties_service, "_audit", _noop_sync)
    monkeypatch.setattr(invoice_routes, "preload_trip_invoice_context", _fake_preload)
    monkeypatch.setattr(invoice_routes, "auto_generate_trip_invoice", _raise_finance_error)

    ctx = SimpleNamespace(
        db=_FakeDb(),
        organisation_id=org_id,
        user_id=uuid.uuid4(),
        is_commander=True,
    )
    response = await duties_service.bulk_complete_duties(ctx, [duty_id])

    assert response.completed_count == 0
    assert response.skipped_count == 1
    assert "finance preparation failed" in response.skipped_reasons[0]
    assert "database constraint leaked detail" not in response.skipped_reasons[0]
    assert "error_type=RuntimeError" in caplog.text
    assert "database constraint leaked detail" not in caplog.text


def test_bulk_dispatch_route_registered():
    paths = {(getattr(r, "path", None), tuple(sorted(getattr(r, "methods", None) or []))) for r in duties_router.routes}
    assert ("/api/v1/duties/bulk-dispatch", ("POST",)) in paths


@pytest.mark.asyncio
async def test_bulk_complete_skips_cancelled_booking(monkeypatch):
    from app.modules.finance.invoices import routes as invoice_routes

    org_id = uuid.uuid4()
    duty_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    duty = SimpleNamespace(
        id=duty_id,
        organisation_id=org_id,
        booking_id=booking_id,
        duty_number="DT-2026-000100",
        status=DutyStatus.DISPATCHED,
    )
    booking = SimpleNamespace(id=booking_id, status=BookingStatus.CANCELLED)

    class _FakeDb:
        def __init__(self):
            self.calls = 0

        async def execute(self, _stmt):
            self.calls += 1
            return _ScalarResult(([duty], [], [booking])[self.calls - 1])

    async def _noop(*_args, **_kwargs):
        return None

    async def _fake_preload(*_args, **_kwargs):
        return {}

    monkeypatch.setattr(duties_service, "resolve_operational_scope", _noop)
    monkeypatch.setattr(duties_service, "ensure_duty_access", _noop)
    monkeypatch.setattr(invoice_routes, "preload_trip_invoice_context", _fake_preload)

    ctx = SimpleNamespace(db=_FakeDb(), organisation_id=org_id, user_id=uuid.uuid4(), is_commander=True)
    response = await duties_service.bulk_complete_duties(ctx, [duty_id])

    assert response.completed_count == 0
    assert response.skipped_count == 1
    assert "CANCELLED" in response.skipped_reasons[0]
    assert duty.status == DutyStatus.DISPATCHED


@pytest.mark.asyncio
async def test_sync_booking_status_does_not_advance_requested_booking():
    org_id = uuid.uuid4()
    booking = SimpleNamespace(id=uuid.uuid4(), status=BookingStatus.REQUESTED)

    class _FakeDb:
        def __init__(self, statuses):
            self.statuses = statuses
            self.calls = 0

        async def execute(self, _stmt):
            self.calls += 1
            if self.calls == 1:
                return _ScalarResult([booking])
            return _ScalarResult(self.statuses)

    await duties_service.sync_booking_status_for_duty(
        _FakeDb([]), org_id, booking.id, target_duty_status=DutyStatus.IN_TRANSIT
    )
    assert booking.status == BookingStatus.REQUESTED

    await duties_service.sync_booking_status_for_duty(
        _FakeDb([DutyStatus.DUTY_COMPLETED]), org_id, booking.id, target_duty_status=DutyStatus.DUTY_COMPLETED
    )
    assert booking.status == BookingStatus.REQUESTED

    booking.status = BookingStatus.CONFIRMED
    await duties_service.sync_booking_status_for_duty(
        _FakeDb([]), org_id, booking.id, target_duty_status=DutyStatus.IN_TRANSIT
    )
    assert booking.status == BookingStatus.IN_PROGRESS

    await duties_service.sync_booking_status_for_duty(
        _FakeDb([DutyStatus.DUTY_COMPLETED]), org_id, booking.id, target_duty_status=DutyStatus.DUTY_COMPLETED
    )
    assert booking.status == BookingStatus.COMPLETED
