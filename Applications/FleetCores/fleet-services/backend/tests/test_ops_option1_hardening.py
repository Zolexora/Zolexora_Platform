"""Offline regression tests for Option 1 — Operations & Execution Hardening (Stages 1–6)."""
from __future__ import annotations

import datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
import uuid

from fastapi import HTTPException
import pytest

from app.core.time_engine import IST
from app.modules.operations.access_scope import OperationalScope
from app.modules.operations.booking_field_schemas.master_sheet import (
    apply_master_sheet_calculations_from_sheet,
)
from app.modules.operations.bookings import service as bookings_service
from app.modules.operations.bookings.enums import BookingServiceType, BookingStatus
from app.modules.operations.bookings.models import Booking
from app.modules.operations.bookings.schemas import BookingCreate, BookingUpdate
from app.modules.operations.duties import service as duties_service
from app.modules.operations.duties.models import DutyStatus
from app.modules.operations.duties.schemas import (
    DutyAssignRequest,
    DutyStopUpdateRequest,
    EscortVerifyRequest,
    SafeDropConfirmRequest,
)
from app.modules.operations.rosters import routes as rosters_routes
from app.modules.operations.trips import service as trips_service
from app.modules.operations.trips.enums import TripStatus
from app.modules.operations.trips.schemas import (
    TripCompleteRequest,
    TripMilestoneRequest,
    TripReceiptAddRequest,
)


class _DummyResult:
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


def _make_ctx(perms: set[str] | None = None, *, is_commander: bool = False):
    org_id = uuid.uuid4()
    user_id = uuid.uuid4()
    perm_set = set(perms or set())
    db = AsyncMock()
    db.add = MagicMock()
    return SimpleNamespace(
        organisation_id=org_id,
        user_id=user_id,
        db=db,
        is_commander=is_commander,
        role_code="COMMANDER" if is_commander else "OPS_STAFF",
        permissions=perm_set,
        has_permission=lambda p: is_commander or (p in perm_set),
    )


@pytest.mark.asyncio
async def test_cancel_booking_blocked_when_active_duty_exists(monkeypatch):
    ctx = _make_ctx(is_commander=True)
    booking = SimpleNamespace(
        id=uuid.uuid4(),
        booking_number="BK-2026-001",
        status=BookingStatus.CONFIRMED,
    )
    monkeypatch.setattr(bookings_service, "_get", AsyncMock(return_value=booking))
    ctx.db.execute = AsyncMock(return_value=_DummyResult(uuid.uuid4()))

    with pytest.raises(HTTPException) as exc:
        await bookings_service.cancel_booking(ctx, booking.id, "Client cancelled")
    assert exc.value.status_code == 409
    assert "duties" in exc.value.detail.lower()


@pytest.mark.asyncio
async def test_duty_progression_blocked_for_cancelled_booking_and_assign_blocks_cancelled_duty(monkeypatch):
    ctx = _make_ctx(is_commander=True)
    duty = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=ctx.organisation_id,
        booking_id=uuid.uuid4(),
        driver_id=uuid.uuid4(),
        vehicle_id=uuid.uuid4(),
        status=DutyStatus.ASSIGNED,
    )
    monkeypatch.setattr(duties_service, "resolve_operational_scope", AsyncMock(return_value=OperationalScope(is_unrestricted=True)))
    monkeypatch.setattr(duties_service, "_get", AsyncMock(return_value=duty))
    ctx.db.execute = AsyncMock(return_value=_DummyResult(BookingStatus.CANCELLED))

    with pytest.raises(HTTPException) as exc_prog:
        await duties_service._update_duty_status(ctx, duty.id, DutyStatus.DISPATCHED, [DutyStatus.ASSIGNED])
    assert exc_prog.value.status_code == 409

    cancelled_duty = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=ctx.organisation_id,
        booking_id=uuid.uuid4(),
        status=DutyStatus.CANCELLED,
    )
    monkeypatch.setattr(duties_service, "_get", AsyncMock(return_value=cancelled_duty))
    with pytest.raises(HTTPException) as exc_assign:
        await duties_service.assign_duty(
            ctx,
            cancelled_duty.id,
            DutyAssignRequest(driver_id=uuid.uuid4(), vehicle_id=uuid.uuid4()),
        )
    assert exc_assign.value.status_code == 400


