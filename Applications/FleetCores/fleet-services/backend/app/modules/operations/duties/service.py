from collections import OrderedDict
import datetime
import logging
import time
import uuid
from typing import Optional
from fastapi import HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import OrgContext
from app.core.audit import record_audit
from app.core.passenger_notify import notify_passengers_for_duty
from app.core.push import send_duty_assigned_push, send_duty_dispatched_push
from app.core.time_engine import assert_no_duty_conflicts, normalize_utc, resolve_window
from app.core.tenant_quotas import ensure_quota_capacity
from app.core.websocket import ws_manager
from app.modules.core.devices.models import DeviceToken
from app.modules.crm.clients.models import Client
from app.modules.crm.vendors.models import Vendor
from app.modules.fleet.drivers.models import Driver
from app.modules.fleet.vehicles.models import Vehicle
from app.modules.operations.access_scope import (
    duty_scope_clause,
    ensure_booking_access,
    ensure_duty_access,
    ensure_staff_duty_permission,
    ensure_vehicle_access,
    resolve_operational_scope,
)
from app.modules.operations.bookings.models import Booking
from app.modules.operations.bookings.enums import BookingStatus
from app.modules.operations.bookings.schemas import BookingStop
from app.modules.operations.bookings.service import (
    _standard_field_validation_payload,
    _normalize_route_info,
    append_booking_audit,
    extract_primary_route_summary,
    validate_booking_standard_fields,
)
from app.modules.operations.booking_field_schemas.service import (
    resolve_effective_schema,
    validate_booking_custom_fields,
)
from app.modules.operations.duties.models import Duty
from app.modules.operations.operating_units.models import OperatingUnit
from app.modules.operations.trips.enums import TripStatus
from app.modules.operations.trips.models import Trip, TripEvent
from app.modules.operations.vehicle_driver_assignments.service import resolve_driver_for_vehicle
from app.modules.operations.duties.schemas import (
    DutyAssignRequest,
    DutyBookingSummary,
    DutyBulkDispatchRequest,
    DutyBulkDispatchResponse,
    DutyBulkCompleteResponse,
    DutyBulkUpdateRequest,
    DutyBulkUpdateResponse,
    DutyCreate,
    DutyDriverSummary,
    DutyResponse,
    DutyStatus,
    DutyStopUpdateRequest,
    DutyTripSummary,
    DutyUpdateRequest,
    DutyVehicleSummary,
    EscortVerifyRequest,
    SafeDropConfirmRequest,
    SlaSafetyAuditRow,
    SlaSafetyReportResponse,
)

logger = logging.getLogger("zolexora.duties")


_PIN_FAILURES: OrderedDict[tuple[uuid.UUID, uuid.UUID], tuple[int, float]] = OrderedDict()
_PIN_MAX_ATTEMPTS = 5
_PIN_LOCKOUT_SECONDS = 900.0


def _check_duty_pin_rate_limit(duty_id: uuid.UUID, user_id: uuid.UUID) -> None:
    key = (duty_id, user_id)
    hit = _PIN_FAILURES.get(key)
    if not hit:
        return
    count, expires_at = hit
    now = time.monotonic()
    if expires_at <= now:
        _PIN_FAILURES.pop(key, None)
        return
    if count >= _PIN_MAX_ATTEMPTS:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many failed boarding PIN attempts. Try again later.",
        )


def _record_duty_pin_failure(duty_id: uuid.UUID, user_id: uuid.UUID) -> None:
    key = (duty_id, user_id)
    now = time.monotonic()
    hit = _PIN_FAILURES.get(key)
    count = (hit[0] + 1) if hit and hit[1] > now else 1
    while _PIN_FAILURES and next(iter(_PIN_FAILURES.values()))[1] <= now:
        _PIN_FAILURES.popitem(last=False)
    while len(_PIN_FAILURES) >= 10_000:
        _PIN_FAILURES.popitem(last=False)
    _PIN_FAILURES[key] = (count, now + _PIN_LOCKOUT_SECONDS)


def _clear_duty_pin_failures(duty_id: uuid.UUID, user_id: uuid.UUID) -> None:
    _PIN_FAILURES.pop((duty_id, user_id), None)


async def _get(ctx: OrgContext, duty_id: uuid.UUID, *, scope=None, lock: bool = False) -> Duty:
    stmt = select(Duty).where(Duty.id == duty_id, Duty.organisation_id == ctx.organisation_id)
    if lock:
        stmt = stmt.with_for_update()
    res = await ctx.db.execute(stmt)
    duty = res.scalars().first()
    if not duty:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Duty not found")
    await ensure_duty_access(ctx, ctx.db, duty, scope=scope)
    return duty


async def _ensure_in_org(ctx: OrgContext, model, entity_id: uuid.UUID, label: str) -> None:
    org_col = getattr(model, "organisation_id", None)
    if org_col is None:
        org_col = getattr(model, "service_provider_id")
    res = await ctx.db.execute(select(model.id).where(model.id == entity_id, org_col == ctx.organisation_id))
    if not res.scalar():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"{label} not found")


async def _ensure_vehicle_in_scope(
    ctx: OrgContext,
    vehicle_id: uuid.UUID,
    *,
    scope=None,
) -> Vehicle:
    vehicle = (
        await ctx.db.execute(
            select(Vehicle).where(Vehicle.id == vehicle_id, Vehicle.organisation_id == ctx.organisation_id)
        )
    ).scalars().first()
    if not vehicle:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vehicle not found")
    await ensure_vehicle_access(ctx, ctx.db, vehicle, scope=scope)
    return vehicle


def _audit(ctx: OrgContext, duty: Duty, event: str, previous: Optional[DutyStatus], extra: Optional[dict] = None) -> None:
    record_audit(ctx.db, ctx.organisation_id, ctx.user_id, event, "duty", duty.id, {
        "duty_number": duty.duty_number,
        "previous_status": previous.value if previous else None,
        "new_status": duty.status.value,
        **(extra or {}),
    })


async def _commit_and_broadcast(ctx: OrgContext, duty: Duty, event: str) -> DutyResponse:
    await ctx.db.commit()
    await ws_manager.broadcast_to_org(
        ctx.organisation_id, event, {"duty_id": str(duty.id), "duty_number": duty.duty_number, "booking_id": str(duty.booking_id)}
    )
    # Fire-and-forget push to the assigned driver (if any token registered)
    if duty.driver_id and event in ("duty.assigned", "duty.dispatched"):
        await _push_to_driver(ctx, duty, event)
    return DutyResponse.model_validate(duty)


async def _push_to_driver(ctx: OrgContext, duty: Duty, event: str) -> None:
    """Look up the driver's push token and send a notification. Best-effort."""
    try:
        # driver_id is the Profile UUID; DeviceToken.user_id maps to the same identity
        stmt = select(DeviceToken).where(DeviceToken.user_id == duty.driver_id).limit(1)
        result = await ctx.db.execute(stmt)
        row = result.scalars().first()
        if not row:
            return
        if event == "duty.assigned":
            await send_duty_assigned_push(
                driver_token=row.token,
                duty_number=duty.duty_number,
                duty_id=str(duty.id),
            )
        elif event == "duty.dispatched":
            await send_duty_dispatched_push(
                driver_token=row.token,
                duty_number=duty.duty_number,
                duty_id=str(duty.id),
            )
    except Exception as exc:  # pragma: no cover
        import logging
        logging.getLogger("zolexora.duties").warning("Push failed for duty %s: %s", duty.id, exc)


