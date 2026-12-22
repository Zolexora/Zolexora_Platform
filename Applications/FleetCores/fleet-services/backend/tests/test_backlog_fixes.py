"""Regression tests for duty pairing rules and Stage 4 trip hardening."""
from __future__ import annotations

import datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
import uuid

from fastapi import HTTPException
from pydantic import ValidationError
import pytest

from app.modules.operations.access_scope import OperationalScope
from app.modules.operations.bookings.enums import BookingServiceType, BookingStatus, BookingType
from app.modules.operations.bookings.models import Booking
from app.modules.operations.duties import service as duties_service
from app.modules.operations.duties.models import Duty, DutyStatus
from app.modules.operations.duties.schemas import DutyAssignRequest, DutyCreate
from app.modules.operations.trips.models import Trip, TripStatus
from app.modules.operations.trips.schemas import (
    TripCompleteRequest,
    TripReceiptAddRequest,
    TripStartRequest,
    TripTollEntry,
)
from app.modules.operations.trips.service import complete_trip, start_trip
from app.modules.operations.vehicle_driver_assignments import service as vda_service


def _scalar_result(*, first=None, all_items=None, scalar_one=None):
    scalars = MagicMock()
    scalars.first.return_value = first
    scalars.all.return_value = list(all_items or [])
    result = MagicMock()
    result.scalars.return_value = scalars
    result.scalar_one.return_value = scalar_one
    return result


@pytest.mark.asyncio
async def test_driver_reject_duty_blocked_after_dispatch(monkeypatch):
    org_id = uuid.uuid4()
    driver_id = uuid.uuid4()
    duty = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=org_id,
        booking_id=uuid.uuid4(),
        driver_id=driver_id,
        vehicle_id=uuid.uuid4(),
        status=DutyStatus.DISPATCHED,
    )
    ctx = SimpleNamespace(
        organisation_id=org_id,
        user_id=uuid.uuid4(),
        is_commander=False,
        role_code=None,
        db=AsyncMock(),
        has_permission=lambda _p: False,
    )
    monkeypatch.setattr(
        duties_service,
        "resolve_operational_scope",
        AsyncMock(return_value=OperationalScope(is_unrestricted=False, driver_id=driver_id)),
    )
    monkeypatch.setattr(duties_service, "_get", AsyncMock(return_value=duty))

    with pytest.raises(HTTPException) as exc:
        await duties_service.driver_reject_duty(ctx, duty.id, "Too late")
    assert exc.value.status_code == 409
    assert "dispatched" in str(exc.value.detail).lower()


@pytest.mark.asyncio
async def test_resolve_driver_for_vehicle_strict_at_time_no_fallback():
    db = MagicMock()
    db.execute = AsyncMock(return_value=_scalar_result(first=None))
    target_ts = datetime.datetime(2026, 12, 10, 6, 0, tzinfo=datetime.timezone.utc)

    pairing = await vda_service.resolve_driver_for_vehicle(
        db, uuid.uuid4(), uuid.uuid4(), at_time=target_ts
    )

    assert pairing is None
    assert db.execute.await_count == 1