@pytest.mark.asyncio
async def test_duty_post_completion_mutations_blocked(monkeypatch):
    ctx = _make_ctx(is_commander=True)
    monkeypatch.setattr(duties_service, "resolve_operational_scope", AsyncMock(return_value=OperationalScope(is_unrestricted=True)))

    for terminal in (DutyStatus.DUTY_COMPLETED, DutyStatus.CANCELLED):
        duty = SimpleNamespace(
            id=uuid.uuid4(),
            organisation_id=ctx.organisation_id,
            booking_id=uuid.uuid4(),
            driver_id=None,
            vehicle_id=None,
            status=terminal,
        )
        monkeypatch.setattr(duties_service, "_get", AsyncMock(return_value=duty))

        with pytest.raises(HTTPException) as exc1:
            await duties_service.update_duty_stop(ctx, duty.id, seq=1, req=DutyStopUpdateRequest(status="BOARDED", pin="1234"))
        assert exc1.value.status_code == 409

        with pytest.raises(HTTPException) as exc2:
            await duties_service.verify_escort(ctx, duty.id, req=EscortVerifyRequest(escort_guard_name="Guard A"))
        assert exc2.value.status_code == 409

        with pytest.raises(HTTPException) as exc3:
            await duties_service.confirm_safe_drop(ctx, duty.id, req=SafeDropConfirmRequest(pin="1234"))
        assert exc3.value.status_code == 409


@pytest.mark.asyncio
async def test_duty_pin_rate_limit_locks_after_five_failures(monkeypatch):
    duties_service._PIN_FAILURES.clear()
    ctx = _make_ctx(is_commander=True)
    duty_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    duty = SimpleNamespace(
        id=duty_id,
        organisation_id=ctx.organisation_id,
        booking_id=booking_id,
        driver_id=None,
        status=DutyStatus.ARRIVED_PICKUP,
    )
    booking = SimpleNamespace(
        id=booking_id,
        service_provider_id=ctx.organisation_id,
        status=BookingStatus.IN_PROGRESS,
        boarding_pin="9999",
        stops=[{"seq": 1, "address": "Pickup", "boarding_pin": "9999"}],
    )
    ctx.db.execute = AsyncMock(return_value=_DummyResult(booking))
    monkeypatch.setattr(duties_service, "resolve_operational_scope", AsyncMock(return_value=OperationalScope(is_unrestricted=True)))
    monkeypatch.setattr(duties_service, "_get", AsyncMock(return_value=duty))

    for _ in range(5):
        with pytest.raises(HTTPException) as exc_bad:
            await duties_service.confirm_safe_drop(ctx, duty_id, SafeDropConfirmRequest(pin="0000"))
        assert exc_bad.value.status_code == 400

    with pytest.raises(HTTPException) as exc_limit:
        await duties_service.confirm_safe_drop(ctx, duty_id, SafeDropConfirmRequest(pin="9999"))
    assert exc_limit.value.status_code == 429
    duties_service._PIN_FAILURES.clear()