async def create_duty(ctx: OrgContext, req: DutyCreate) -> DutyResponse:
    scope = await resolve_operational_scope(ctx, ctx.db)
    ensure_staff_duty_permission(
        ctx,
        scope,
        "operations.duties.create",
        "operations.dispatch.assign",
        "operations.bookings.edit",
    )

    booking = (
        await ctx.db.execute(
            select(Booking)
            .where(
                Booking.id == req.booking_id,
                Booking.service_provider_id == ctx.organisation_id,
                Booking.is_template.is_(False),
            )
            .with_for_update()
        )
    ).scalars().first()
    if not booking:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found")
    await ensure_booking_access(ctx, ctx.db, booking, scope=scope)
    if not booking.customer_id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="A client is required on the booking before creating a duty.",
        )
    if booking.status != BookingStatus.CONFIRMED or booking.rate_card_version_id is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Confirm the booking and lock its rate card before creating a duty.",
        )
    if not req.vehicle_id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="A vehicle is required to create a duty.",
        )

    if req.driver_id is not None or (req.driver_zolexora_id and req.driver_zolexora_id.strip()):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=(
                "Manual driver assignment on duties is disabled. "
                "Assign the driver in Vehicle-Driver Pairing for this duty's timestamp window."
            ),
        )
    await _ensure_vehicle_in_scope(ctx, req.vehicle_id, scope=scope)
    pairing = await resolve_driver_for_vehicle(
        ctx.db, ctx.organisation_id, req.vehicle_id, at_time=req.scheduled_start_time
    )
    driver_id = pairing.driver_id if pairing else None

    duty_win = resolve_window(
        req.scheduled_start_time,
        req.scheduled_end_time,
        fill_default_end_if_missing=False,
        label="duty schedule",
    )
    await assert_no_duty_conflicts(
        ctx.db,
        ctx.organisation_id,
        window=duty_win,
        vehicle_id=req.vehicle_id,
        driver_id=driver_id,
    )

    await ensure_quota_capacity(ctx.db, ctx.organisation_id, "duties", 1)

    duty = Duty(
        duty_number=f"DTY-{datetime.datetime.now().year}-{uuid.uuid4().hex[:8].upper()}",
        organisation_id=ctx.organisation_id,
        booking_id=req.booking_id,
        driver_id=driver_id,
        vehicle_id=req.vehicle_id,
        supervisor_id=req.supervisor_id,
        supervisor_name=req.supervisor_name.strip() if req.supervisor_name else None,
        supervisor_phone=req.supervisor_phone.strip() if req.supervisor_phone else None,
        scheduled_start_time=duty_win.start,
        scheduled_end_time=duty_win.end,
        notes=req.notes,
        status=DutyStatus.ASSIGNED if (driver_id and req.vehicle_id) else DutyStatus.UNASSIGNED,
    )
    ctx.db.add(duty)
    await ctx.db.flush()
    _audit(ctx, duty, "DUTY_CREATED", None)
    return await _commit_and_broadcast(ctx, duty, "duty.created")


async def enrich_duties(db: AsyncSession, duties: list[Duty]) -> list[DutyResponse]:
    """Batch-hydrates booking/client, vehicle, driver, and trip summaries without N+1 queries."""
    if not duties:
        return []

    booking_ids = {d.booking_id for d in duties if d.booking_id}
    vehicle_ids = {d.vehicle_id for d in duties if d.vehicle_id}
    driver_ids = {d.driver_id for d in duties if d.driver_id}
    vendor_ids: set[uuid.UUID] = set()
    duty_ids = [d.id for d in duties]

    bookings_map: dict[uuid.UUID, Booking] = {}
    clients_map: dict[uuid.UUID, Client] = {}
    vehicles_map: dict[uuid.UUID, Vehicle] = {}
    drivers_map: dict[uuid.UUID, Driver] = {}
    trips_map: dict[uuid.UUID, Trip] = {}

    if booking_ids:
        b_rows = (await db.execute(select(Booking).where(Booking.id.in_(booking_ids)))).scalars().all()
        bookings_map = {b.id: b for b in b_rows}
        client_ids = {b.customer_id for b in b_rows if b.customer_id}
        if client_ids:
            c_rows = (await db.execute(select(Client).where(Client.id.in_(client_ids)))).scalars().all()
            clients_map = {c.id: c for c in c_rows}
        ou_ids = {b.operating_unit_id for b in b_rows if getattr(b, "operating_unit_id", None)}
    else:
        ou_ids = set()

    ou_map: dict[uuid.UUID, OperatingUnit] = {}
    if ou_ids:
        ou_rows = (await db.execute(select(OperatingUnit).where(OperatingUnit.id.in_(ou_ids)))).scalars().all()
        ou_map = {ou.id: ou for ou in ou_rows}

    if vehicle_ids:
        v_rows = (await db.execute(select(Vehicle).where(Vehicle.id.in_(vehicle_ids)))).scalars().all()
        vehicles_map = {v.id: v for v in v_rows}
        vendor_ids = {v.vendor_id for v in v_rows if v.vendor_id}

    vendors_map: dict[uuid.UUID, Vendor] = {}
    if vendor_ids:
        vendor_rows = (await db.execute(select(Vendor).where(Vendor.id.in_(vendor_ids)))).scalars().all()
        vendors_map = {vendor.id: vendor for vendor in vendor_rows}

    if driver_ids:
        d_rows = (await db.execute(select(Driver).where(Driver.id.in_(driver_ids)))).scalars().all()
        drivers_map = {dr.id: dr for dr in d_rows}

    t_rows = (await db.execute(select(Trip).where(Trip.duty_id.in_(duty_ids)))).scalars().all()
    trips_map = {t.duty_id: t for t in t_rows}

    enriched: list[DutyResponse] = []
    for d in duties:
        base = DutyResponse.model_validate(d)
        base.start_time = d.actual_start_time
        base.end_time = d.actual_end_time
        b = bookings_map.get(d.booking_id)
        if b:
            c = clients_map.get(b.customer_id) if b.customer_id else None
            ou = ou_map.get(b.operating_unit_id) if getattr(b, "operating_unit_id", None) else None
            ri = b.route_info if isinstance(b.route_info, dict) else {}
            cargo_items = ri.get("cargo_items") if isinstance(ri.get("cargo_items"), list) else []
            raw_weight = ri.get("weight_kg")
            if raw_weight in (None, "") and cargo_items:
                raw_weight = sum(float(item.get("weight_kg") or 0) for item in cargo_items if isinstance(item, dict))
            try:
                weight_kg = float(raw_weight) if raw_weight not in (None, "") else None
            except (TypeError, ValueError):
                weight_kg = None
            pax_list = ri.get("passengers") if isinstance(ri.get("passengers"), list) else []
            raw_pax_count = ri.get("count") or (len(pax_list) if pax_list else None) or ri.get("passenger_count")
            try:
                pax_count = int(raw_pax_count) if raw_pax_count not in (None, "") else None
            except (TypeError, ValueError):
                pax_count = None
            svc_val = b.service_type.value if hasattr(b.service_type, "value") else str(b.service_type)
            summary = extract_primary_route_summary(ri, svc_val)
            cargo_desc = ri.get("material") or ri.get("description")
            if not cargo_desc and cargo_items:
                cargo_desc = ", ".join(str(i.get("material", "")).strip() for i in cargo_items if isinstance(i, dict) and i.get("material"))
            base.booking = DutyBookingSummary(
                id=b.id,
                customer_id=b.customer_id,
                operating_unit_id=getattr(b, "operating_unit_id", None),
                operating_unit_name=ou.name if ou else None,
                booking_number=b.booking_number,
                booking_type=b.booking_type.value if hasattr(b.booking_type, "value") else str(b.booking_type),
                service_type=svc_val,
                customer_name=c.name if c else None,
                customer_zolexora_id=c.zolexora_id if c else None,
                customer_phone=c.phone if c else None,
                passenger_name=summary["name"],
                passenger_phone=summary["phone"],
                passenger_count=pax_count,
                shift_label=b.shift_label or ri.get("flight_no"),
                pickup_address=summary["pickup_address"],
                pickup_lat=summary["pickup_lat"],
                pickup_lng=summary["pickup_lng"],
                drop_address=summary["drop_address"],
                drop_lat=summary["drop_lat"],
                drop_lng=summary["drop_lng"],
                duty_start_time=b.duty_start_time,
                duty_end_time=b.duty_end_time,
                route_info=ri,
                vehicle_requirements=b.vehicle_requirements if isinstance(b.vehicle_requirements, dict) else {},
                driver_requirements=b.driver_requirements if isinstance(b.driver_requirements, dict) else {},
                cargo_description=cargo_desc,
                cargo_weight_kg=weight_kg,
                special_instructions=b.operational_instructions,
                eway_bill_number=b.eway_bill_number,
                eway_bill_valid_until=b.eway_bill_valid_until,
                stops=b.stops if isinstance(b.stops, list) else [],
                boarding_pin=b.boarding_pin,
                escort_required=bool(b.escort_required),
                escort_guard_name=b.escort_guard_name,
                safe_drop_confirmed_at=b.safe_drop_confirmed_at,
                schema_name=b.schema_name,
                custom_fields=b.custom_fields if isinstance(b.custom_fields, dict) else {},
            )

        v = vehicles_map.get(d.vehicle_id) if d.vehicle_id else None
        if v:
            base.vehicle = DutyVehicleSummary(
                id=v.id,
                registration_number=v.registration_number,
                make=v.make,
                model=v.model,
                fuel_type=v.fuel_type.value if hasattr(v.fuel_type, "value") else str(v.fuel_type),
                odometer_km=float(v.odometer_km) if v.odometer_km is not None else None,
                vendor_id=v.vendor_id,
                vendor_zolexora_id=vendors_map.get(v.vendor_id).zolexora_id if v.vendor_id and vendors_map.get(v.vendor_id) else None,
            )

        dr = drivers_map.get(d.driver_id) if d.driver_id else None
        if dr:
            base.driver = DutyDriverSummary(
                id=dr.id,
                full_name=dr.full_name,
                phone=dr.phone,
                vendor_id=dr.vendor_id,
                zolexora_id=dr.zolexora_id,
            )
            base.driver_zolexora_id = dr.zolexora_id

        tr = trips_map.get(d.id)
        if tr:
            base.start_km = float(tr.start_odometer)
            base.end_km = float(tr.end_odometer) if tr.end_odometer is not None else None
            base.trip = DutyTripSummary(
                id=tr.id,
                trip_number=tr.trip_number,
                status=tr.status.value if hasattr(tr.status, "value") else str(tr.status),
                start_odometer=float(tr.start_odometer),
                end_odometer=float(tr.end_odometer) if tr.end_odometer is not None else None,
                total_distance_km=float(tr.total_distance_km) if tr.total_distance_km is not None else None,
                start_timestamp=tr.start_timestamp,
                end_timestamp=tr.end_timestamp,
                share_token=tr.share_token,
                completion_data=tr.completion_data or {},
                completion_fields=tr.completion_fields or [],
                toll_amount=float(tr.toll_amount),
                fuel_amount=float(tr.fuel_amount),
                parking_amount=float(tr.parking_amount),
                waiting_minutes=tr.waiting_minutes,
                pod_attachment_url=tr.pod_attachment_url,
                pod_notes=tr.pod_notes,
                operational_receipts=list(tr.operational_receipts or []),
            )
        enriched.append(base)
    return enriched


