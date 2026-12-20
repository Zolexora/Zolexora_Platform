"""ETS / Fixed-Route Shift Roster templates (stored as bookings.is_template=True) & automated daily duty generation."""
from __future__ import annotations

import csv
import datetime
import io
import re
import secrets
import uuid
from collections import defaultdict
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select

from app.auth.dependencies import OrgContext, require_org_permission
from app.core.audit import record_audit
from app.core.tenant_quotas import ensure_quota_capacity
from app.core.time_engine import IST, TimeWindow, assert_no_duty_conflicts, resolve_window
from app.modules.fleet.drivers.models import Driver
from app.modules.fleet.vehicles.models import Vehicle
from app.modules.operations.access_scope import (
    booking_scope_clause,
    caller_has_any_permission,
    ensure_booking_access,
    ensure_operating_unit_access,
    ensure_staff_duty_permission,
    ensure_vehicle_access,
    resolve_operational_scope,
)
from app.modules.operations.bookings.enums import BookingServiceType, BookingStatus
from app.modules.operations.bookings.models import Booking
from app.modules.operations.bookings.schemas import BookingStop
from app.modules.operations.bookings.service import (
    _resolve_service_operating_unit_id,
    append_booking_audit,
    ensure_customer,
    make_audit_entry,
    next_booking_number,
)
from app.modules.finance.billing.selection import select_rate_card_version
from app.modules.operations.duties.models import Duty
from app.modules.operations.duties.schemas import DutyStatus
from app.modules.operations.operating_units.models import OperatingUnit
from app.modules.operations.vehicle_driver_assignments.service import resolve_driver_for_vehicle

router = APIRouter(prefix="/api/v1/rosters", tags=["Shift Rosters"])


_SHIFT_TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
MAX_ROSTER_CSV_BYTES = 1_000_000
MAX_ROSTER_CSV_ROWS = 5_000
MAX_ROSTER_CSV_ROUTES = 500


def _validate_weekdays_list(value: Optional[List[int]]) -> Optional[List[int]]:
    if value is None:
        return None
    invalid = [d for d in value if d < 0 or d > 6]
    if invalid:
        raise ValueError("weekdays entries must be between 0 (Mon) and 6 (Sun)")
    if not value:
        raise ValueError("weekdays must contain at least one day (0..6)")
    return sorted(set(value))


class ShiftRosterCreate(BaseModel):
    customer_id: uuid.UUID
    operating_unit_id: Optional[uuid.UUID] = None
    route_code: str = Field(..., min_length=2, max_length=64)
    route_name: str = Field(..., min_length=2, max_length=128)
    booking_type: str = Field(default="ETS", min_length=1, max_length=64)
    shift_label: str = Field(..., min_length=2, max_length=64)
    shift_time: str = Field(..., pattern=r"^([01]\d|2[0-3]):[0-5]\d$", description="HH:MM (24h)")
    duration_minutes: int = Field(default=120, ge=15, le=720)
    weekdays: List[int] = Field(default_factory=lambda: [0, 1, 2, 3, 4], description="0=Mon..6=Sun")
    pickup_address: str = Field(..., min_length=3)
    pickup_lat: Optional[float] = None
    pickup_lng: Optional[float] = None
    drop_address: str = Field(..., min_length=3)
    drop_lat: Optional[float] = None
    drop_lng: Optional[float] = None
    default_driver_id: Optional[uuid.UUID] = None
    default_vehicle_id: Optional[uuid.UUID] = None
    stops: List[BookingStop] = Field(default_factory=list)
    escort_required: Optional[bool] = None

    @field_validator("weekdays")
    @classmethod
    def validate_weekdays(cls, v: List[int]) -> List[int]:
        res = _validate_weekdays_list(v)
        assert res is not None
        return res