@pytest.mark.asyncio
async def test_trip_blocks_cancelled_booking_and_post_completion_mutations(monkeypatch):
    org_id = uuid.uuid4()
    duty_id = uuid.uuid4()
    trip_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    ctx = _make_ctx(is_commander=True)
    ctx.organisation_id = org_id

    # start_trip on CANCELLED booking -> 409
    duty = SimpleNamespace(
        id=duty_id,
        organisation_id=org_id,
        booking_id=booking_id,
        driver_id=uuid.uuid4(),
        vehicle_id=uuid.uuid4(),
        status=DutyStatus.DISPATCHED,
    )
    cancelled_booking = SimpleNamespace(id=booking_id, status=BookingStatus.CANCELLED)
    db_start = AsyncMock()
    db_start.execute = AsyncMock(
        side_effect=[
            _DummyResult(duty),
            _DummyResult(None),
            _DummyResult(1),
            _DummyResult(cancelled_booking),
        ]
    )
    with pytest.raises(HTTPException) as exc_start:
        await trips_service.start_trip(
            org_id=org_id,
            duty_id=duty_id,
            actor_id=uuid.uuid4(),
            req=SimpleNamespace(start_odometer=Decimal("100"), start_location={"address": "A"}),
            db=db_start,
        )
    assert exc_start.value.status_code == 409

    # complete_trip on CANCELLED booking -> 409
    in_progress_trip = SimpleNamespace(
        id=trip_id,
        organisation_id=org_id,
        duty_id=duty_id,
        driver_id=uuid.uuid4(),
        vehicle_id=uuid.uuid4(),
        start_odometer=Decimal("100"),
        status=TripStatus.IN_TRANSIT,
    )
    db_complete = AsyncMock()
    db_complete.execute = AsyncMock(side_effect=[_DummyResult(in_progress_trip), _DummyResult(duty), _DummyResult(cancelled_booking)])
    with pytest.raises(HTTPException) as exc_complete:
        await trips_service.complete_trip(
            org_id=org_id,
            trip_id=trip_id,
            actor_id=uuid.uuid4(),
            req=TripCompleteRequest(end_odometer=Decimal("120")),
            db=db_complete,
        )
    assert exc_complete.value.status_code == 409

    # Post-completion / cancelled trip mutations -> 409
    monkeypatch.setattr(trips_service, "_ensure_trip_tracking_write_access", AsyncMock(return_value=None))
    for terminal_trip_status in (TripStatus.TRIP_COMPLETED, TripStatus.CANCELLED):
        terminal_trip = SimpleNamespace(
            id=trip_id,
            organisation_id=org_id,
            duty_id=duty_id,
            status=terminal_trip_status,
            operational_receipts=[],
        )
        db = AsyncMock()
        db.execute = AsyncMock(return_value=_DummyResult(terminal_trip))

        with pytest.raises(HTTPException) as exc_r:
            await trips_service.add_trip_receipt(
                org_id,
                trip_id,
                uuid.uuid4(),
                TripReceiptAddRequest(receipt_type="toll", amount=Decimal("50"), receipt_url="https://example.com/r.jpg"),
                db,
            )
        assert exc_r.value.status_code == 409

        with pytest.raises(HTTPException) as exc_pod:
            await trips_service.upload_pod(org_id, trip_id, b"pdf", "pod.pdf", "application/pdf", None, db)
        assert exc_pod.value.status_code == 409

        with pytest.raises(HTTPException) as exc_ev:
            await trips_service.add_trip_event(
                ctx,
                trip_id,
                TripMilestoneRequest(event_type="location_update", latitude=12.9, longitude=77.6),
                db,
            )
        assert exc_ev.value.status_code == 409


@pytest.mark.asyncio
async def test_update_eway_bill_blocked_for_terminal_bookings(monkeypatch):
    ctx = _make_ctx(is_commander=True)
    for terminal_status in (BookingStatus.COMPLETED, BookingStatus.CANCELLED):
        monkeypatch.setattr(
            bookings_service,
            "_get",
            AsyncMock(return_value=SimpleNamespace(id=uuid.uuid4(), status=terminal_status)),
        )
        with pytest.raises(HTTPException) as exc:
            await bookings_service.update_eway_bill(
                ctx,
                uuid.uuid4(),
                "123456789012",
                datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=1),
            )
        assert exc.value.status_code == 409


