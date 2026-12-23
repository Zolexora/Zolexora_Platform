"""Unit tests for post-dispatch completion guards and Booking/Duty/Trip status sync."""
from __future__ import annotations

import datetime
import uuid
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

from app.modules.operations.bookings.enums import BookingServiceType, BookingStatus, BookingType
from app.modules.operations.bookings.models import Booking
from app.modules.operations.duties.models import Duty, DutyStatus
from app.modules.operations.duties.service import MILESTONE_PREVIOUS, sync_booking_status_for_duty
from app.modules.operations.trips.models import Trip, TripStatus
from app.modules.operations.trips.schemas import TripCompleteRequest, TripStartRequest
from app.modules.operations.trips.service import complete_trip, start_trip


def _make_scalar_result(*, first=None, all_items=None, scalar_one=None):
    scalars = MagicMock()
    scalars.first.return_value = first
    scalars.all.return_value = list(all_items or [])
    result = MagicMock()
    result.scalars.return_value = scalars
    result.scalar_one.return_value = scalar_one
    return result


@pytest.mark.asyncio
async def test_complete_trip_blocks_missing_night_shift_escort_checkin():
    org_id = uuid.uuid4()
    actor_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    duty_id = uuid.uuid4()
    trip_id = uuid.uuid4()
    now = datetime.datetime.now(datetime.timezone.utc)

    trip = Trip(
        id=trip_id,
        trip_number="TR-2026-0001E",
        organisation_id=org_id,
        duty_id=duty_id,
        driver_id=uuid.uuid4(),
        vehicle_id=uuid.uuid4(),
        start_odometer=Decimal("1200.00"),
        start_location={},
        toll_amount=Decimal("0.00"),
        fuel_amount=Decimal("0.00"),
        parking_amount=Decimal("0.00"),
        waiting_minutes=0,
        status=TripStatus.IN_TRANSIT,
        operational_receipts=[],
        created_at=now,
        updated_at=now,
    )
    duty = Duty(
        id=duty_id,
        organisation_id=org_id,
        booking_id=booking_id,
        duty_number="DUTY-2026-0001E",
        scheduled_start_time=now,
        scheduled_end_time=now + datetime.timedelta(hours=2),
        status=DutyStatus.ARRIVED_DROP,
        created_at=now,
        updated_at=now,
    )
    booking = Booking(
        id=booking_id,
        service_provider_id=org_id,
        booking_number="BK-2026-0001E",
        booking_type=BookingType.ETS,
        service_type=BookingServiceType.PASSENGER,
        duty_start_time=now,
        status=BookingStatus.IN_PROGRESS,
        escort_required=True,
        escort_guard_name=None,
        safe_drop_confirmed_at=now,
    )

    db = MagicMock()
    db.add = MagicMock()
    db.commit = AsyncMock()
    db.refresh = AsyncMock()
    db.execute = AsyncMock(
        side_effect=[
            _make_scalar_result(first=trip),
            _make_scalar_result(first=duty),
            _make_scalar_result(first=booking),
        ]
    )

    req = TripCompleteRequest(end_odometer=Decimal("1250.00"))
    with pytest.raises(HTTPException) as exc:
        await complete_trip(org_id, trip_id, actor_id, req, db)

    assert exc.value.status_code == 400
    assert "NIGHT_SHIFT_ESCORT_REQUIRED" in str(exc.value.detail)
    assert trip.status == TripStatus.IN_TRANSIT
    db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_complete_trip_blocks_missing_night_shift_safe_drop():
    org_id = uuid.uuid4()
    actor_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    duty_id = uuid.uuid4()
    trip_id = uuid.uuid4()
    now = datetime.datetime.now(datetime.timezone.utc)

    trip = Trip(
        id=trip_id,
        trip_number="TR-2026-0001",
        organisation_id=org_id,
        duty_id=duty_id,
        driver_id=uuid.uuid4(),
        vehicle_id=uuid.uuid4(),
        start_odometer=Decimal("1200.00"),
        start_location={},
        toll_amount=Decimal("0.00"),
        fuel_amount=Decimal("0.00"),
        parking_amount=Decimal("0.00"),
        waiting_minutes=0,
        status=TripStatus.IN_TRANSIT,
        operational_receipts=[],
        created_at=now,
        updated_at=now,
    )
    duty = Duty(
        id=duty_id,
        organisation_id=org_id,
        booking_id=booking_id,
        duty_number="DUTY-2026-0001",
        scheduled_start_time=now,
        scheduled_end_time=now + datetime.timedelta(hours=2),
        status=DutyStatus.ARRIVED_DROP,
        created_at=now,
        updated_at=now,
    )
    booking = Booking(
        id=booking_id,
        service_provider_id=org_id,
        booking_number="BK-2026-0001",
        booking_type=BookingType.ETS,
        service_type=BookingServiceType.PASSENGER,
        duty_start_time=now,
        status=BookingStatus.IN_PROGRESS,
        escort_required=True,
        escort_guard_name="Guard A",
        safe_drop_confirmed_at=None,
    )

    db = MagicMock()
    db.add = MagicMock()
    db.commit = AsyncMock()
    db.refresh = AsyncMock()
    db.execute = AsyncMock(
        side_effect=[
            _make_scalar_result(first=trip),
            _make_scalar_result(first=duty),
            _make_scalar_result(first=booking),
        ]
    )

    req = TripCompleteRequest(end_odometer=Decimal("1250.00"))
    with pytest.raises(HTTPException) as exc:
        await complete_trip(org_id, trip_id, actor_id, req, db)

    assert exc.value.status_code == 400
    assert "NIGHT_SHIFT_SAFE_DROP_REQUIRED" in str(exc.value.detail)
    assert trip.status == TripStatus.IN_TRANSIT
    assert duty.status == DutyStatus.ARRIVED_DROP
    assert booking.status == BookingStatus.IN_PROGRESS
    db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_complete_trip_records_closeout_without_completing_duty_or_booking():
    org_id = uuid.uuid4()
    actor_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    duty_id = uuid.uuid4()
    trip_id = uuid.uuid4()
    now = datetime.datetime.now(datetime.timezone.utc)

    trip = Trip(
        id=trip_id,
        trip_number="TR-2026-0002",
        organisation_id=org_id,
        duty_id=duty_id,
        driver_id=uuid.uuid4(),
        vehicle_id=uuid.uuid4(),
        start_odometer=Decimal("500.00"),
        start_location={},
        toll_amount=Decimal("0.00"),
        fuel_amount=Decimal("0.00"),
        parking_amount=Decimal("0.00"),
        waiting_minutes=0,
        status=TripStatus.IN_TRANSIT,
        operational_receipts=[],
        share_token="passenger-token",
        share_token_expires_at=now + datetime.timedelta(hours=72),
        created_at=now,
        updated_at=now,
    )
    duty = Duty(
        id=duty_id,
        organisation_id=org_id,
        booking_id=booking_id,
        duty_number="DUTY-2026-0002",
        scheduled_start_time=now,
        scheduled_end_time=now + datetime.timedelta(hours=2),
        status=DutyStatus.ARRIVED_DROP,
        created_at=now,
        updated_at=now,
    )
    booking = Booking(
        id=booking_id,
        service_provider_id=org_id,
        booking_number="BK-2026-0002",
        booking_type=BookingType.ETS,
        service_type=BookingServiceType.PASSENGER,
        duty_start_time=now,
        status=BookingStatus.IN_PROGRESS,
        escort_required=True,
        escort_guard_name="Guard A",
        safe_drop_confirmed_at=now,
        route_info={"start_odometer": 500.0},
    )

    db = MagicMock()
    db.add = MagicMock()
    db.commit = AsyncMock()
    db.refresh = AsyncMock()
    db.execute = AsyncMock(
        side_effect=[
            _make_scalar_result(first=trip),
            _make_scalar_result(first=duty),
            _make_scalar_result(first=booking),
            _make_scalar_result(first=None),
            _make_scalar_result(first=booking),
        ]
    )

    req = TripCompleteRequest(
        end_odometer=Decimal("542.50"),
        end_location={"address": "Gate 3 Drop"},
        toll_amount=Decimal("65.00"),
    )
    with (
        patch("app.modules.operations.trips.service.ws_manager.broadcast_to_org", new_callable=AsyncMock),
    ):
        res = await complete_trip(org_id, trip_id, actor_id, req, db)

    assert res.status == TripStatus.TRIP_COMPLETED
    assert trip.share_token_expires_at <= datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=24)
    assert res.total_distance_km == Decimal("42.50")
    assert duty.status == DutyStatus.ARRIVED_DROP
    assert booking.status == BookingStatus.IN_PROGRESS
    assert booking.route_info["end_odometer"] == 542.5
    db.commit.assert_awaited_once()