class ShiftRosterUpdate(BaseModel):
    operating_unit_id: Optional[uuid.UUID] = None
    route_name: Optional[str] = None
    shift_label: Optional[str] = None
    shift_time: Optional[str] = Field(None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    weekdays: Optional[List[int]] = None
    default_driver_id: Optional[uuid.UUID] = None
    default_vehicle_id: Optional[uuid.UUID] = None
    stops: Optional[List[BookingStop]] = None
    escort_required: Optional[bool] = None
    active: Optional[bool] = None

    @field_validator("weekdays")
    @classmethod
    def validate_weekdays(cls, v: Optional[List[int]]) -> Optional[List[int]]:
        return _validate_weekdays_list(v)


class ShiftRosterResponse(BaseModel):
    id: uuid.UUID
    organisation_id: uuid.UUID
    customer_id: uuid.UUID
    operating_unit_id: Optional[uuid.UUID] = None
    route_code: str
    route_name: str
    booking_type: str
    shift_label: str
    shift_time: str
    duration_minutes: int
    weekdays: List[int]
    pickup_address: str
    drop_address: str
    default_driver_id: Optional[uuid.UUID] = None
    default_vehicle_id: Optional[uuid.UUID] = None
    stops: List[Dict[str, Any]]
    escort_required: bool
    active: bool


class GenerateDutiesRequest(BaseModel):
    start_date: Optional[datetime.date] = None
    days_ahead: int = Field(default=7, ge=1, le=31)
    vehicle_id: Optional[uuid.UUID] = None
    driver_id: Optional[uuid.UUID] = None


class GenerateDutiesResponse(BaseModel):
    roster_id: uuid.UUID
    created_count: int
    skipped_count: int
    duty_ids: List[uuid.UUID]


class RosterCsvImportRequest(BaseModel):
    customer_id: uuid.UUID
    csv_text: str = Field(..., min_length=10)
    default_booking_type: str = Field(default="ETS", min_length=1, max_length=64)
    default_duration_minutes: int = Field(default=120, ge=15, le=720)
    update_existing: bool = True

    @field_validator("csv_text")
    @classmethod
    def validate_csv_size(cls, value: str) -> str:
        if len(value.encode("utf-8")) > MAX_ROSTER_CSV_BYTES:
            raise ValueError(f"CSV must not exceed {MAX_ROSTER_CSV_BYTES} bytes")
        return value


class RosterCsvImportResponse(BaseModel):
    created_rosters: int
    updated_rosters: int
    total_stops: int
    roster_ids: List[uuid.UUID]


_DAY_NAME_MAP = {
    "mon": 0, "monday": 0, "0": 0,
    "tue": 1, "tuesday": 1, "1": 1,
    "wed": 2, "wednesday": 2, "2": 2,
    "thu": 3, "thursday": 3, "3": 3,
    "fri": 4, "friday": 4, "4": 4,
    "sat": 5, "saturday": 5, "5": 5,
    "sun": 6, "sunday": 6, "6": 6,
}


def _parse_weekdays(raw: str | None) -> List[int]:
    if not raw or not raw.strip():
        return [0, 1, 2, 3, 4]
    days = []
    for part in raw.replace("|", ",").replace(";", ",").replace(" ", ",").split(","):
        key = part.strip().lower()
        if key in _DAY_NAME_MAP:
            days.append(_DAY_NAME_MAP[key])
    return sorted(set(days)) or [0, 1, 2, 3, 4]


def _parse_opt_float(raw: str | None) -> Optional[float]:
    if raw is None or not str(raw).strip():
        return None
    try:
        return float(str(raw).strip())
    except ValueError:
        return None


def _is_night_shift(shift_time: str) -> bool:
    try:
        hour = int(shift_time.split(":")[0])
        return hour >= 20 or hour < 6
    except (ValueError, IndexError):
        return False


async def _select_confirmed_rate_card_version(
    ctx: OrgContext,
    customer_id: uuid.UUID,
    booking_type: str,
) -> uuid.UUID:
    selected = await select_rate_card_version(
        ctx.db,
        organisation_id=ctx.organisation_id,
        customer_id=customer_id,
        service_code=booking_type,
        effective_at=datetime.datetime.now(datetime.timezone.utc),
    )
    if not selected:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="No active paired rate card is available for this client and service.",
        )
    selected[1].is_immutable = True
    return selected[1].id