def apply_duty_search_filter(stmt, organisation_id: uuid.UUID, search: Optional[str]):
    """Filter a Duty query by duty number, booking number/addresses, vehicle registration, or driver name."""
    if not search or not search.strip():
        return stmt
    q = f"%{search.strip()}%"
    matching_bookings = select(Booking.id).where(
        Booking.service_provider_id == organisation_id,
        or_(
            Booking.booking_number.ilike(q),
            Booking.route_info["route_code"].astext.ilike(q),
            Booking.route_info["passengers"].astext.ilike(q),
            Booking.route_info["cargo_items"].astext.ilike(q),
            Booking.route_info["pickup_address"].astext.ilike(q),
            Booking.route_info["drop_address"].astext.ilike(q),
        ),
    )
    matching_vehicles = select(Vehicle.id).where(
        Vehicle.organisation_id == organisation_id,
        Vehicle.registration_number.ilike(q),
    )
    matching_drivers = select(Driver.id).where(
        Driver.organisation_id == organisation_id,
        Driver.full_name.ilike(q),
    )
    return stmt.where(
        or_(
            Duty.duty_number.ilike(q),
            Duty.booking_id.in_(matching_bookings),
            Duty.vehicle_id.in_(matching_vehicles),
            Duty.driver_id.in_(matching_drivers),
        )
    )


async def list_duties(
    ctx: OrgContext,
    status_filter: Optional[DutyStatus] = None,
    driver_id: Optional[uuid.UUID] = None,
    vehicle_id: Optional[uuid.UUID] = None,
    vendor_id: Optional[uuid.UUID] = None,
    skip: int = 0,
    limit: int = 50,
    search: Optional[str] = None,
    date_from: Optional[datetime.datetime] = None,
    date_to: Optional[datetime.datetime] = None,
    booking_id: Optional[uuid.UUID] = None,
) -> list[DutyResponse]:
    scope = await resolve_operational_scope(ctx, ctx.db)
    ensure_staff_duty_permission(
        ctx,
        scope,
        "operations.duties.view",
        "operations.dispatch.view",
        "operations.bookings.view",
        allow_persona=True,
    )
    stmt = select(Duty).where(Duty.organisation_id == ctx.organisation_id)
    scope_clause = duty_scope_clause(scope, ctx.organisation_id)
    if scope_clause is not None:
        stmt = stmt.where(scope_clause)
    if status_filter:
        stmt = stmt.where(Duty.status == status_filter)
    if driver_id:
        stmt = stmt.where(Duty.driver_id == driver_id)
    if vehicle_id:
        stmt = stmt.where(Duty.vehicle_id == vehicle_id)
    if vendor_id:
        vendor_vehicles = select(Vehicle.id).where(Vehicle.organisation_id == ctx.organisation_id, Vehicle.vendor_id == vendor_id)
        vendor_drivers = select(Driver.id).where(Driver.organisation_id == ctx.organisation_id, Driver.vendor_id == vendor_id)
        stmt = stmt.where(or_(Duty.vehicle_id.in_(vendor_vehicles), Duty.driver_id.in_(vendor_drivers)))
    if booking_id:
        stmt = stmt.where(Duty.booking_id == booking_id)
    if date_from:
        stmt = stmt.where(Duty.scheduled_start_time >= date_from)
    if date_to:
        stmt = stmt.where(Duty.scheduled_start_time <= date_to)
    stmt = apply_duty_search_filter(stmt, ctx.organisation_id, search)
    stmt = stmt.order_by(Duty.created_at.desc()).limit(limit).offset(skip)
    res = await ctx.db.execute(stmt)
    return await enrich_duties(ctx.db, list(res.scalars().all()))


async def get_duty(ctx: OrgContext, duty_id: uuid.UUID) -> DutyResponse:
    scope = await resolve_operational_scope(ctx, ctx.db)
    ensure_staff_duty_permission(
        ctx,
        scope,
        "operations.duties.view",
        "operations.dispatch.view",
        "operations.bookings.view",
        allow_persona=True,
    )
    duty = await _get(ctx, duty_id, scope=scope)
    return (await enrich_duties(ctx.db, [duty]))[0]


_BOOKING_PRICING_FIELDS = {
    "duty_start_time",
    "duty_end_time",
    "route_info",
    "vehicle_requirements",
    "driver_requirements",
    "stops",
    "escort_required",
    "custom_fields",
}
_BOOKING_EDITABLE_FROM_DUTY = _BOOKING_PRICING_FIELDS | {
    "operational_instructions",
    "eway_bill_number",
    "eway_bill_valid_until",
    "escort_guard_name",
    "boarding_pin",
}