@pytest.mark.asyncio
async def test_submit_booking_gates_auto_confirm_and_auto_duty_on_permissions(monkeypatch):
    # Caller with submit permission ONLY (no confirm, no duties) -> stays REQUESTED, never confirms
    ctx_no_confirm = _make_ctx({"operations.bookings.create"})
    booking = SimpleNamespace(
        id=uuid.uuid4(),
        booking_number="BK-2026-AUTO1",
        service_provider_id=ctx_no_confirm.organisation_id,
        customer_id=uuid.uuid4(),
        operating_unit_id=None,
        rate_card_version_id=None,
        schema_name=None,
        custom_fields={},
        booking_type="CARGO_FTL",
        service_type=BookingServiceType.CARGO,
        duty_start_time=None,
        duty_end_time=None,
        route_info={},
        vehicle_requirements={},
        driver_requirements={},
        operational_instructions=None,
        eway_bill_number=None,
        eway_bill_valid_until=None,
        stops=[],
        boarding_pin=None,
        escort_required=False,
        escort_guard_name=None,
        source="CLIENT_PORTAL",
        status=BookingStatus.DRAFT,
        metadata_={},
        safe_drop_confirmed_at=None,
        audit_timestamps=[],
        is_template=False,
        active=True,
        route_code=None,
        route_name=None,
        shift_label=None,
        shift_time=None,
        duration_minutes=None,
        weekdays=None,
        default_driver_id=None,
        default_vehicle_id=None,
        parent_booking_id=None,
    )
    monkeypatch.setattr(bookings_service, "_get", AsyncMock(return_value=booking))
    confirm_spy = AsyncMock()
    duty_spy = AsyncMock(return_value=[])
    monkeypatch.setattr(bookings_service, "_auto_confirm_requested_bookings", AsyncMock(return_value=True))
    monkeypatch.setattr(bookings_service, "_confirm_booking", confirm_spy)
    monkeypatch.setattr(bookings_service, "_auto_create_duty_on_confirm", duty_spy)
    monkeypatch.setattr(bookings_service, "record_audit", lambda *a, **kw: None)
    monkeypatch.setattr(bookings_service.ws_manager, "broadcast_to_org", AsyncMock())

    res = await bookings_service.submit_booking(ctx_no_confirm, booking.id)
    assert res.status == BookingStatus.REQUESTED
    assert confirm_spy.await_count == 0
    assert duty_spy.await_count == 0

    # Caller with confirm ONLY (no duties/dispatch) -> confirms but skips auto_create_duty
    booking.status = BookingStatus.DRAFT
    ctx_confirm_only = _make_ctx({"operations.bookings.confirm"})
    res2 = await bookings_service.submit_booking(ctx_confirm_only, booking.id)
    assert confirm_spy.await_count == 1
    assert duty_spy.await_count == 0
    assert res2.id == booking.id


@pytest.mark.asyncio
async def test_create_amendment_rejects_different_customer_id(monkeypatch):
    ctx = _make_ctx(is_commander=True)
    orig = SimpleNamespace(
        id=uuid.uuid4(),
        customer_id=uuid.uuid4(),
        status=BookingStatus.CONFIRMED,
    )
    monkeypatch.setattr(bookings_service, "_get", AsyncMock(return_value=orig))

    req = BookingCreate(
        customer_id=uuid.uuid4(),
        booking_type="CARGO_FTL",
        service_type=BookingServiceType.CARGO,
    )
    with pytest.raises(HTTPException) as exc:
        await bookings_service.create_amendment(ctx, orig.id, req)
    assert exc.value.status_code == 422