def _to_response(b: Booking) -> ShiftRosterResponse:
    from app.modules.operations.bookings.service import extract_primary_route_summary

    ri = b.route_info if isinstance(b.route_info, dict) else {}
    summary = extract_primary_route_summary(ri, "PASSENGER")
    return ShiftRosterResponse(
        id=b.id,
        organisation_id=b.service_provider_id,
        customer_id=b.customer_id,
        operating_unit_id=getattr(b, "operating_unit_id", None),
        route_code=b.route_code or "",
        route_name=b.route_name or "",
        booking_type=str(getattr(b.booking_type, "value", b.booking_type)),
        shift_label=b.shift_label or "",
        shift_time=b.shift_time or "09:00",
        duration_minutes=b.duration_minutes or 120,
        weekdays=list(b.weekdays) if isinstance(b.weekdays, list) else [0, 1, 2, 3, 4],
        pickup_address=str(summary["pickup_address"] or ""),
        drop_address=str(summary["drop_address"] or ""),
        default_driver_id=b.default_driver_id,
        default_vehicle_id=b.default_vehicle_id,
        stops=list(b.stops) if isinstance(b.stops, list) else [],
        escort_required=bool(b.escort_required),
        active=bool(b.active),
    )


def _route_info_payload(
    pickup_address: str,
    pickup_lat: Optional[float],
    pickup_lng: Optional[float],
    drop_address: str,
    drop_lat: Optional[float],
    drop_lng: Optional[float],
    route_code: Optional[str] = None,
) -> Dict[str, Any]:
    passenger_entry: Dict[str, Any] = {
        "pickup_address": pickup_address,
        **({"pickup_lat": pickup_lat} if pickup_lat is not None else {}),
        **({"pickup_lng": pickup_lng} if pickup_lng is not None else {}),
        "drop_address": drop_address,
        **({"drop_lat": drop_lat} if drop_lat is not None else {}),
        **({"drop_lng": drop_lng} if drop_lng is not None else {}),
    }
    return {
        **({"route_code": route_code} if route_code else {}),
        "passengers": [passenger_entry],
        "count": 1,
    }


@router.post("", response_model=ShiftRosterResponse, status_code=status.HTTP_201_CREATED)
async def create_roster(
    req: ShiftRosterCreate,
    ctx: OrgContext = Depends(require_org_permission("operations.rosters.create")),
):
    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.client_id and req.customer_id != scope.client_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Clients may only create rosters for their own account.")
    await ensure_customer(ctx, req.customer_id)
    effective_ou_id = req.operating_unit_id or await _resolve_service_operating_unit_id(
        ctx.db, ctx.organisation_id, req.booking_type.strip().upper(), req.customer_id
    )
    if effective_ou_id is not None:
        ou_exists = (
            await ctx.db.execute(
                select(OperatingUnit.id).where(
                    OperatingUnit.id == effective_ou_id,
                    OperatingUnit.organisation_id == ctx.organisation_id,
                )
            )
        ).scalar_one_or_none()
        if not ou_exists:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Operating unit not found")
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, effective_ou_id)
    if req.default_vehicle_id is not None:
        vehicle = (
            await ctx.db.execute(
                select(Vehicle).where(Vehicle.id == req.default_vehicle_id, Vehicle.organisation_id == ctx.organisation_id)
            )
        ).scalars().first()
        if not vehicle:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vehicle not found")
        await ensure_vehicle_access(ctx, ctx.db, vehicle, scope=scope)
    if req.default_driver_id is not None:
        drv = (
            await ctx.db.execute(
                select(Driver.id).where(Driver.id == req.default_driver_id, Driver.organisation_id == ctx.organisation_id)
            )
        ).scalar_one_or_none()
        if not drv:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Driver not found")

    code = req.route_code.strip().upper()
    dup = (
        await ctx.db.execute(
            select(Booking.id).where(
                Booking.service_provider_id == ctx.organisation_id,
                Booking.is_template.is_(True),
                Booking.route_code == code,
            )
        )
    ).first()
    if dup:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Route code already exists")

    escort = req.escort_required if req.escort_required is not None else _is_night_shift(req.shift_time)
    roster = Booking(
        id=uuid.uuid4(),
        booking_number=f"TPL-{code}"[:64],
        service_provider_id=ctx.organisation_id,
        customer_id=req.customer_id,
        operating_unit_id=effective_ou_id,
        booking_type=req.booking_type.strip().upper(),
        service_type=BookingServiceType.PASSENGER,
        duty_start_time=None,
        duty_end_time=None,
        route_info=_route_info_payload(
            req.pickup_address.strip(), req.pickup_lat, req.pickup_lng,
            req.drop_address.strip(), req.drop_lat, req.drop_lng,
            route_code=code,
        ),
        stops=[s.model_dump(mode="json") for s in req.stops],
        escort_required=escort,
        status=BookingStatus.TEMPLATE,
        source="ROSTER_TEMPLATE",
        audit_timestamps=[make_audit_entry("CREATED", ctx.user_id)],
        is_template=True,
        active=True,
        route_code=code,
        route_name=req.route_name.strip(),
        shift_label=req.shift_label.strip(),
        shift_time=req.shift_time,
        duration_minutes=req.duration_minutes,
        weekdays=sorted({d for d in req.weekdays if 0 <= d <= 6}),
        default_driver_id=req.default_driver_id,
        default_vehicle_id=req.default_vehicle_id,
    )
    ctx.db.add(roster)
    record_audit(
        ctx.db, ctx.organisation_id, ctx.user_id, "ROSTER_CREATED", "booking", roster.id, {"route_code": code}
    )
    await ctx.db.commit()
    await ctx.db.refresh(roster)
    return _to_response(roster)


