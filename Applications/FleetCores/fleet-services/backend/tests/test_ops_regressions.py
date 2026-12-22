"""Offline regression tests for bookings, duties, and trips hardening."""
from __future__ import annotations

import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
import uuid

from fastapi import HTTPException
import pytest

from app.modules.operations.access_scope import OperationalScope
from app.modules.operations.bookings import service as bookings_service
from app.modules.operations.bookings.enums import BookingStatus
from app.modules.operations.bookings.schemas import BookingUpdate
from app.modules.operations.duties import service as duties_service
from app.modules.operations.duties.models import DutyStatus
from app.modules.operations.duties.schemas import DutyStopUpdateRequest, SafeDropConfirmRequest
from app.modules.operations.trips import service as trips_service
from app.modules.operations.trips.enums import TripStatus
from app.modules.operations.trips.models import Trip
from app.modules.operations.trips.schemas import TripStartRequest


class _DummyScalarResult:
    def __init__(self, value):
        self._value = value

    def scalar_one_or_none(self):
        return self._value

    def scalar_one(self):
        return self._value

    def scalars(self):
        return self

    def all(self):
        return self._value if isinstance(self._value, list) else ([] if self._value is None else [self._value])

    def first(self):
        if isinstance(self._value, list):
            return self._value[0] if self._value else None
        return self._value


@pytest.mark.asyncio
async def test_update_booking_blocks_completed_or_cancelled(monkeypatch):
    org_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    ctx = SimpleNamespace(organisation_id=org_id, user_id=uuid.uuid4(), db=AsyncMock())

    for terminal_status in (BookingStatus.COMPLETED, BookingStatus.CANCELLED):
        fake_booking = SimpleNamespace(
            id=booking_id,
            service_provider_id=org_id,
            status=terminal_status,
        )
        monkeypatch.setattr(bookings_service, "_get", AsyncMock(return_value=fake_booking))
        with pytest.raises(HTTPException) as exc:
            await bookings_service.update_booking(ctx, booking_id, BookingUpdate(notes="Late change"))
        assert exc.value.status_code == 409


@pytest.mark.asyncio
async def test_trip_started_broadcast_omits_share_token_and_complete_enum_is_trip_completed(monkeypatch):
    assert TripStatus.TRIP_COMPLETED.value == "TRIP_COMPLETED"

    org_id = uuid.uuid4()
    duty_id = uuid.uuid4()
    driver_id = uuid.uuid4()
    vehicle_id = uuid.uuid4()
    booking_id = uuid.uuid4()

    duty = SimpleNamespace(
        id=duty_id,
        organisation_id=org_id,
        booking_id=booking_id,
        driver_id=driver_id,
        vehicle_id=vehicle_id,
        status=DutyStatus.DISPATCHED,
        actual_start_time=None,
    )
    booking = SimpleNamespace(
        id=booking_id,
        status=BookingStatus.CONFIRMED,
        service_type=SimpleNamespace(value="PASSENGER"),
        route_info={},
        audit_timestamps=None,
    )

    db = AsyncMock()
    db.add = MagicMock()
    db.execute = AsyncMock(
        side_effect=[
            _DummyScalarResult(duty),
            _DummyScalarResult(None),  # no existing Trip
            _DummyScalarResult(1),  # allocated trip sequence
            _DummyScalarResult(booking),
        ]
    )

    async def _noop_sync(*_args, **_kwargs):
        return None

    async def _noop_notify(*_args, **_kwargs):
        return None

    captured_broadcasts: list[tuple[str, dict]] = []

    async def _capture_ws(_org, event_type, data):
        captured_broadcasts.append((event_type, data))

    monkeypatch.setattr(duties_service, "sync_booking_status_for_duty", _noop_sync)
    monkeypatch.setattr(trips_service, "notify_passengers_for_duty", _noop_notify)
    monkeypatch.setattr(trips_service, "flag_modified", lambda *_: None)
    monkeypatch.setattr(trips_service.ws_manager, "broadcast_to_org", _capture_ws)

    async def _fake_refresh(obj):
        if isinstance(obj, Trip):
            if not getattr(obj, "created_at", None):
                obj.created_at = datetime.datetime.now(datetime.timezone.utc)
                obj.updated_at = obj.created_at
            obj.end_location = obj.end_location or {}
            obj.toll_amount = obj.toll_amount if obj.toll_amount is not None else 0
            obj.fuel_amount = obj.fuel_amount if obj.fuel_amount is not None else 0
            obj.parking_amount = obj.parking_amount if obj.parking_amount is not None else 0
            obj.waiting_minutes = obj.waiting_minutes if obj.waiting_minutes is not None else 0
            obj.operational_receipts = obj.operational_receipts or []

    db.refresh = _fake_refresh

    res = await trips_service.start_trip(
        org_id=org_id,
        duty_id=duty_id,
        actor_id=uuid.uuid4(),
        req=TripStartRequest(start_odometer=1200, start_location={"address": "MG Road", "lat": 12.9, "lng": 77.6}),
        db=db,
    )
    assert res.trip_number.startswith("TR-")
    added_trips = [c.args[0] for c in db.add.call_args_list if isinstance(c.args[0], Trip)]
    assert added_trips and added_trips[0].share_token is not None
    assert len(captured_broadcasts) == 1
    ev, payload = captured_broadcasts[0]
    assert ev == "trip.started"
    assert "share_token" not in payload


@pytest.mark.asyncio
async def test_driver_cannot_omit_pin_to_bypass_boarded_or_safe_drop(monkeypatch):
    org_id = uuid.uuid4()
    driver_id = uuid.uuid4()
    duty_id = uuid.uuid4()
    booking_id = uuid.uuid4()

    driver_scope = OperationalScope(is_unrestricted=False, driver_id=driver_id)
    driver_ctx = SimpleNamespace(
        db=AsyncMock(),
        organisation_id=org_id,
        user_id=uuid.uuid4(),
        is_commander=False,
        role_code=None,
        has_permission=lambda _p: False,
    )
    duty = SimpleNamespace(
        id=duty_id,
        organisation_id=org_id,
        booking_id=booking_id,
        driver_id=driver_id,
        status=DutyStatus.ARRIVED_PICKUP,
    )
    booking = SimpleNamespace(
        id=booking_id,
        service_provider_id=org_id,
        status=BookingStatus.IN_PROGRESS,
        boarding_pin="4321",
        stops=[{"seq": 1, "address": "Pickup", "boarding_pin": "4321"}],
    )

    driver_ctx.db.execute = AsyncMock(return_value=_DummyScalarResult(booking))
    monkeypatch.setattr(duties_service, "resolve_operational_scope", AsyncMock(return_value=driver_scope))
    monkeypatch.setattr(duties_service, "_get", AsyncMock(return_value=duty))

    with pytest.raises(HTTPException) as exc1:
        await duties_service.update_duty_stop(
            driver_ctx,
            duty_id,
            seq=1,
            req=DutyStopUpdateRequest(status="BOARDED", pin=None),
        )
    assert exc1.value.status_code == 400
    assert "BOARDING_PIN_INVALID" in exc1.value.detail

    with pytest.raises(HTTPException) as exc2:
        await duties_service.confirm_safe_drop(
            driver_ctx,
            duty_id,
            req=SafeDropConfirmRequest(pin=None),
        )
    assert exc2.value.status_code == 400
    assert "BOARDING_PIN_INVALID" in exc2.value.detail