@pytest.mark.asyncio
async def test_update_booking_enforces_ou_access_rate_card_and_night_escort(monkeypatch):
    assert "rate_card_version_id" in BookingUpdate.model_fields

    org_id = uuid.uuid4()
    allowed_ou = uuid.uuid4()
    forbidden_ou = uuid.uuid4()
    customer_id = uuid.uuid4()
    ctx = _make_ctx(is_commander=True)
    ctx.organisation_id = org_id

    booking = SimpleNamespace(
        id=uuid.uuid4(),
        booking_number="BK-UPD-1",
        service_provider_id=org_id,
        customer_id=customer_id,
        operating_unit_id=allowed_ou,
        rate_card_version_id=None,
        schema_name=None,
        custom_fields={},
        booking_type="ETS",
        service_type=BookingServiceType.PASSENGER,
        duty_start_time=datetime.datetime(2026, 12, 1, 5, 0, tzinfo=datetime.timezone.utc),  # 10:30 IST
        duty_end_time=datetime.datetime(2026, 12, 1, 7, 0, tzinfo=datetime.timezone.utc),
        route_info={},
        vehicle_requirements={},
        driver_requirements={},
        operational_instructions=None,
        eway_bill_number=None,
        eway_bill_valid_until=None,
        stops=[],
        boarding_pin="1234",
        escort_required=False,
        escort_guard_name=None,
        source="OPS_DASHBOARD",
        status=BookingStatus.DRAFT,
        metadata_={},
        safe_drop_confirmed_at=None,
        audit_timestamps=[],
        is_template=False,
        active=True,
        route_code=None,
        route_name=None,
        shift_label=None,
        shift_time=None,
        duration_minutes=None,
        weekdays=None,
        default_driver_id=None,
        default_vehicle_id=None,
        parent_booking_id=None,
    )
    monkeypatch.setattr(bookings_service, "_get", AsyncMock(return_value=booking))
    monkeypatch.setattr(bookings_service, "resolve_effective_schema", AsyncMock(return_value=None))
    monkeypatch.setattr(
        bookings_service,
        "resolve_operational_scope",
        AsyncMock(
            return_value=OperationalScope(
                is_unrestricted=False,
                is_ou_restricted=True,
                operating_unit_ids=frozenset({allowed_ou}),
            )
        ),
    )
    ctx.db.execute = AsyncMock(return_value=_DummyResult(forbidden_ou))

    with pytest.raises(HTTPException) as exc_ou:
        await bookings_service.update_booking(ctx, booking.id, BookingUpdate(operating_unit_id=forbidden_ou))
    assert exc_ou.value.status_code == 403

    # Moving duty_start_time into IST night window (23:00 IST = 17:30 UTC) enables escort_required
    monkeypatch.setattr(
        bookings_service,
        "resolve_operational_scope",
        AsyncMock(return_value=OperationalScope(is_unrestricted=True)),
    )
    monkeypatch.setattr(bookings_service, "record_audit", lambda *a, **kw: None)
    monkeypatch.setattr(bookings_service.ws_manager, "broadcast_to_org", AsyncMock())
    ctx.db.refresh = AsyncMock()
    async def _passthru_calc(_db, _org, _cat, payload):
        return payload.get("custom_fields", {})
    from app.modules.operations.booking_field_schemas import master_sheet
    monkeypatch.setattr(master_sheet, "apply_master_sheet_calculations", _passthru_calc)

    night_utc = datetime.datetime(2026, 12, 1, 17, 30, tzinfo=datetime.timezone.utc)
    updated = await bookings_service.update_booking(
        ctx,
        booking.id,
        BookingUpdate(duty_start_time=night_utc, duty_end_time=night_utc + datetime.timedelta(hours=2)),
    )
    assert updated.escort_required is True