@router.get("", response_model=List[ShiftRosterResponse])
async def list_rosters(
    active_only: bool = Query(True),
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=200),
    ctx: OrgContext = Depends(require_org_permission("operations.rosters.view")),
):
    stmt = select(Booking).where(
        Booking.service_provider_id == ctx.organisation_id,
        Booking.is_template.is_(True),
    )
    scope = await resolve_operational_scope(ctx, ctx.db)
    scope_clause = booking_scope_clause(scope, ctx.organisation_id)
    if scope_clause is not None:
        stmt = stmt.where(scope_clause)
    if active_only:
        stmt = stmt.where(Booking.active.is_(True))
    rows = (await ctx.db.execute(
        stmt.order_by(Booking.shift_time.asc()).offset(skip).limit(limit)
    )).scalars().all()
    return [_to_response(r) for r in rows]


@router.patch("/{roster_id}", response_model=ShiftRosterResponse)
async def update_roster(
    roster_id: uuid.UUID,
    req: ShiftRosterUpdate,
    ctx: OrgContext = Depends(require_org_permission("operations.rosters.edit")),
):
    roster = (
        await ctx.db.execute(
            select(Booking).where(
                Booking.id == roster_id,
                Booking.service_provider_id == ctx.organisation_id,
                Booking.is_template.is_(True),
            )
        )
    ).scalars().first()
    if not roster:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shift roster not found")
    scope = await resolve_operational_scope(ctx, ctx.db)
    await ensure_booking_access(ctx, ctx.db, roster, scope=scope)

    data = req.model_dump(exclude_unset=True)
    if "operating_unit_id" in data:
        if data["operating_unit_id"] is not None:
            ou_exists = (
                await ctx.db.execute(
                    select(OperatingUnit.id).where(
                        OperatingUnit.id == data["operating_unit_id"],
                        OperatingUnit.organisation_id == ctx.organisation_id,
                    )
                )
            ).scalar_one_or_none()
            if not ou_exists:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Operating unit not found")
        if scope.is_ou_restricted:
            await ensure_operating_unit_access(scope, data["operating_unit_id"])
    if data.get("default_vehicle_id") is not None:
        vehicle = (
            await ctx.db.execute(
                select(Vehicle).where(Vehicle.id == data["default_vehicle_id"], Vehicle.organisation_id == ctx.organisation_id)
            )
        ).scalars().first()
        if not vehicle:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vehicle not found")
        await ensure_vehicle_access(ctx, ctx.db, vehicle, scope=scope)
    if data.get("default_driver_id") is not None:
        drv = (
            await ctx.db.execute(
                select(Driver.id).where(Driver.id == data["default_driver_id"], Driver.organisation_id == ctx.organisation_id)
            )
        ).scalar_one_or_none()
        if not drv:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Driver not found")
    if "stops" in data and req.stops is not None:
        data["stops"] = [s.model_dump(mode="json") for s in req.stops]
    for k, v in data.items():
        setattr(roster, k, v)
    append_booking_audit(roster, "UPDATED", ctx.user_id)

    await ctx.db.commit()
    await ctx.db.refresh(roster)
    return _to_response(roster)