async def update_duty(ctx: OrgContext, duty_id: uuid.UUID, req: DutyUpdateRequest) -> DutyResponse:
    scope = await resolve_operational_scope(ctx, ctx.db)
    ensure_staff_duty_permission(ctx, scope, "operations.duties.edit", "operations.dispatch.assign")
    duty = await _get(ctx, duty_id, scope=scope)
    if duty.status in (DutyStatus.DUTY_COMPLETED, DutyStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot edit duty in status {duty.status.value}.",
        )
    data = req.model_dump(exclude_unset=True)
    new_start = data.get("scheduled_start_time", duty.scheduled_start_time)
    new_end = data.get("scheduled_end_time", duty.scheduled_end_time)
    if "scheduled_start_time" in data or "scheduled_end_time" in data:
        duty_win = resolve_window(
            new_start,
            new_end,
            fill_default_end_if_missing=False,
            label="duty schedule",
        )
        data["scheduled_start_time"] = duty_win.start
        data["scheduled_end_time"] = duty_win.end
        await assert_no_duty_conflicts(
            ctx.db,
            ctx.organisation_id,
            window=duty_win,
            vehicle_id=duty.vehicle_id,
            driver_id=duty.driver_id,
            exclude_duty_id=duty.id,
        )

    for key in ("scheduled_start_time", "scheduled_end_time", "notes", "supervisor_name", "supervisor_phone"):
        if key in data:
            val = data[key]
            setattr(duty, key, val.strip() if isinstance(val, str) and key in ("supervisor_name", "supervisor_phone") else val)

    booking_updates = {k: v for k, v in data.items() if k in _BOOKING_EDITABLE_FROM_DUTY}
    if booking_updates:
        booking = (
            await ctx.db.execute(
                select(Booking).where(
                    Booking.id == duty.booking_id,
                    Booking.service_provider_id == ctx.organisation_id,
                )
            )
        ).scalars().first()
        if not booking:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Linked booking not found")
        if (
            booking.status not in (BookingStatus.DRAFT, BookingStatus.REQUESTED)
            and (set(booking_updates) & _BOOKING_PRICING_FIELDS)
        ):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Confirmed booking pricing inputs are locked. Create an amendment or use a post-trip finance adjustment.",
            )

        svc_type = booking.service_type.value if hasattr(booking.service_type, "value") else str(booking.service_type)
        booking_type = booking.booking_type.value if hasattr(booking.booking_type, "value") else str(booking.booking_type)
        resolved_schema = await resolve_effective_schema(
            ctx.db, ctx.organisation_id, customer_id=booking.customer_id, service_code=booking_type
        )

        if "route_info" in booking_updates and booking_updates["route_info"] is not None:
            merged_ri = {**(booking.route_info if isinstance(booking.route_info, dict) else {}), **booking_updates["route_info"]}
            booking.route_info = _normalize_route_info(svc_type, merged_ri)
        if "vehicle_requirements" in booking_updates and booking_updates["vehicle_requirements"] is not None:
            booking.vehicle_requirements = booking_updates["vehicle_requirements"]
        if "driver_requirements" in booking_updates and booking_updates["driver_requirements"] is not None:
            booking.driver_requirements = booking_updates["driver_requirements"]
        if "stops" in booking_updates and booking_updates["stops"] is not None:
            booking.stops = [BookingStop.model_validate(s).model_dump(mode="json") for s in booking_updates["stops"]]
        for scalar_key in (
            "duty_start_time",
            "duty_end_time",
            "operational_instructions",
            "eway_bill_number",
            "eway_bill_valid_until",
            "escort_required",
            "escort_guard_name",
            "boarding_pin",
        ):
            if scalar_key in booking_updates:
                val = booking_updates[scalar_key]
                if scalar_key in ("duty_start_time", "duty_end_time", "eway_bill_valid_until"):
                    val = normalize_utc(val)
                setattr(booking, scalar_key, val)

        if booking.duty_start_time and booking.duty_end_time:
            resolve_window(
                booking.duty_start_time,
                booking.duty_end_time,
                fill_default_end_if_missing=False,
                label="booking schedule",
            )

        if "custom_fields" in booking_updates and isinstance(booking_updates["custom_fields"], dict):
            merged_custom = {
                **(booking.custom_fields if isinstance(booking.custom_fields, dict) else {}),
                **booking_updates["custom_fields"],
            }
            validated_custom = validate_booking_custom_fields(resolved_schema, merged_custom)
        else:
            validated_custom = booking.custom_fields if isinstance(booking.custom_fields, dict) else {}

        validate_booking_standard_fields(resolved_schema, {
            "rate_card_version": booking.rate_card_version_id,
            "duty_start_time": booking.duty_start_time,
            "duty_end_time": booking.duty_end_time,
            "route_info": booking.route_info if isinstance(booking.route_info, dict) else {},
            "intermediate_stops": booking.stops if isinstance(booking.stops, list) else [],
            "vehicle_requirements": booking.vehicle_requirements if isinstance(booking.vehicle_requirements, dict) else {},
            "driver_requirements": booking.driver_requirements if isinstance(booking.driver_requirements, dict) else {},
            "operational_instructions": booking.operational_instructions,
            "eway_bill_number": booking.eway_bill_number,
            "eway_bill_valid_until": booking.eway_bill_valid_until,
            "escort_required": booking.escort_required,
            "escort_guard_name": booking.escort_guard_name,
            "boarding_pin": booking.boarding_pin,
        })
        from app.modules.operations.booking_field_schemas.master_sheet import (
            apply_master_sheet_calculations,
            validate_master_db_column_rules,
        )
        await validate_master_db_column_rules(ctx.db, ctx.organisation_id, {
            "route_info": booking.route_info if isinstance(booking.route_info, dict) else {},
            "vehicle_requirements": booking.vehicle_requirements if isinstance(booking.vehicle_requirements, dict) else {},
            "driver_requirements": booking.driver_requirements if isinstance(booking.driver_requirements, dict) else {},
            "operational_instructions": booking.operational_instructions,
            "eway_bill_number": booking.eway_bill_number,
            "escort_guard_name": booking.escort_guard_name,
            "boarding_pin": booking.boarding_pin,
            "source": booking.source,
        }, category=svc_type)
        booking.custom_fields = await apply_master_sheet_calculations(
            ctx.db,
            ctx.organisation_id,
            svc_type,
            {
                "duty_start_time": booking.duty_start_time,
                "duty_end_time": booking.duty_end_time,
                "route_info": booking.route_info if isinstance(booking.route_info, dict) else {},
                "vehicle_requirements": booking.vehicle_requirements if isinstance(booking.vehicle_requirements, dict) else {},
                "driver_requirements": booking.driver_requirements if isinstance(booking.driver_requirements, dict) else {},
                "custom_fields": validated_custom,
            },
        )
        append_booking_audit(booking, "UPDATED_VIA_DUTY", ctx.user_id)
        record_audit(
            ctx.db,
            ctx.organisation_id,
            ctx.user_id,
            "BOOKING_UPDATED_VIA_DUTY",
            "booking",
            booking.id,
            {"duty_id": str(duty.id), "fields": sorted(booking_updates)},
        )

    _audit(ctx, duty, "DUTY_UPDATED", duty.status, {"fields": sorted(data)})
    await ctx.db.commit()
    await ws_manager.broadcast_to_org(
        ctx.organisation_id, "duty.updated", {"duty_id": str(duty.id), "duty_number": duty.duty_number, "booking_id": str(duty.booking_id)}
    )
    return (await enrich_duties(ctx.db, [duty]))[0]


async def bulk_update_duties(ctx: OrgContext, req: DutyBulkUpdateRequest) -> DutyBulkUpdateResponse:
    updated_ids: list[uuid.UUID] = []
    skipped_reasons: list[str] = []
    seen: set[uuid.UUID] = set()
    for item in req.items:
        duty_id = item.duty_id
        if duty_id in seen:
            skipped_reasons.append(f"{duty_id}: duplicate duty row")
            continue
        seen.add(duty_id)
        if not item.updates.model_dump(exclude_unset=True):
            skipped_reasons.append(f"{duty_id}: no editable values supplied")
            continue
        try:
            await update_duty(ctx, duty_id, item.updates)
            updated_ids.append(duty_id)
        except HTTPException as exc:
            await ctx.db.rollback()
            skipped_reasons.append(f"{duty_id}: {exc.detail}")
    return DutyBulkUpdateResponse(
        updated_count=len(updated_ids),
        skipped_count=len(skipped_reasons),
        duty_ids=updated_ids,
        skipped_reasons=skipped_reasons,
    )


async def assign_duty(ctx: OrgContext, duty_id: uuid.UUID, req: DutyAssignRequest) -> DutyResponse:
    scope = await resolve_operational_scope(ctx, ctx.db)
    ensure_staff_duty_permission(ctx, scope, "operations.dispatch.assign", "operations.duties.edit")
    duty = await _get(ctx, duty_id, scope=scope)
    if duty.status not in (DutyStatus.UNASSIGNED, DutyStatus.ASSIGNED):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Cannot assign driver to duty in status {duty.status.value}")
    if req.driver_id is not None or (req.driver_zolexora_id and req.driver_zolexora_id.strip()):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=(
                "Manual driver assignment on duties is disabled. "
                "Assign the driver in Vehicle-Driver Pairing for this duty's timestamp window."
            ),
        )
    await _ensure_vehicle_in_scope(ctx, req.vehicle_id, scope=scope)
    pairing = await resolve_driver_for_vehicle(
        ctx.db, ctx.organisation_id, req.vehicle_id, at_time=duty.scheduled_start_time
    )
    if not pairing:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=(
                "No driver is paired to this vehicle at the duty's scheduled start time. "
                "Add a Vehicle-Driver Pairing covering that timestamp first."
            ),
        )
    driver_id = pairing.driver_id
    auto_linked_driver = True

    duty_win = resolve_window(
        duty.scheduled_start_time,
        getattr(duty, "scheduled_end_time", None),
        label="duty schedule",
    )
    await assert_no_duty_conflicts(
        ctx.db,
        ctx.organisation_id,
        window=duty_win,
        vehicle_id=req.vehicle_id,
        driver_id=driver_id,
        exclude_duty_id=duty.id,
    )

    previous = duty.status
    duty.driver_id = driver_id
    duty.vehicle_id = req.vehicle_id
    duty.supervisor_id = req.supervisor_id
    duty.supervisor_name = req.supervisor_name.strip() if req.supervisor_name else None
    duty.supervisor_phone = req.supervisor_phone.strip() if req.supervisor_phone else None
    duty.status = DutyStatus.ASSIGNED
    _audit(ctx, duty, "DUTY_ASSIGNED", previous, {
        "driver_id": str(driver_id),
        "vehicle_id": str(req.vehicle_id),
        "auto_linked_driver": auto_linked_driver,
        "supervisor_id": str(req.supervisor_id) if req.supervisor_id else None,
        "supervisor_name": duty.supervisor_name,
    })
    return await _commit_and_broadcast(ctx, duty, "duty.assigned")