@pytest.mark.asyncio
async def test_sync_booking_status_waits_for_all_active_duties():
    org_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    booking = SimpleNamespace(id=booking_id, status=BookingStatus.CONFIRMED)

    db_transit = MagicMock()
    db_transit.execute = AsyncMock(return_value=_make_scalar_result(first=booking))
    await sync_booking_status_for_duty(
        db_transit, org_id, booking_id, target_duty_status=DutyStatus.IN_TRANSIT
    )
    assert booking.status == BookingStatus.IN_PROGRESS

    db_partial = MagicMock()
    db_partial.execute = AsyncMock(
        side_effect=[
            _make_scalar_result(first=booking),
            _make_scalar_result(all_items=[DutyStatus.DUTY_COMPLETED, DutyStatus.DISPATCHED]),
        ]
    )
    await sync_booking_status_for_duty(
        db_partial, org_id, booking_id, target_duty_status=DutyStatus.DUTY_COMPLETED
    )
    assert booking.status == BookingStatus.IN_PROGRESS

    db_all_done = MagicMock()
    db_all_done.execute = AsyncMock(
        side_effect=[
            _make_scalar_result(first=booking),
            _make_scalar_result(all_items=[DutyStatus.DUTY_COMPLETED, DutyStatus.DUTY_COMPLETED]),
        ]
    )
    await sync_booking_status_for_duty(
        db_all_done, org_id, booking_id, target_duty_status=DutyStatus.DUTY_COMPLETED
    )
    assert booking.status == BookingStatus.COMPLETED