@pytest.mark.asyncio
async def test_sync_unassigned_duties_skips_duties_outside_pairing_window():
    org_id = uuid.uuid4()
    veh_id = uuid.uuid4()
    drv_id = uuid.uuid4()
    t0 = datetime.datetime(2026, 12, 12, 8, 0, tzinfo=datetime.timezone.utc)
    t1 = datetime.datetime(2026, 12, 12, 12, 0, tzinfo=datetime.timezone.utc)

    before_duty = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=org_id,
        vehicle_id=veh_id,
        driver_id=None,
        status=DutyStatus.UNASSIGNED,
        scheduled_start_time=t0 - datetime.timedelta(hours=1),
        scheduled_end_time=t0,
    )
    inside_duty = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=org_id,
        vehicle_id=veh_id,
        driver_id=None,
        status=DutyStatus.UNASSIGNED,
        scheduled_start_time=t0 + datetime.timedelta(hours=1),
        scheduled_end_time=t0 + datetime.timedelta(hours=2),
    )
    after_duty = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=org_id,
        vehicle_id=veh_id,
        driver_id=None,
        status=DutyStatus.UNASSIGNED,
        scheduled_start_time=t1 + datetime.timedelta(minutes=1),
        scheduled_end_time=t1 + datetime.timedelta(hours=1),
    )
    pairing = SimpleNamespace(
        vehicle_id=veh_id,
        driver_id=drv_id,
        assigned_at=t0,
        unassigned_at=t1,
    )
    db = MagicMock()
    db.add = MagicMock()
    db.execute = AsyncMock(
        side_effect=[
            _scalar_result(all_items=[before_duty, inside_duty, after_duty]),
            _scalar_result(all_items=[]),
        ]
    )

    synced = await vda_service._sync_unassigned_duties_for_pairings(db, org_id, [pairing])

    assert [d.id for d in synced] == [inside_duty.id]
    assert before_duty.driver_id is None and before_duty.status == DutyStatus.UNASSIGNED
    assert inside_duty.driver_id == drv_id and inside_duty.status == DutyStatus.ASSIGNED
    assert after_duty.driver_id is None and after_duty.status == DutyStatus.UNASSIGNED


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "manual_kwargs",
    [
        {"driver_id": uuid.uuid4()},
        {"driver_zolexora_id": "DRV-123"},
    ],
)
async def test_create_and_assign_duty_reject_manual_driver(monkeypatch, manual_kwargs):
    org_id = uuid.uuid4()
    booking = SimpleNamespace(
        id=uuid.uuid4(),
        service_provider_id=org_id,
        customer_id=uuid.uuid4(),
        status=BookingStatus.CONFIRMED,
        rate_card_version_id=uuid.uuid4(),
        operating_unit_id=None,
    )
    duty = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=org_id,
        booking_id=booking.id,
        status=DutyStatus.UNASSIGNED,
        scheduled_start_time=datetime.datetime(2026, 12, 12, 9, 0, tzinfo=datetime.timezone.utc),
        scheduled_end_time=datetime.datetime(2026, 12, 12, 11, 0, tzinfo=datetime.timezone.utc),
    )
    ctx = SimpleNamespace(
        organisation_id=org_id,
        user_id=uuid.uuid4(),
        is_commander=True,
        db=AsyncMock(),
    )
    ctx.db.execute = AsyncMock(return_value=_scalar_result(first=booking))
    monkeypatch.setattr(duties_service, "resolve_operational_scope", AsyncMock(return_value=OperationalScope(is_unrestricted=True)))
    monkeypatch.setattr(duties_service, "ensure_booking_access", AsyncMock())
    monkeypatch.setattr(duties_service, "_get", AsyncMock(return_value=duty))

    with pytest.raises(HTTPException) as exc_create:
        await duties_service.create_duty(
            ctx,
            DutyCreate(
                booking_id=booking.id,
                vehicle_id=uuid.uuid4(),
                scheduled_start_time=duty.scheduled_start_time,
                scheduled_end_time=duty.scheduled_end_time,
                **manual_kwargs,
            ),
        )
    assert exc_create.value.status_code == 422
    assert "pairing" in str(exc_create.value.detail).lower()

    with pytest.raises(HTTPException) as exc_assign:
        await duties_service.assign_duty(
            ctx,
            duty.id,
            DutyAssignRequest(vehicle_id=uuid.uuid4(), **manual_kwargs),
        )
    assert exc_assign.value.status_code == 422
    assert "pairing" in str(exc_assign.value.detail).lower()


@pytest.mark.asyncio
@pytest.mark.parametrize("bad_status", [BookingStatus.DRAFT, BookingStatus.REQUESTED])
async def test_start_trip_rejects_draft_or_requested_booking(bad_status):
    org_id = uuid.uuid4()
    duty_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    now = datetime.datetime.now(datetime.timezone.utc)
    duty = Duty(
        id=duty_id,
        organisation_id=org_id,
        booking_id=booking_id,
        driver_id=uuid.uuid4(),
        vehicle_id=uuid.uuid4(),
        duty_number="DUTY-2026-9991",
        scheduled_start_time=now,
        scheduled_end_time=now + datetime.timedelta(hours=1),
        status=DutyStatus.DISPATCHED,
    )
    booking = Booking(
        id=booking_id,
        service_provider_id=org_id,
        booking_number="BK-2026-9991",
        booking_type=BookingType.ETS,
        service_type=BookingServiceType.PASSENGER,
        duty_start_time=now,
        status=bad_status,
    )
    db = MagicMock()
    db.execute = AsyncMock(
        side_effect=[
            _scalar_result(first=duty),
            _scalar_result(first=None),
            _scalar_result(scalar_one=1),
            _scalar_result(first=booking),
        ]
    )

    with pytest.raises(HTTPException) as exc:
        await start_trip(org_id, duty_id, uuid.uuid4(), TripStartRequest(start_odometer=Decimal("10")), db)
    assert exc.value.status_code == 409