async def ensure_safe_drop_satisfied(
    db: AsyncSession,
    org_id: uuid.UUID,
    booking_id: Optional[uuid.UUID],
    *,
    booking: Optional[Booking] = None,
) -> Optional[Booking]:
    """Blocks completion of escorted night-shift duties until safe drop is confirmed."""
    if not booking_id:
        return None
    booking = booking or (
        await db.execute(
            select(Booking).where(Booking.id == booking_id, Booking.service_provider_id == org_id)
        )
    ).scalars().first()
    if booking and booking.escort_required:
        if not (booking.escort_guard_name or "").strip():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="NIGHT_SHIFT_ESCORT_REQUIRED: Verify escort guard check-in before completing an escorted night-shift duty.",
            )
        if not booking.safe_drop_confirmed_at:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="NIGHT_SHIFT_SAFE_DROP_REQUIRED: Confirm safe drop before completing an escorted night-shift duty.",
            )
    return booking


async def validate_booking_completion_requirements(
    ctx: OrgContext,
    duty: Duty,
    *,
    booking: Optional[Booking] = None,
    schema_cache: Optional[dict[tuple[Optional[uuid.UUID], str], object]] = None,
    completion_data: Optional[dict[str, object]] = None,
    completion_fields: Optional[list[object]] = None,
) -> None:
    """Recheck service-configured booking requirements before finance-ready completion."""
    if not duty.booking_id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="A booking is required before completing this duty.",
        )
    booking = booking or (
        await ctx.db.execute(
            select(Booking).where(
                Booking.id == duty.booking_id,
                Booking.service_provider_id == ctx.organisation_id,
            )
        )
    ).scalars().first()
    if not booking:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found for duty")

    service_code = str(getattr(booking.booking_type, "value", booking.booking_type))
    schema_key = (booking.customer_id, service_code)
    resolved_schema = schema_cache.get(schema_key) if schema_cache is not None else None
    if resolved_schema is None:
        resolved_schema = await resolve_effective_schema(
            ctx.db,
            ctx.organisation_id,
            customer_id=booking.customer_id,
            service_code=service_code,
        )
        if schema_cache is not None:
            schema_cache[schema_key] = resolved_schema
    standard_values, _ = _standard_field_validation_payload(
        rate_card_version_id=booking.rate_card_version_id,
        duty_start_time=booking.duty_start_time,
        duty_end_time=booking.duty_end_time,
        route_info=booking.route_info if isinstance(booking.route_info, dict) else {},
        stops=booking.stops if isinstance(booking.stops, list) else [],
        vehicle_requirements=booking.vehicle_requirements if isinstance(booking.vehicle_requirements, dict) else {},
        driver_requirements=booking.driver_requirements if isinstance(booking.driver_requirements, dict) else {},
        operational_instructions=booking.operational_instructions,
        eway_bill_number=booking.eway_bill_number,
        eway_bill_valid_until=booking.eway_bill_valid_until,
        escort_required=booking.escort_required,
        escort_guard_name=booking.escort_guard_name,
        boarding_pin=booking.boarding_pin,
        source=booking.source,
    )
    validate_booking_standard_fields(resolved_schema, standard_values)
    validate_booking_custom_fields(
        resolved_schema,
        booking.custom_fields if isinstance(booking.custom_fields, dict) else {},
    )
    from app.modules.operations.trips.completion import validate_trip_completion_data

    validate_trip_completion_data(
        resolved_schema.completion_fields if completion_fields is None else completion_fields,
        completion_data or {},
    )


async def sync_booking_status_for_duty(
    db: AsyncSession,
    org_id: uuid.UUID,
    booking_id: Optional[uuid.UUID],
    *,
    target_duty_status: DutyStatus,
) -> None:
    """Advances parent booking to IN_PROGRESS on transit or COMPLETED when all active duties finish."""
    if not booking_id:
        return
    booking = (
        await db.execute(
            select(Booking).where(Booking.id == booking_id, Booking.service_provider_id == org_id)
        )
    ).scalars().first()
    if not booking:
        return
    if target_duty_status in (DutyStatus.STARTED, DutyStatus.IN_TRANSIT):
        if booking.status == BookingStatus.CONFIRMED:
            booking.status = BookingStatus.IN_PROGRESS
        return
    if target_duty_status == DutyStatus.DUTY_COMPLETED:
        statuses = list(
            (
                await db.execute(
                    select(Duty.status).where(
                        Duty.booking_id == booking_id,
                        Duty.organisation_id == org_id,
                        Duty.status != DutyStatus.CANCELLED,
                    )
                )
            )
            .scalars()
            .all()
        )
        if statuses and all(st == DutyStatus.DUTY_COMPLETED for st in statuses):
            if booking.status in (BookingStatus.CONFIRMED, BookingStatus.IN_PROGRESS):
                booking.status = BookingStatus.COMPLETED


def _ensure_driver_or_staff_duty_write(
    ctx: object,
    scope,
    duty: Duty,
    *staff_permissions: str,
) -> None:
    if scope.driver_id and (
        duty.driver_id == scope.driver_id
        or (duty.vehicle_id is not None and duty.vehicle_id in scope.driver_vehicle_ids)
    ):
        return
    ensure_staff_duty_permission(ctx, scope, *staff_permissions)


async def _update_duty_status(ctx: OrgContext, duty_id: uuid.UUID, target: DutyStatus, allowed: list[DutyStatus]) -> DutyResponse:
    scope = await resolve_operational_scope(ctx, ctx.db)
    duty = await _get(ctx, duty_id, scope=scope, lock=True)
    if target == DutyStatus.DUTY_COMPLETED:
        ensure_staff_duty_permission(ctx, scope, "operations.duties.complete")
    elif target == DutyStatus.DISPATCHED:
        ensure_staff_duty_permission(ctx, scope, "operations.dispatch.assign", "operations.duties.edit")
    else:
        _ensure_driver_or_staff_duty_write(ctx, scope, duty, "operations.duties.edit", "operations.dispatch.assign")
    if duty.status not in allowed:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Invalid transition from {duty.status.value} to {target.value}",
        )
    linked_booking_status = (
        await ctx.db.execute(
            select(Booking.status).where(
                Booking.id == duty.booking_id,
                Booking.service_provider_id == ctx.organisation_id,
            )
        )
    ).scalar_one_or_none()
    if linked_booking_status == BookingStatus.CANCELLED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot advance or complete a duty for a CANCELLED booking.",
        )
    previous = duty.status
    now = datetime.datetime.now(datetime.timezone.utc)
    trip_for_finance = None
    if target == DutyStatus.DUTY_COMPLETED:
        trip_for_finance = (await ctx.db.execute(
            select(Trip).where(
                Trip.duty_id == duty.id,
                Trip.organisation_id == ctx.organisation_id,
            )
        )).scalars().first()
        if trip_for_finance and trip_for_finance.status != TripStatus.TRIP_COMPLETED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Complete the trip closeout before marking this duty complete.",
            )
        await ensure_safe_drop_satisfied(ctx.db, ctx.organisation_id, duty.booking_id)
        await validate_booking_completion_requirements(
            ctx,
            duty,
            completion_data=trip_for_finance.completion_data if trip_for_finance else {},
            completion_fields=trip_for_finance.completion_fields if trip_for_finance else None,
        )
    duty.status = target
    if target == DutyStatus.DISPATCHED:
        duty.dispatched_at = now
        duty.dispatched_by_user_id = ctx.user_id
    elif target in (DutyStatus.STARTED, DutyStatus.IN_TRANSIT):
        if not duty.actual_start_time:
            duty.actual_start_time = now
        await sync_booking_status_for_duty(
            ctx.db, ctx.organisation_id, duty.booking_id, target_duty_status=target
        )
    elif target == DutyStatus.DUTY_COMPLETED:
        duty.actual_end_time = now
        await sync_booking_status_for_duty(
            ctx.db, ctx.organisation_id, duty.booking_id, target_duty_status=DutyStatus.DUTY_COMPLETED
        )
    _audit(
        ctx,
        duty,
        f"DUTY_{target.value}",
        previous,
        {"direct_from_dispatch": True} if target == DutyStatus.DUTY_COMPLETED and previous == DutyStatus.DISPATCHED else None,
    )
    if target == DutyStatus.DUTY_COMPLETED:
        from app.modules.finance.invoices.routes import auto_generate_trip_invoice

        await auto_generate_trip_invoice(
            ctx.db,
            ctx.organisation_id,
            duty,
            trip_for_finance,
            ctx.user_id,
            strict=True,
            commit=False,
        )
    resp = await _commit_and_broadcast(ctx, duty, f"duty.{target.value.lower()}")
    if target in (DutyStatus.DISPATCHED, DutyStatus.STARTED, DutyStatus.ARRIVED_PICKUP):
        await notify_passengers_for_duty(
            ctx.db,
            duty,
            stage=target.value,
            actor_user_id=ctx.user_id,
            commit_audit=True,
        )
    return resp