@pytest.mark.asyncio
async def test_start_trip_moves_dispatched_duty_to_started_before_arrived_pickup():
    org_id = uuid.uuid4()
    actor_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    duty_id = uuid.uuid4()
    now = datetime.datetime.now(datetime.timezone.utc)

    duty = Duty(
        id=duty_id,
        organisation_id=org_id,
        booking_id=booking_id,
        driver_id=uuid.uuid4(),
        vehicle_id=uuid.uuid4(),
        duty_number="DUTY-2026-0003",
        scheduled_start_time=now,
        scheduled_end_time=now + datetime.timedelta(hours=2),
        status=DutyStatus.DISPATCHED,
        created_at=now,
        updated_at=now,
    )
    booking = Booking(
        id=booking_id,
        service_provider_id=org_id,
        booking_number="BK-2026-0003",
        booking_type=BookingType.ETS,
        service_type=BookingServiceType.PASSENGER,
        duty_start_time=now,
        status=BookingStatus.CONFIRMED,
        route_info={},
    )

    def _refresh_trip(obj):
        if isinstance(obj, Trip):
            obj.created_at = now
            obj.updated_at = now
            obj.toll_amount = Decimal("0.00")
            obj.fuel_amount = Decimal("0.00")
            obj.parking_amount = Decimal("0.00")
            obj.waiting_minutes = 0
            obj.operational_receipts = []
            obj.end_location = {}

    db = MagicMock()
    db.add = MagicMock()
    db.commit = AsyncMock()
    db.refresh = AsyncMock(side_effect=_refresh_trip)
    db.execute = AsyncMock(
        side_effect=[
            _make_scalar_result(first=duty),
            _make_scalar_result(first=None),
            _make_scalar_result(scalar_one=1),
            _make_scalar_result(first=booking),
            _make_scalar_result(first=booking),
        ]
    )

    with (
        patch("app.modules.operations.trips.service.ws_manager.broadcast_to_org", new_callable=AsyncMock),
        patch("app.modules.operations.trips.service.notify_passengers_for_duty", new_callable=AsyncMock) as mock_notify,
        patch(
            "app.modules.operations.booking_field_schemas.service.resolve_effective_schema",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(completion_fields=[]),
        ),
    ):
        trip_res = await start_trip(
            org_id,
            duty_id,
            actor_id,
            TripStartRequest(start_odometer=Decimal("100.00")),
            db,
        )

    assert trip_res.status == TripStatus.IN_TRANSIT
    assert duty.status == DutyStatus.STARTED
    assert booking.status == BookingStatus.IN_PROGRESS
    assert mock_notify.await_args.kwargs["stage"] == "STARTED"


def test_milestone_order_starts_duty_before_arrived_pickup():
    assert MILESTONE_PREVIOUS[DutyStatus.STARTED] == [DutyStatus.DISPATCHED]
    assert MILESTONE_PREVIOUS[DutyStatus.ARRIVED_PICKUP] == [DutyStatus.STARTED]
    assert MILESTONE_PREVIOUS[DutyStatus.IN_TRANSIT] == [DutyStatus.ARRIVED_PICKUP]
    assert MILESTONE_PREVIOUS[DutyStatus.ARRIVED_DROP] == [DutyStatus.IN_TRANSIT]
    assert MILESTONE_PREVIOUS[DutyStatus.DUTY_COMPLETED] == [DutyStatus.ARRIVED_DROP, DutyStatus.DISPATCHED]


def test_financial_engine_json_safe_handles_datetime_and_decimal():
    import json
    from app.modules.finance.billing.engine import FinancialEngine

    now = datetime.datetime(2026, 12, 12, 15, 30, tzinfo=datetime.timezone.utc)
    uid = uuid.uuid4()
    payload = FinancialEngine._json_safe(
        {
            "duty_start_time": now,
            "distance_km": Decimal("42.50"),
            "booking_record": {"duty_id": uid, "status": DutyStatus.DUTY_COMPLETED},
        }
    )
    dumped = json.dumps(payload)
    assert now.isoformat() in dumped
    assert "42.50" in dumped
    assert str(uid) in dumped
    assert "DUTY_COMPLETED" in dumped