@router.post("/{roster_id}/generate-duties", response_model=GenerateDutiesResponse)
async def generate_duties_from_roster(
    roster_id: uuid.UUID,
    req: GenerateDutiesRequest = GenerateDutiesRequest(),
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.create")),
):
    scope = await resolve_operational_scope(ctx, ctx.db)
    if not caller_has_any_permission(ctx, "operations.bookings.confirm"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Missing permission: operations.bookings.confirm",
        )
    ensure_staff_duty_permission(
        ctx,
        scope,
        "operations.duties.create",
        "operations.dispatch.assign",
        "operations.bookings.edit",
    )
    roster = (
        await ctx.db.execute(
            select(Booking).where(
                Booking.id == roster_id,
                Booking.service_provider_id == ctx.organisation_id,
                Booking.is_template.is_(True),
            )
        )
    ).scalars().first()
    if not roster:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shift roster not found")
    await ensure_booking_access(ctx, ctx.db, roster, scope=scope)
    if not roster.active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Shift roster is inactive")

    effective_vehicle_id = req.vehicle_id or roster.default_vehicle_id
    if not effective_vehicle_id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="A vehicle is required to generate duties from this roster. Assign a Default Vehicle or select one now.",
        )
    vehicle = (
        await ctx.db.execute(
            select(Vehicle).where(Vehicle.id == effective_vehicle_id, Vehicle.organisation_id == ctx.organisation_id)
        )
    ).scalars().first()
    if not vehicle:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vehicle not found")
    await ensure_vehicle_access(ctx, ctx.db, vehicle, scope=scope)

    explicit_driver_id = req.driver_id or roster.default_driver_id
    if explicit_driver_id is not None:
        drv = (
            await ctx.db.execute(
                select(Driver.id).where(Driver.id == explicit_driver_id, Driver.organisation_id == ctx.organisation_id)
            )
        ).scalar_one_or_none()
        if not drv:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Driver not found")

    effective_ou_id = getattr(roster, "operating_unit_id", None) or await _resolve_service_operating_unit_id(
        ctx.db, ctx.organisation_id, str(roster.booking_type or "ETS"), roster.customer_id
    )

    base_date = req.start_date or datetime.datetime.now(IST).date()
    shift_time = roster.shift_time or "09:00"
    hour, minute = (int(p) for p in shift_time.split(":"))
    allowed_days = set(roster.weekdays if isinstance(roster.weekdays, list) else [])
    tpl_ri = roster.route_info if isinstance(roster.route_info, dict) else {}
    duration = roster.duration_minutes or 120

    ist = IST
    created_ids: List[uuid.UUID] = []
    skipped = 0
    planned_roster_duties: List[tuple[str, Optional[uuid.UUID], Optional[uuid.UUID], TimeWindow]] = []

    candidate_markers = {
        f"ROSTER:{roster.id}:{(base_date + datetime.timedelta(days=offset)).isoformat()}"
        for offset in range(req.days_ahead)
        if (base_date + datetime.timedelta(days=offset)).weekday() in allowed_days
    }
    existing_markers = set(
        (
            await ctx.db.execute(
                select(Duty.notes).where(
                    Duty.organisation_id == ctx.organisation_id,
                    Duty.notes.in_(candidate_markers),
                )
            )
        ).scalars().all()
    )
    await ensure_quota_capacity(
        ctx.db,
        ctx.organisation_id,
        "duties",
        len(candidate_markers - existing_markers),
    )

    for offset in range(req.days_ahead):
        day = base_date + datetime.timedelta(days=offset)
        if day.weekday() not in allowed_days:
            continue

        duty_win = resolve_window(
            datetime.datetime(day.year, day.month, day.day, hour, minute, tzinfo=ist),
            datetime.datetime(day.year, day.month, day.day, hour, minute, tzinfo=ist) + datetime.timedelta(minutes=duration),
            fill_default_end_if_missing=False,
            label=f"roster {roster.route_code} ({day.isoformat()})",
        )
        sched_start = duty_win.start
        sched_end = duty_win.end
        marker = f"ROSTER:{roster.id}:{day.isoformat()}"

        # Idempotent: skip if already generated for this roster + day.
        if marker in existing_markers:
            skipped += 1
            continue

        resolved_driver_id = explicit_driver_id
        if resolved_driver_id is None and effective_vehicle_id is not None:
            pairing = await resolve_driver_for_vehicle(
                ctx.db, ctx.organisation_id, effective_vehicle_id, at_time=sched_start
            )
            if pairing:
                resolved_driver_id = pairing.driver_id

        await assert_no_duty_conflicts(
            ctx.db,
            ctx.organisation_id,
            window=duty_win,
            vehicle_id=effective_vehicle_id,
            driver_id=resolved_driver_id,
            planned_duties=planned_roster_duties,
        )
        planned_roster_duties.append((f"Roster {roster.route_code} ({day.isoformat()})", effective_vehicle_id, resolved_driver_id, duty_win))

        pin = str(secrets.randbelow(9000) + 1000)
        raw_stops = roster.stops if isinstance(roster.stops, list) else []
        daily_stops: List[Dict[str, Any]] = []
        for idx, st in enumerate(raw_stops, start=1):
            stop_copy = dict(st)
            stop_copy["seq"] = int(stop_copy.get("seq") or idx)
            stop_copy["status"] = "PENDING"
            if str(stop_copy.get("stop_type", "PICKUP")).upper() == "PICKUP" and not stop_copy.get("boarding_pin"):
                stop_copy["boarding_pin"] = str(secrets.randbelow(9000) + 1000)
            daily_stops.append(stop_copy)

        pickup_stops_count = sum(1 for st in daily_stops if str(st.get("stop_type", "PICKUP")).upper() == "PICKUP")
        pax_count = pickup_stops_count or len(daily_stops) or 1

        rate_card_ver_id = await _select_confirmed_rate_card_version(
            ctx, roster.customer_id, str(roster.booking_type or "ETS")
        )
        booking_num = await next_booking_number(ctx.db, ctx.organisation_id)
        booking = Booking(
            id=uuid.uuid4(),
            booking_number=booking_num,
            service_provider_id=ctx.organisation_id,
            customer_id=roster.customer_id,
            operating_unit_id=effective_ou_id,
            rate_card_version_id=rate_card_ver_id,
            booking_type=str(roster.booking_type or "ETS"),
            service_type=BookingServiceType.PASSENGER,
            duty_start_time=sched_start,
            duty_end_time=sched_end,
            route_info={
                **({"passengers": list(tpl_ri["passengers"])} if isinstance(tpl_ri.get("passengers"), list) and tpl_ri["passengers"] else {}),
                "route_code": roster.route_code,
                "count": pax_count,
            },
            stops=daily_stops,
            boarding_pin=pin,
            escort_required=roster.escort_required,
            status=BookingStatus.CONFIRMED,
            source="ROSTER",
            is_template=False,
            parent_booking_id=roster.id,
            audit_timestamps=[make_audit_entry("CREATED", ctx.user_id)],
        )
        ctx.db.add(booking)
        await ctx.db.flush()

        has_assignment = bool(resolved_driver_id and effective_vehicle_id)
        duty = Duty(
            id=uuid.uuid4(),
            duty_number=f"DT-{day.year}-{uuid.uuid4().hex[:8].upper()}",
            organisation_id=ctx.organisation_id,
            booking_id=booking.id,
            driver_id=resolved_driver_id,
            vehicle_id=effective_vehicle_id,
            scheduled_start_time=sched_start,
            scheduled_end_time=sched_end,
            status=DutyStatus.ASSIGNED if has_assignment else DutyStatus.UNASSIGNED,
            notes=marker,
        )
        ctx.db.add(duty)
        created_ids.append(duty.id)

    record_audit(
        ctx.db, ctx.organisation_id, ctx.user_id, "ROSTER_DUTIES_GENERATED", "booking", roster.id,
        {"created_count": len(created_ids), "skipped_count": skipped},
    )
    await ctx.db.commit()
    return GenerateDutiesResponse(
        roster_id=roster.id,
        created_count=len(created_ids),
        skipped_count=skipped,
        duty_ids=created_ids,
    )