async def dispatch_duty(ctx: OrgContext, duty_id: uuid.UUID) -> DutyResponse:
    scope = await resolve_operational_scope(ctx, ctx.db)
    ensure_staff_duty_permission(ctx, scope, "operations.dispatch.assign", "operations.duties.edit")
    await _get(ctx, duty_id, scope=scope)
    return await _update_duty_status(ctx, duty_id, DutyStatus.DISPATCHED, [DutyStatus.ASSIGNED, DutyStatus.ACCEPTED])


async def bulk_dispatch_duties(
    ctx: OrgContext,
    req: DutyBulkDispatchRequest,
) -> DutyBulkDispatchResponse:
    scope = await resolve_operational_scope(ctx, ctx.db)
    ensure_staff_duty_permission(ctx, scope, "operations.dispatch.assign", "operations.duties.edit")

    unique_ids = list(dict.fromkeys(req.duty_ids))
    rows = list((await ctx.db.execute(
        select(Duty).where(
            Duty.organisation_id == ctx.organisation_id,
            Duty.id.in_(unique_ids),
        )
    )).scalars().all())
    by_id = {d.id: d for d in rows}
    missing = [str(did) for did in unique_ids if did not in by_id]
    if missing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Duty(s) not found: {', '.join(missing[:5])}",
        )

    ordered = [by_id[did] for did in unique_ids]
    for duty in ordered:
        await ensure_duty_access(ctx, ctx.db, duty, scope=scope)

    booking_ids = {d.booking_id for d in ordered if d.booking_id}
    booking_statuses: dict[uuid.UUID, BookingStatus] = {}
    if booking_ids:
        status_rows = (
            await ctx.db.execute(
                select(Booking.id, Booking.status).where(
                    Booking.service_provider_id == ctx.organisation_id,
                    Booking.id.in_(booking_ids),
                )
            )
        ).all()
        booking_statuses = dict(status_rows)

    now = datetime.datetime.now(datetime.timezone.utc)
    dispatched_duties: list[Duty] = []
    skipped_count = 0
    skipped_reasons: list[str] = []

    def _add_skip(reason: str) -> None:
        nonlocal skipped_count
        skipped_count += 1
        if len(skipped_reasons) < 20:
            skipped_reasons.append(reason)

    for duty in ordered:
        if duty.status not in (DutyStatus.ASSIGNED, DutyStatus.ACCEPTED):
            _add_skip(f"{duty.duty_number}: status is {duty.status.value} (must be ASSIGNED or ACCEPTED)")
            continue
        if booking_statuses.get(duty.booking_id) == BookingStatus.CANCELLED:
            _add_skip(f"{duty.duty_number}: cannot dispatch a duty for a CANCELLED booking")
            continue
        if not duty.driver_id or not duty.vehicle_id:
            _add_skip(f"{duty.duty_number}: assign both driver and vehicle before dispatching")
            continue

        previous = duty.status
        duty.status = DutyStatus.DISPATCHED
        duty.dispatched_at = now
        duty.dispatched_by_user_id = ctx.user_id
        _audit(ctx, duty, "DUTY_DISPATCHED", previous, {"bulk": True})
        dispatched_duties.append(duty)

    if dispatched_duties:
        await ctx.db.commit()
        await ws_manager.broadcast_to_org(
            ctx.organisation_id,
            "duties.bulk_dispatched",
            {"count": len(dispatched_duties), "duty_ids": [str(d.id) for d in dispatched_duties]},
        )
        notified_any = False
        for duty in dispatched_duties:
            if duty.driver_id:
                await _push_to_driver(ctx, duty, "duty.dispatched")
            try:
                await notify_passengers_for_duty(
                    ctx.db,
                    duty,
                    stage=DutyStatus.DISPATCHED.value,
                    actor_user_id=ctx.user_id,
                    commit_audit=False,
                )
                notified_any = True
            except Exception as exc:  # pragma: no cover
                import logging
                logging.getLogger("zolexora.duties").warning(
                    "Bulk passenger notification failed for duty %s: %s", duty.id, exc
                )
        if notified_any:
            await ctx.db.commit()

    return DutyBulkDispatchResponse(
        dispatched_count=len(dispatched_duties),
        skipped_count=skipped_count,
        duty_ids=[d.id for d in dispatched_duties],
        skipped_reasons=skipped_reasons,
    )


async def driver_accept_duty(ctx: OrgContext, duty_id: uuid.UUID) -> DutyResponse:
    return await _update_duty_status(ctx, duty_id, DutyStatus.ACCEPTED, [DutyStatus.ASSIGNED])


MILESTONE_PREVIOUS = {
    DutyStatus.STARTED: [DutyStatus.DISPATCHED],
    DutyStatus.ARRIVED_PICKUP: [DutyStatus.STARTED],
    DutyStatus.IN_TRANSIT: [DutyStatus.ARRIVED_PICKUP],
    DutyStatus.ARRIVED_DROP: [DutyStatus.IN_TRANSIT],
    DutyStatus.DUTY_COMPLETED: [DutyStatus.ARRIVED_DROP, DutyStatus.DISPATCHED],
}


async def update_duty_milestone(ctx: OrgContext, duty_id: uuid.UUID, target: DutyStatus) -> DutyResponse:
    return await _update_duty_status(ctx, duty_id, target, MILESTONE_PREVIOUS.get(target, []))


async def bulk_complete_duties(ctx: OrgContext, duty_ids: list[uuid.UUID]) -> DutyBulkCompleteResponse:
    scope = await resolve_operational_scope(ctx, ctx.db)
    ensure_staff_duty_permission(ctx, scope, "operations.duties.complete")
    unique_ids = list(dict.fromkeys(duty_ids))
    rows = list((await ctx.db.execute(
        select(Duty).where(Duty.organisation_id == ctx.organisation_id, Duty.id.in_(unique_ids))
    )).scalars().all())
    by_id = {duty.id: duty for duty in rows}
    missing = [str(duty_id) for duty_id in unique_ids if duty_id not in by_id]
    if missing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Duty(s) not found: {', '.join(missing[:5])}")

    booking_ids = {duty.booking_id for duty in rows if duty.booking_id}
    trip_rows = list((await ctx.db.execute(
        select(Trip).where(
            Trip.organisation_id == ctx.organisation_id,
            Trip.duty_id.in_(unique_ids),
        )
    )).scalars().all()) if unique_ids else []
    trips_by_duty = {trip.duty_id: trip for trip in trip_rows}
    bookings = {
        booking.id: booking
        for booking in (await ctx.db.execute(
            select(Booking).where(
                Booking.service_provider_id == ctx.organisation_id,
                Booking.id.in_(booking_ids),
            )
        )).scalars().all()
    } if booking_ids else {}
    schema_cache: dict[tuple[Optional[uuid.UUID], str], object] = {}
    from app.modules.finance.invoices.routes import preload_trip_invoice_context

    finance_context = await preload_trip_invoice_context(ctx.db, ctx.organisation_id, rows, bookings)

    completed: list[Duty] = []
    skipped_reasons: list[str] = []
    for duty_id in unique_ids:
        duty = by_id[duty_id]
        await ensure_duty_access(ctx, ctx.db, duty, scope=scope)
        if duty.status not in (DutyStatus.DISPATCHED, DutyStatus.ARRIVED_DROP):
            skipped_reasons.append(f"{duty.duty_number}: duty must be DISPATCHED or ARRIVED_DROP")
            continue
        trip = trips_by_duty.get(duty.id)
        if trip and trip.status != TripStatus.TRIP_COMPLETED:
            skipped_reasons.append(f"{duty.duty_number}: complete the trip closeout first")
            continue
        if duty.booking_id and duty.booking_id not in bookings:
            skipped_reasons.append(f"{duty.duty_number}: Booking not found for duty")
            continue
        if duty.booking_id and getattr(bookings.get(duty.booking_id), "status", None) == BookingStatus.CANCELLED:
            skipped_reasons.append(f"{duty.duty_number}: cannot complete a duty for a CANCELLED booking")
            continue
        try:
            async with ctx.db.begin_nested():
                booking = bookings.get(duty.booking_id)
                await ensure_safe_drop_satisfied(
                    ctx.db, ctx.organisation_id, duty.booking_id, booking=booking
                )
                await validate_booking_completion_requirements(
                    ctx,
                    duty,
                    booking=booking,
                    schema_cache=schema_cache,
                    completion_data=trip.completion_data if trip else {},
                    completion_fields=trip.completion_fields if trip else None,
                )
                previous = duty.status
                duty.status = DutyStatus.DUTY_COMPLETED
                duty.actual_end_time = datetime.datetime.now(datetime.timezone.utc)
                _audit(
                    ctx,
                    duty,
                    "DUTY_DUTY_COMPLETED",
                    previous,
                    {"bulk": True, "direct_from_dispatch": previous == DutyStatus.DISPATCHED},
                )
                from app.modules.finance.invoices.routes import auto_generate_trip_invoice

                await auto_generate_trip_invoice(
                    ctx.db,
                    ctx.organisation_id,
                    duty,
                    trip,
                    ctx.user_id,
                    strict=True,
                    commit=False,
                    preloaded=finance_context,
                )
            completed.append(duty)
        except HTTPException as exc:
            skipped_reasons.append(f"{duty.duty_number}: {exc.detail}")
        except Exception as exc:
            logger.error(
                "Bulk duty completion finance preparation failed (organisation_id=%s, duty_id=%s, error_type=%s)",
                ctx.organisation_id,
                duty.id,
                type(exc).__name__,
            )
            skipped_reasons.append(
                f"{duty.duty_number}: finance preparation failed; check server logs."
            )

    if completed:
        completed_booking_ids = {duty.booking_id for duty in completed if duty.booking_id}
        if completed_booking_ids:
            status_rows = await ctx.db.execute(
                select(Duty.booking_id, Duty.status).where(
                    Duty.organisation_id == ctx.organisation_id,
                    Duty.booking_id.in_(completed_booking_ids),
                    Duty.status != DutyStatus.CANCELLED,
                )
            )
            statuses_by_booking: dict[uuid.UUID, list[DutyStatus]] = {}
            for booking_id, duty_status in status_rows.all():
                statuses_by_booking.setdefault(booking_id, []).append(duty_status)
            for booking_id, statuses in statuses_by_booking.items():
                booking = bookings.get(booking_id)
                if booking and statuses and all(value == DutyStatus.DUTY_COMPLETED for value in statuses):
                    if booking.status in (BookingStatus.CONFIRMED, BookingStatus.IN_PROGRESS):
                        booking.status = BookingStatus.COMPLETED
        await ctx.db.commit()
        await ws_manager.broadcast_to_org(
            ctx.organisation_id,
            "duties.bulk_completed",
            {"count": len(completed), "duty_ids": [str(duty.id) for duty in completed]},
        )

    return DutyBulkCompleteResponse(
        completed_count=len(completed),
        skipped_count=len(skipped_reasons),
        duty_ids=[duty.id for duty in completed],
        skipped_reasons=skipped_reasons[:20],
    )