@pytest.mark.asyncio
async def test_complete_trip_rejects_cancelled_trip():
    org_id = uuid.uuid4()
    trip_id = uuid.uuid4()
    trip = Trip(
        id=trip_id,
        trip_number="TR-2026-9992",
        organisation_id=org_id,
        duty_id=uuid.uuid4(),
        driver_id=uuid.uuid4(),
        vehicle_id=uuid.uuid4(),
        start_odometer=Decimal("100.00"),
        status=TripStatus.CANCELLED,
    )
    db = MagicMock()
    db.execute = AsyncMock(return_value=_scalar_result(first=trip))

    with pytest.raises(HTTPException) as exc:
        await complete_trip(org_id, trip_id, uuid.uuid4(), TripCompleteRequest(end_odometer=Decimal("120")), db)
    assert exc.value.status_code == 409


@pytest.mark.asyncio
async def test_complete_trip_sums_tolls_advances_duty_and_syncs_vehicle_odometer():
    org_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    duty_id = uuid.uuid4()
    trip_id = uuid.uuid4()
    vehicle_id = uuid.uuid4()
    now = datetime.datetime.now(datetime.timezone.utc)

    trip = Trip(
        id=trip_id,
        trip_number="TR-2026-9993",
        organisation_id=org_id,
        duty_id=duty_id,
        driver_id=uuid.uuid4(),
        vehicle_id=vehicle_id,
        start_odometer=Decimal("1000.00"),
        start_location={},
        toll_amount=Decimal("0.00"),
        tolls=[],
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
        duty_number="DUTY-2026-9993",
        scheduled_start_time=now,
        scheduled_end_time=now + datetime.timedelta(hours=2),
        status=DutyStatus.IN_TRANSIT,
        created_at=now,
        updated_at=now,
    )
    booking = Booking(
        id=booking_id,
        service_provider_id=org_id,
        booking_number="BK-2026-9993",
        booking_type=BookingType.ETS,
        service_type=BookingServiceType.PASSENGER,
        duty_start_time=now,
        status=BookingStatus.IN_PROGRESS,
        escort_required=False,
        route_info={},
    )
    vehicle = SimpleNamespace(id=vehicle_id, odometer_km=Decimal("950.00"))

    db = MagicMock()
    db.add = MagicMock()
    db.commit = AsyncMock()
    db.refresh = AsyncMock()
    db.execute = AsyncMock(
        side_effect=[
            _scalar_result(first=trip),
            _scalar_result(first=duty),
            _scalar_result(first=booking),
            _scalar_result(first=vehicle),
            _scalar_result(first=booking),
        ]
    )

    req = TripCompleteRequest(
        end_odometer=Decimal("1085.50"),
        toll_amount=Decimal("1.00"),  # overridden by sum(tolls)
        tolls=[
            TripTollEntry(toll_name="Kherki Daula", amount=Decimal("85.00")),
            TripTollEntry(toll_name="DND Flyway", amount=Decimal("45.50")),
        ],
    )
    with patch("app.modules.operations.trips.service.ws_manager.broadcast_to_org", new_callable=AsyncMock):
        res = await complete_trip(org_id, trip_id, uuid.uuid4(), req, db)

    assert res.toll_amount == Decimal("130.50")
    assert len(res.tolls) == 2
    assert res.tolls[0]["toll_name"] == "Kherki Daula"
    assert res.tolls[1]["amount"] == "45.50"
    assert duty.status == DutyStatus.ARRIVED_DROP
    assert vehicle.odometer_km == Decimal("1085.50")


def test_trip_schemas_reject_unsafe_urls_and_invalid_receipt_type():
    with pytest.raises(ValidationError):
        TripCompleteRequest(end_odometer=Decimal("10"), pod_attachment_url="javascript:alert(1)")
    with pytest.raises(ValidationError):
        TripCompleteRequest(end_odometer=Decimal("10"), pod_attachment_url="http://evil.example/pod.jpg")
    with pytest.raises(ValidationError):
        TripReceiptAddRequest(receipt_type="toll", amount=Decimal("10"), receipt_url="ftp://example.com/r.jpg")
    with pytest.raises(ValidationError):
        TripReceiptAddRequest(receipt_type="bribe", amount=Decimal("10"), receipt_url="https://example.com/r.jpg")