@router.post("/import-csv", response_model=RosterCsvImportResponse, status_code=status.HTTP_200_OK)
async def import_rosters_csv(
    req: RosterCsvImportRequest,
    ctx: OrgContext = Depends(require_org_permission("operations.rosters.create")),
):
    """Import or update roster templates (bookings.is_template=True) + ordered employee stops from CSV grouped by route_code."""
    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.client_id and req.customer_id != scope.client_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Clients may only import rosters for their own account.")
    await ensure_customer(ctx, req.customer_id)
    reader = csv.DictReader(io.StringIO(req.csv_text.strip()))
    if not reader.fieldnames:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Empty or invalid CSV header")

    grouped: Dict[str, List[Dict[str, str]]] = defaultdict(list)
    for row_number, raw_row in enumerate(reader, start=1):
        if row_number > MAX_ROSTER_CSV_ROWS:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Roster CSV supports at most {MAX_ROSTER_CSV_ROWS} data rows",
            )
        row = {str(k).strip().lower(): (str(v).strip() if v is not None else "") for k, v in raw_row.items() if k}
        rc = (row.get("route_code") or "").upper()
        addr = row.get("address") or row.get("pickup_address") or ""
        if not rc or len(addr) < 3:
            continue
        row["_resolved_address"] = addr
        grouped[rc].append(row)
        if len(grouped) > MAX_ROSTER_CSV_ROUTES:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Roster CSV supports at most {MAX_ROSTER_CSV_ROUTES} routes",
            )

    if not grouped:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No valid rows found (requires route_code and address columns)",
        )

    created_count = 0
    updated_count = 0
    total_stops = 0
    roster_ids: List[uuid.UUID] = []

    existing_templates = (
        await ctx.db.execute(
            select(Booking).where(
                Booking.service_provider_id == ctx.organisation_id,
                Booking.is_template.is_(True),
                Booking.route_code.in_(list(grouped)),
            )
        )
    ).scalars().all()
    existing_by_route = {booking.route_code: booking for booking in existing_templates}

    for route_code, rows in grouped.items():
        first = rows[0]
        shift_time = str(first.get("shift_time") or "09:00").strip()
        if len(shift_time) == 4 and ":" in shift_time:
            shift_time = f"0{shift_time}"
        if not _SHIFT_TIME_RE.fullmatch(shift_time):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Invalid shift_time '{shift_time}' for route '{route_code}'; expected HH:MM (24h)",
            )
        shift_label = first.get("shift_label") or f"Shift {shift_time}"
        route_name = first.get("route_name") or route_code
        weekdays = _parse_weekdays(first.get("weekdays"))
        default_bt = req.default_booking_type.strip().upper() or "ETS"
        b_type = (first.get("booking_type") or "").strip().upper() or default_bt

        escort_raw = (first.get("escort_required") or "").lower()
        escort = (
            escort_raw in {"1", "true", "yes", "y"}
            if escort_raw
            else _is_night_shift(shift_time)
        )

        stops_models: List[BookingStop] = []
        for idx, r in enumerate(rows, start=1):
            s_type = (r.get("stop_type") or "PICKUP").upper()
            if s_type not in {"PICKUP", "DROP"}:
                s_type = "PICKUP"
            stops_models.append(
                BookingStop(
                    seq=idx,
                    stop_type=s_type,
                    address=r["_resolved_address"],
                    lat=_parse_opt_float(r.get("lat")),
                    lng=_parse_opt_float(r.get("lng")),
                    contact_name=r.get("employee_name") or r.get("contact_name") or None,
                    contact_phone=r.get("phone") or r.get("contact_phone") or None,
                    employee_id=r.get("employee_id") or None,
                    boarding_pin=(r.get("boarding_pin") or None),
                )
            )
        stops_json = [s.model_dump(mode="json") for s in stops_models]
        total_stops += len(stops_json)

        pickups = [s for s in stops_models if s.stop_type == "PICKUP"]
        drops = [s for s in stops_models if s.stop_type == "DROP"]
        first_pickup = pickups[0] if pickups else stops_models[0]
        last_drop = drops[-1] if drops else None

        ri_payload = _route_info_payload(
            first_pickup.address,
            first_pickup.lat,
            first_pickup.lng,
            first.get("drop_address") or (last_drop.address if last_drop else stops_models[-1].address),
            last_drop.lat if last_drop else None,
            last_drop.lng if last_drop else None,
            route_code=route_code,
        )

        existing = existing_by_route.get(route_code)
        effective_ou_id = await _resolve_service_operating_unit_id(
            ctx.db, ctx.organisation_id, b_type, req.customer_id
        )
        if scope.is_ou_restricted:
            await ensure_operating_unit_access(scope, effective_ou_id)

        if existing:
            await ensure_booking_access(ctx, ctx.db, existing, scope=scope)
            if existing.customer_id != req.customer_id:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Route code '{route_code}' already belongs to another customer",
                )
            if not req.update_existing:
                roster_ids.append(existing.id)
                continue
            existing.operating_unit_id = effective_ou_id
            existing.route_name = route_name
            existing.booking_type = b_type
            existing.shift_label = shift_label
            existing.shift_time = shift_time
            existing.weekdays = weekdays
            existing.route_info = ri_payload
            existing.stops = stops_json
            existing.escort_required = escort
            existing.active = True
            append_booking_audit(existing, "UPDATED", ctx.user_id)
            updated_count += 1
            roster_ids.append(existing.id)
        else:
            roster = Booking(
                id=uuid.uuid4(),
                booking_number=f"TPL-{route_code}"[:64],
                service_provider_id=ctx.organisation_id,
                customer_id=req.customer_id,
                operating_unit_id=effective_ou_id,
                booking_type=b_type,
                service_type=BookingServiceType.PASSENGER,
                duty_start_time=None,
                duty_end_time=None,
                route_info=ri_payload,
                stops=stops_json,
                escort_required=escort,
                status=BookingStatus.TEMPLATE,
                source="ROSTER_TEMPLATE",
                audit_timestamps=[make_audit_entry("CREATED", ctx.user_id)],
                is_template=True,
                active=True,
                route_code=route_code,
                route_name=route_name,
                shift_label=shift_label,
                shift_time=shift_time,
                duration_minutes=req.default_duration_minutes,
                weekdays=weekdays,
            )
            ctx.db.add(roster)
            created_count += 1
            roster_ids.append(roster.id)

    record_audit(
        ctx.db, ctx.organisation_id, ctx.user_id, "ROSTER_CSV_IMPORTED", "booking", roster_ids[0],
        {"created_rosters": created_count, "updated_rosters": updated_count, "total_stops": total_stops},
    )
    await ctx.db.commit()
    return RosterCsvImportResponse(
        created_rosters=created_count,
        updated_rosters=updated_count,
        total_stops=total_stops,
        roster_ids=roster_ids,
    )