async def driver_reject_duty(ctx: OrgContext, duty_id: uuid.UUID, reason: Optional[str]) -> DutyResponse:
    scope = await resolve_operational_scope(ctx, ctx.db)
    duty = await _get(ctx, duty_id, scope=scope)
    _ensure_driver_or_staff_duty_write(ctx, scope, duty, "operations.duties.edit", "operations.dispatch.assign")
    if duty.status != DutyStatus.ASSIGNED:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Cannot reject a duty after it has been dispatched.")
    previous = duty.status
    rejected_driver = duty.driver_id
    duty.status = DutyStatus.UNASSIGNED
    duty.driver_id = None
    duty.vehicle_id = None
    _audit(ctx, duty, "DUTY_REJECTED", previous, {"reason": reason, "driver_id": str(rejected_driver) if rejected_driver else None})
    return await _commit_and_broadcast(ctx, duty, "duty.rejected")


async def update_duty_stop(
    ctx: OrgContext,
    duty_id: uuid.UUID,
    seq: int,
    req: DutyStopUpdateRequest,
) -> DutyResponse:
    scope = await resolve_operational_scope(ctx, ctx.db)
    duty = await _get(ctx, duty_id, scope=scope)
    if duty.status in (DutyStatus.DUTY_COMPLETED, DutyStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot modify stops on a {duty.status.value} duty.",
        )
    _ensure_driver_or_staff_duty_write(ctx, scope, duty, "operations.duties.edit", "operations.dispatch.assign")
    booking = (
        await ctx.db.execute(
            select(Booking).where(Booking.id == duty.booking_id, Booking.service_provider_id == ctx.organisation_id)
        )
    ).scalars().first()
    if not booking:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found")

    if booking.status == BookingStatus.CANCELLED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot modify stops on a CANCELLED booking.",
        )
    stops = list(booking.stops) if isinstance(booking.stops, list) else []
    target_idx = next((i for i, s in enumerate(stops) if int(s.get("seq", -1)) == seq), None)
    if target_idx is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Stop seq {seq} not found on manifest")

    now = datetime.datetime.now(datetime.timezone.utc)
    updated_stop = dict(stops[target_idx])
    if req.status == "BOARDED":
        expected_pin = updated_stop.get("boarding_pin") or booking.boarding_pin
        if expected_pin and (scope.driver_id is not None or req.pin is not None):
            _check_duty_pin_rate_limit(duty.id, ctx.user_id)
            if str(req.pin or "").strip() != str(expected_pin).strip():
                _record_duty_pin_failure(duty.id, ctx.user_id)
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="BOARDING_PIN_INVALID: Entered passenger boarding PIN does not match.",
                )
            _clear_duty_pin_failures(duty.id, ctx.user_id)
    updated_stop["status"] = req.status
    if req.status == "ARRIVED":
        updated_stop["arrived_at"] = now.isoformat()
    elif req.status == "BOARDED":
        updated_stop["boarded_at"] = now.isoformat()
    elif req.status == "DROPPED":
        updated_stop["dropped_at"] = now.isoformat()
    elif req.status == "DELIVERED":
        updated_stop["delivered_at"] = now.isoformat()
    if req.pod_url:
        updated_stop["pod_url"] = req.pod_url
    if req.notes:
        updated_stop["notes"] = req.notes

    stops[target_idx] = updated_stop
    booking.stops = stops
    append_booking_audit(booking, f"STOP_{req.status}", ctx.user_id)

    # Record a TripEvent if an active trip exists for this duty
    trip = (await ctx.db.execute(select(Trip).where(Trip.duty_id == duty.id))).scalars().first()
    if trip:
        ctx.db.add(
            TripEvent(
                id=uuid.uuid4(),
                trip_id=trip.id,
                event_type=f"STOP_{req.status}",
                timestamp=now,
                latitude=req.latitude,
                longitude=req.longitude,
                notes=f"Stop #{seq} ({updated_stop.get('address', '')}): {req.notes or req.status}",
            )
        )

    record_audit(
        ctx.db, ctx.organisation_id, ctx.user_id, f"DUTY_STOP_{req.status}", "duty", duty.id,
        {"seq": seq, "status": req.status},
    )
    await ctx.db.commit()
    await ws_manager.broadcast_to_org(
        ctx.organisation_id,
        "duty.stop_updated",
        {"duty_id": str(duty.id), "seq": seq, "status": req.status},
    )
    return (await enrich_duties(ctx.db, [duty]))[0]


async def verify_escort(ctx: OrgContext, duty_id: uuid.UUID, req: EscortVerifyRequest) -> DutyResponse:
    scope = await resolve_operational_scope(ctx, ctx.db)
    ensure_staff_duty_permission(ctx, scope, "operations.duties.edit", "operations.dispatch.assign")
    duty = await _get(ctx, duty_id, scope=scope)
    if duty.status in (DutyStatus.DUTY_COMPLETED, DutyStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot verify escort on a {duty.status.value} duty.",
        )
    booking = (
        await ctx.db.execute(
            select(Booking).where(Booking.id == duty.booking_id, Booking.service_provider_id == ctx.organisation_id)
        )
    ).scalars().first()
    if not booking:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found")

    if booking.status == BookingStatus.CANCELLED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot verify escort on a CANCELLED booking.",
        )
    booking.escort_guard_name = req.escort_guard_name.strip()
    append_booking_audit(booking, "ESCORT_VERIFIED", ctx.user_id)
    now = datetime.datetime.now(datetime.timezone.utc)
    trip = (await ctx.db.execute(select(Trip).where(Trip.duty_id == duty.id))).scalars().first()
    if trip:
        ctx.db.add(
            TripEvent(
                id=uuid.uuid4(),
                trip_id=trip.id,
                event_type="ESCORT_VERIFIED",
                timestamp=now,
                notes=f"Escort guard checked in: {booking.escort_guard_name}",
            )
        )
    record_audit(
        ctx.db, ctx.organisation_id, ctx.user_id, "DUTY_ESCORT_VERIFIED", "duty", duty.id,
        {"escort_guard_name": booking.escort_guard_name},
    )
    await ctx.db.commit()
    return (await enrich_duties(ctx.db, [duty]))[0]