@pytest.mark.asyncio
async def test_roster_validations_permissions_and_cross_client_guard(monkeypatch):
    with pytest.raises(ValueError):
        rosters_routes.ShiftRosterCreate(
            customer_id=uuid.uuid4(),
            route_code="R01",
            route_name="Route 1",
            shift_label="Morning",
            shift_time="08:00",
            weekdays=[0, 9],
            pickup_address="Point A",
            drop_address="Point B",
        )
    with pytest.raises(ValueError):
        rosters_routes.ShiftRosterUpdate(weekdays=[])

    # generate_duties_from_roster rejects caller missing operations.bookings.confirm
    ctx_no_confirm = _make_ctx({"operations.bookings.create", "operations.duties.create"})
    monkeypatch.setattr(
        rosters_routes,
        "resolve_operational_scope",
        AsyncMock(return_value=OperationalScope(is_unrestricted=True)),
    )
    with pytest.raises(HTTPException) as exc_perm:
        await rosters_routes.generate_duties_from_roster(
            uuid.uuid4(),
            rosters_routes.GenerateDutiesRequest(),
            ctx=ctx_no_confirm,
        )
    assert exc_perm.value.status_code == 403

    # import_rosters_csv validates shift_time HH:MM
    ctx_cmd = _make_ctx(is_commander=True)
    ctx_cmd.db.execute = AsyncMock(return_value=_DummyResult([]))
    cust_id = uuid.uuid4()
    other_cust_id = uuid.uuid4()
    monkeypatch.setattr(rosters_routes, "ensure_customer", AsyncMock())
    monkeypatch.setattr(rosters_routes, "_resolve_service_operating_unit_id", AsyncMock(return_value=None))
    bad_csv = (
        "route_code,route_name,shift_label,shift_time,weekdays,stop_type,address,drop_address\n"
        "R-BAD,Route Bad,Shift X,25:99,\"0,1\",PICKUP,Point A,Point B\n"
    )
    with pytest.raises(HTTPException) as exc_time:
        await rosters_routes.import_rosters_csv(
            rosters_routes.RosterCsvImportRequest(customer_id=cust_id, csv_text=bad_csv),
            ctx=ctx_cmd,
        )
    assert exc_time.value.status_code == 422

    # Roster CSV imports reject excessive rows before querying or writing rosters.
    too_many_rows_csv = (
        "route_code,route_name,shift_label,shift_time,weekdays,stop_type,address,drop_address\n"
        + "".join(
            f"R-LIMIT,Route Limit,Shift A,08:30,0,PICKUP,Point {idx},Point B\n"
            for idx in range(rosters_routes.MAX_ROSTER_CSV_ROWS + 1)
        )
    )
    with pytest.raises(HTTPException) as exc_rows:
        await rosters_routes.import_rosters_csv(
            rosters_routes.RosterCsvImportRequest(customer_id=cust_id, csv_text=too_many_rows_csv),
            ctx=ctx_cmd,
        )
    assert exc_rows.value.status_code == 422

    with pytest.raises(ValueError, match="CSV must not exceed"):
        rosters_routes.RosterCsvImportRequest(
            customer_id=cust_id,
            csv_text="x" * (rosters_routes.MAX_ROSTER_CSV_BYTES + 1),
        )

    # import_rosters_csv blocks cross-client overwrite (409)
    good_csv = (
        "route_code,route_name,shift_label,shift_time,weekdays,stop_type,address,drop_address\n"
        "R-SHARED,Route Shared,Shift A,08:30,\"0,1\",PICKUP,Point A,Point B\n"
    )
    existing_other = SimpleNamespace(
        id=uuid.uuid4(),
        customer_id=other_cust_id,
        operating_unit_id=None,
        booking_type="ETS",
        route_code="R-SHARED",
    )
    monkeypatch.setattr(rosters_routes, "ensure_booking_access", AsyncMock())
    ctx_cmd.db.execute = AsyncMock(return_value=_DummyResult(existing_other))
    with pytest.raises(HTTPException) as exc_cust:
        await rosters_routes.import_rosters_csv(
            rosters_routes.RosterCsvImportRequest(customer_id=cust_id, csv_text=good_csv),
            ctx=ctx_cmd,
        )
    assert exc_cust.value.status_code == 409


def test_master_sheet_evaluates_database_calculate_value_column():
    sheet = SimpleNamespace(
        columns=[
            SimpleNamespace(
                source="DATABASE",
                key="computed_total",
                field_type="number",
                rate_card_role="CALCULATE_VALUE",
                calculation_formula=SimpleNamespace(expression="base_fare + toll", decimal_places=2),
                json_fields=[],
            )
        ]
    )
    res = apply_master_sheet_calculations_from_sheet(
        sheet,
        {"custom_fields": {"base_fare": 500, "toll": 75.5}},
    )
    assert res["computed_total"] == 575.5