async def confirm_safe_drop(ctx: OrgContext, duty_id: uuid.UUID, req: SafeDropConfirmRequest) -> DutyResponse:
    scope = await resolve_operational_scope(ctx, ctx.db)
    duty = await _get(ctx, duty_id, scope=scope)
    if duty.status in (DutyStatus.DUTY_COMPLETED, DutyStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot confirm safe drop on a {duty.status.value} duty.",
        )
    _ensure_driver_or_staff_duty_write(ctx, scope, duty, "operations.duties.edit", "operations.dispatch.assign")
    booking = (
        await ctx.db.execute(
            select(Booking).where(Booking.id == duty.booking_id, Booking.service_provider_id == ctx.organisation_id)
        )
    ).scalars().first()
    if not booking:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found")

    if booking.status == BookingStatus.CANCELLED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot confirm safe drop on a CANCELLED booking.",
        )
    if booking.boarding_pin and (scope.driver_id is not None or req.pin is not None):
        _check_duty_pin_rate_limit(duty.id, ctx.user_id)
        if str(req.pin or "").strip() != str(booking.boarding_pin).strip():
            _record_duty_pin_failure(duty.id, ctx.user_id)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="BOARDING_PIN_INVALID: Entered confirmation PIN does not match.",
            )
        _clear_duty_pin_failures(duty.id, ctx.user_id)

    now = datetime.datetime.now(datetime.timezone.utc)
    booking.safe_drop_confirmed_at = now
    append_booking_audit(booking, "SAFE_DROP_CONFIRMED", ctx.user_id)
    trip = (await ctx.db.execute(select(Trip).where(Trip.duty_id == duty.id))).scalars().first()
    if trip:
        ctx.db.add(
            TripEvent(
                id=uuid.uuid4(),
                trip_id=trip.id,
                event_type="SAFE_DROP_CONFIRMED",
                timestamp=now,
                latitude=req.latitude,
                longitude=req.longitude,
                notes=req.notes or "Night-shift passenger safe reach confirmed",
            )
        )
    record_audit(ctx.db, ctx.organisation_id, ctx.user_id, "DUTY_SAFE_DROP_CONFIRMED", "duty", duty.id)
    await ctx.db.commit()
    await ws_manager.broadcast_to_org(
        ctx.organisation_id,
        "duty.safe_drop_confirmed",
        {"duty_id": str(duty.id), "confirmed_at": now.isoformat()},
    )
    return (await enrich_duties(ctx.db, [duty]))[0]


async def notify_passengers(ctx: OrgContext, duty_id: uuid.UUID, public_origin: Optional[str] = None) -> dict:
    scope = await resolve_operational_scope(ctx, ctx.db)
    ensure_staff_duty_permission(ctx, scope, "operations.duties.edit", "operations.dispatch.assign")
    duty = await _get(ctx, duty_id, scope=scope)
    result = await notify_passengers_for_duty(
        ctx.db,
        duty,
        stage=duty.status.value,
        actor_user_id=ctx.user_id,
        public_origin=public_origin,
        commit_audit=True,
    )
    if result.get("skipped"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Passenger boarding alerts apply only to PASSENGER duties.",
        )
    return result


async def get_sla_safety_report(
    ctx: OrgContext,
    *,
    date_from: Optional[datetime.datetime] = None,
    date_to: Optional[datetime.datetime] = None,
    customer_id: Optional[uuid.UUID] = None,
    booking_type: Optional[str] = None,
    limit: int = 200,
) -> SlaSafetyReportResponse:
    """Computes corporate ETS/cab on-time SLA, boarding/no-show, and night-shift safety compliance."""
    scope = await resolve_operational_scope(ctx, ctx.db)
    ensure_staff_duty_permission(
        ctx,
        scope,
        "reports.sla_safety.view",
        "reports.operations.view",
        "operations.dispatch.view",
        "operations.duties.edit",
    )
    stmt = (
        select(Duty)
        .join(Booking, Booking.id == Duty.booking_id)
        .where(Duty.organisation_id == ctx.organisation_id, Duty.status != DutyStatus.CANCELLED)
    )
    scope_clause = duty_scope_clause(scope, ctx.organisation_id)
    if scope_clause is not None:
        stmt = stmt.where(scope_clause)
    if date_from:
        stmt = stmt.where(Duty.scheduled_start_time >= date_from)
    if date_to:
        stmt = stmt.where(Duty.scheduled_start_time <= date_to)
    if customer_id:
        stmt = stmt.where(Booking.customer_id == customer_id)
    if booking_type and booking_type.upper() != "ALL":
        stmt = stmt.where(Booking.booking_type == booking_type.upper())

    duties = list((await ctx.db.execute(stmt.order_by(Duty.scheduled_start_time.desc()).limit(limit))).scalars().all())
    raw_map = {duty.id: duty for duty in duties}
    enriched = await enrich_duties(ctx.db, duties)

    rows: list[SlaSafetyAuditRow] = []
    started = 0
    on_time_count = 0
    completed = 0
    escort_req = 0
    escort_ver = 0
    safe_drop_conf = 0
    total_stops = 0
    boarded_stops = 0
    dropped_stops = 0
    no_show_stops = 0

    for d in enriched:
        b = d.booking
        raw_d = raw_map.get(d.id)
        actual_start = getattr(raw_d, "actual_start_time", None) or d.start_time
        actual_end = getattr(raw_d, "actual_end_time", None) or d.end_time
        if d.status == DutyStatus.DUTY_COMPLETED:
            completed += 1

        delay_min: Optional[int] = None
        on_time: Optional[bool] = None
        if actual_start and d.scheduled_start_time:
            started += 1
            diff = int((actual_start - d.scheduled_start_time).total_seconds() // 60)
            delay_min = diff
            on_time = diff <= 15
            if on_time:
                on_time_count += 1

        b_escort = bool(b and b.escort_required)
        if b_escort:
            escort_req += 1
            if b and b.escort_guard_name:
                escort_ver += 1
            if b and b.safe_drop_confirmed_at:
                safe_drop_conf += 1

        stops = (b.stops if b and isinstance(b.stops, list) else [])
        b_cnt = sum(1 for s in stops if str(s.get("status", "")).upper() == "BOARDED")
        d_cnt = sum(1 for s in stops if str(s.get("status", "")).upper() == "DROPPED")
        ns_cnt = sum(1 for s in stops if str(s.get("status", "")).upper() == "NO_SHOW")
        total_stops += len(stops)
        boarded_stops += b_cnt
        dropped_stops += d_cnt
        no_show_stops += ns_cnt

        rows.append(
            SlaSafetyAuditRow(
                duty_id=d.id,
                duty_number=d.duty_number,
                booking_number=b.booking_number if b else None,
                booking_type=b.booking_type if b else None,
                customer_name=b.customer_name if b else None,
                driver_name=d.driver.full_name if d.driver else None,
                vehicle_registration=d.vehicle.registration_number if d.vehicle else None,
                scheduled_start_time=d.scheduled_start_time,
                actual_start_time=actual_start,
                actual_end_time=actual_end,
                delay_minutes=delay_min,
                on_time=on_time,
                escort_required=b_escort,
                escort_guard_name=b.escort_guard_name if b else None,
                safe_drop_confirmed_at=b.safe_drop_confirmed_at if b else None,
                boarded_count=b_cnt,
                dropped_count=d_cnt,
                no_show_count=ns_cnt,
                status=d.status.value if hasattr(d.status, "value") else str(d.status),
            )
        )

    on_time_pct = round((on_time_count / started) * 100.0, 1) if started > 0 else 100.0
    safety_pct = round((safe_drop_conf / escort_req) * 100.0, 1) if escort_req > 0 else 100.0

    return SlaSafetyReportResponse(
        total_duties=len(enriched),
        completed_duties=completed,
        started_duties=started,
        on_time_start_count=on_time_count,
        on_time_start_pct=on_time_pct,
        escort_required_count=escort_req,
        escort_verified_count=escort_ver,
        safe_drop_confirmed_count=safe_drop_conf,
        safety_compliance_pct=safety_pct,
        total_stops=total_stops,
        boarded_stops=boarded_stops,
        dropped_stops=dropped_stops,
        no_show_stops=no_show_stops,
        rows=rows,
    )
