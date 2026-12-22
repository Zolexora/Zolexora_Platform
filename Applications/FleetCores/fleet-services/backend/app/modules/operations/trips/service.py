import datetime
import logging
import secrets
import uuid
from typing import Optional
from fastapi import HTTPException, status
from sqlalchemy import desc, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.auth.dependencies import CurrentUserContext, _resolve_member_permissions
from app.core.passenger_notify import notify_passengers_for_duty
from app.core.storage import upload_document_to_r2
from app.core.websocket import ws_manager
from app.modules.core.audit.models import AuditLog
from app.modules.crm.vendors.routes import find_vendor_for_caller
from app.modules.fleet.drivers.models import Driver
from app.modules.fleet.drivers.routes import find_driver_for_caller
from app.modules.fleet.vehicles.models import Vehicle
from app.modules.operations.access_scope import (
    duty_scope_clause,
    ensure_duty_access,
    ensure_staff_duty_permission,
    resolve_operational_scope,
)
from app.modules.operations.bookings.enums import BookingServiceType, BookingStatus
from app.modules.operations.bookings.models import Booking
from app.modules.operations.bookings.service import append_booking_audit
from app.modules.operations.duties.models import Duty, DutyStatus
from app.modules.operations.trips.models import Trip, TripEvent, TripSequence, TripStatus
from app.modules.operations.trips.completion import validate_trip_completion_data
from app.modules.operations.trips.schemas import (
    TripCompleteRequest,
    TripEventResponse,
    TripMilestoneRequest,
    TripReceiptAddRequest,
    TripResponse,
    TripStartRequest,
)

logger = logging.getLogger(__name__)
IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))


async def _next_trip_number(db: AsyncSession, organisation_id: uuid.UUID) -> str:
    """Allocate a collision-free trip number atomically for this organisation and year."""
    year = datetime.datetime.now(IST).year
    stmt = (
        pg_insert(TripSequence)
        .values(organisation_id=organisation_id, year=year, last_seq=1)
        .on_conflict_do_update(
            index_elements=[TripSequence.organisation_id, TripSequence.year],
            set_={"last_seq": TripSequence.last_seq + 1},
        )
        .returning(TripSequence.last_seq)
    )
    seq = (await db.execute(stmt)).scalar_one()
    return f"TR-{year}-{seq:06d}"


def _extract_coords(location: object) -> tuple[Optional[float], Optional[float]]:
    """Extracts (lat, lng) supporting both {lat, lng} and {latitude, longitude}."""
    if not isinstance(location, dict):
        return None, None
    lat = location.get("lat") if location.get("lat") is not None else location.get("latitude")
    lng = location.get("lng") if location.get("lng") is not None else location.get("longitude")
    return (float(lat) if lat is not None else None, float(lng) if lng is not None else None)


async def _ensure_loaded_permissions(ctx: CurrentUserContext, db: AsyncSession) -> None:
    if not ctx.is_business_session and not ctx.is_commander and not ctx.permissions and ctx.member_id:
        role_name, caps = await _resolve_member_permissions(db, ctx.organisation_id, ctx.member_id)
        ctx.role_code = role_name
        ctx.permissions = caps


async def _ensure_trip_tracking_write_access(
    ctx: CurrentUserContext, trip: Trip, db: AsyncSession
) -> None:
    """Only the assigned driver, commander, or OU-permitted dispatch/duty editors may post GPS pings."""
    await _ensure_loaded_permissions(ctx, db)
    scope = await resolve_operational_scope(ctx, db)
    if (
        ctx.has_permission("operations.duties.edit")
        or ctx.has_permission("operations.dispatch.assign")
    ):
        if trip.duty_id and scope.is_ou_restricted:
            duty = (await db.execute(select(Duty).where(Duty.id == trip.duty_id))).scalars().first()
            if duty:
                await ensure_duty_access(ctx, db, duty, scope=scope)
        return
    if ctx.email or ctx.phone_number or ctx.zolexora_id:
        driver = await find_driver_for_caller(db, ctx.organisation_id, ctx.email, ctx.phone_number, ctx.zolexora_id)
        if driver and (driver.id == trip.driver_id or (trip.vehicle_id and driver.id == scope.driver_id and trip.vehicle_id in scope.driver_vehicle_ids)):
            return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Insufficient permissions to post tracking events for this trip",
    )


async def _ensure_trip_tracking_read_access(
    ctx: CurrentUserContext, trip: Trip, db: AsyncSession
) -> None:
    """Only tracking-permitted users (within OU), owning client, assigned driver, or owning vendor may view GPS trail."""
    await _ensure_loaded_permissions(ctx, db)
    scope = await resolve_operational_scope(ctx, db)
    if (
        ctx.has_permission("operations.tracking.view")
        or ctx.has_permission("operations.dispatch.view")
        or ctx.workspace_type == "SERVICE_RECIPIENT"
        or scope.client_id
    ):
        if trip.duty_id and (scope.is_ou_restricted or scope.is_persona_scoped):
            duty = (await db.execute(select(Duty).where(Duty.id == trip.duty_id))).scalars().first()
            if duty:
                await ensure_duty_access(ctx, db, duty, scope=scope)
        return
    if ctx.email or ctx.phone_number or ctx.zolexora_id:
        driver = await find_driver_for_caller(db, ctx.organisation_id, ctx.email, ctx.phone_number, ctx.zolexora_id)
        if driver and (driver.id == trip.driver_id or (trip.vehicle_id and driver.id == scope.driver_id and trip.vehicle_id in scope.driver_vehicle_ids)):
            return
        vendor = await find_vendor_for_caller(db, ctx.organisation_id, ctx.email, ctx.phone_number, ctx.zolexora_id)
        if vendor:
            veh = (
                await db.execute(select(Vehicle.vendor_id).where(Vehicle.id == trip.vehicle_id))
            ).scalar_one_or_none()
            drv_vendor = (
                await db.execute(select(Driver.vendor_id).where(Driver.id == trip.driver_id))
            ).scalar_one_or_none()
            if veh == vendor.id or drv_vendor == vendor.id:
                return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Insufficient permissions: 'operations.tracking.view' required",
    )


async def ensure_trip_share_access(
    ctx: CurrentUserContext, trip: Trip, db: AsyncSession
) -> None:
    """Restrict public-link issuance to scoped tracking or dispatch operators."""
    await _ensure_loaded_permissions(ctx, db)
    if not (
        ctx.has_permission("operations.tracking.view")
        or ctx.has_permission("operations.dispatch.view")
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Insufficient permissions: 'operations.tracking.view' or 'operations.dispatch.view' required",
        )

    if not trip.duty_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trip duty not found")
    duty = (
        await db.execute(
            select(Duty).where(
                Duty.id == trip.duty_id,
                Duty.organisation_id == ctx.organisation_id,
            )
        )
    ).scalars().first()
    if not duty:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trip duty not found")
    await ensure_duty_access(ctx, db, duty, scope=await resolve_operational_scope(ctx, db))


async def ensure_trip_operator_access(
    ctx: CurrentUserContext,
    db: AsyncSession,
    *,
    trip_id: uuid.UUID | None = None,
    duty_id: uuid.UUID | None = None,
) -> None:
    """Authorize trip mutations for OU-scoped operations staff or the assigned driver."""
    await _ensure_loaded_permissions(ctx, db)
    scope = await resolve_operational_scope(ctx, db)
    resolved_duty_id = duty_id
    if resolved_duty_id is None and trip_id is not None:
        resolved_duty_id = (
            await db.execute(
                select(Trip.duty_id).where(Trip.id == trip_id, Trip.organisation_id == ctx.organisation_id)
            )
        ).scalar_one_or_none()

    if ctx.has_permission("operations.duties.edit") or ctx.has_permission("operations.dispatch.assign"):
        if resolved_duty_id and scope.is_ou_restricted:
            duty = (
                await db.execute(
                    select(Duty).where(Duty.id == resolved_duty_id, Duty.organisation_id == ctx.organisation_id)
                )
            ).scalars().first()
            if duty:
                await ensure_duty_access(ctx, db, duty, scope=scope)
        return

    driver_id = None
    vehicle_id = None
    if trip_id is not None:
        row = (
            await db.execute(
                select(Trip.driver_id, Trip.vehicle_id).where(Trip.id == trip_id, Trip.organisation_id == ctx.organisation_id)
            )
        ).first()
        if row:
            driver_id, vehicle_id = row[0], row[1]
    elif duty_id is not None:
        row = (
            await db.execute(
                select(Duty.driver_id, Duty.vehicle_id).where(Duty.id == duty_id, Duty.organisation_id == ctx.organisation_id)
            )
        ).first()
        if row:
            driver_id, vehicle_id = row[0], row[1]
    else:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="A trip or duty is required")

    if (driver_id or vehicle_id) and (ctx.email or ctx.phone_number or ctx.zolexora_id):
        driver = await find_driver_for_caller(db, ctx.organisation_id, ctx.email, ctx.phone_number, ctx.zolexora_id)
        if driver and (driver.id == driver_id or (vehicle_id and driver.id == scope.driver_id and vehicle_id in scope.driver_vehicle_ids)):
            return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Only the assigned driver or an operations dispatcher may modify this trip",
    )


async def start_trip(
    org_id: uuid.UUID,
    duty_id: uuid.UUID,
    actor_id: uuid.UUID,
    req: TripStartRequest,
    db: AsyncSession,
) -> TripResponse:
    # 1. Fetch duty
    stmt = select(Duty).where(Duty.id == duty_id, Duty.organisation_id == org_id).with_for_update()
    res = await db.execute(stmt)
    duty = res.scalars().first()
    if not duty:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Duty not found")

    if duty.status not in (
        DutyStatus.DISPATCHED,
        DutyStatus.STARTED,
        DutyStatus.ARRIVED_PICKUP,
        DutyStatus.IN_TRANSIT,
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot start duty/trip from status {duty.status.value}",
        )

    if not duty.driver_id or not duty.vehicle_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Duty has no assigned driver or vehicle")

    # Check if trip already started
    existing_trip_stmt = select(Trip).where(Trip.duty_id == duty.id)
    existing_trip_res = await db.execute(existing_trip_stmt)
    if existing_trip_res.scalars().first():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="A trip has already been initialized for this duty")

    now = datetime.datetime.now(datetime.timezone.utc)
    trip_num = await _next_trip_number(db, org_id)

    booking = (await db.execute(select(Booking).where(Booking.id == duty.booking_id))).scalars().first()
    if booking and getattr(booking, "status", None) not in (
        BookingStatus.CONFIRMED,
        BookingStatus.IN_PROGRESS,
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot start trip for a booking in status {booking.status.value}",
        )
    is_passenger = bool(
        booking
        and (booking.service_type.value if hasattr(booking.service_type, "value") else str(booking.service_type))
        == BookingServiceType.PASSENGER.value
    )
    completion_fields = []
    if booking and hasattr(booking, "booking_type"):
        from app.modules.operations.booking_field_schemas.service import resolve_effective_schema

        service_code = str(getattr(booking.booking_type, "value", booking.booking_type))
        resolved_schema = await resolve_effective_schema(
            db, org_id, customer_id=booking.customer_id, service_code=service_code
        )
        completion_fields = [field.model_dump() for field in resolved_schema.completion_fields]

    trip = Trip(
        id=uuid.uuid4(),
        trip_number=trip_num,
        organisation_id=org_id,
        duty_id=duty.id,
        driver_id=duty.driver_id,
        vehicle_id=duty.vehicle_id,
        start_odometer=req.start_odometer,
        start_timestamp=now,
        start_location=req.start_location,
        status=TripStatus.IN_TRANSIT,
        completion_fields=completion_fields,
        share_token=secrets.token_urlsafe(32) if is_passenger else None,
        share_token_expires_at=(now + datetime.timedelta(hours=72)) if is_passenger else None,
    )
    db.add(trip)

    # Record first milestone
    start_lat, start_lng = _extract_coords(req.start_location)
    event = TripEvent(
        id=uuid.uuid4(),
        trip_id=trip.id,
        event_type="TRIP_STARTED",
        timestamp=now,
        latitude=start_lat,
        longitude=start_lng,
        notes=f"Starting odometer: {req.start_odometer} KM",
    )
    db.add(event)

    # Sync duty status, parent booking status, and booking root start_odometer
    if duty.status == DutyStatus.DISPATCHED:
        duty.status = DutyStatus.STARTED
        notify_stage = DutyStatus.STARTED.value
    elif duty.status == DutyStatus.ARRIVED_PICKUP:
        duty.status = DutyStatus.IN_TRANSIT
        notify_stage = DutyStatus.IN_TRANSIT.value
    else:
        notify_stage = duty.status.value if hasattr(duty.status, "value") else str(duty.status)
    if not duty.actual_start_time:
        duty.actual_start_time = now
    from app.modules.operations.duties.service import sync_booking_status_for_duty
    await sync_booking_status_for_duty(db, org_id, duty.booking_id, target_duty_status=duty.status)
    if booking and req.start_odometer is not None:
        ri = dict(booking.route_info or {})
        if ri.get("start_odometer") in (None, ""):
            ri["start_odometer"] = float(req.start_odometer)
            booking.route_info = ri
            flag_modified(booking, "route_info")
            append_booking_audit(booking, "TRIP_STARTED", actor_id)

    audit = AuditLog(
        id=uuid.uuid4(),
        organisation_id=org_id,
        actor_user_id=actor_id,
        action="TRIP_STARTED",
        entity_type="trip",
        entity_id=trip.id,
        metadata_={"trip_number": trip.trip_number, "start_odometer": str(req.start_odometer)},
    )
    db.add(audit)

    await db.commit()
    await db.refresh(trip)

    await ws_manager.broadcast_to_org(
        org_id,
        "trip.started",
        {
            "trip_id": str(trip.id),
            "trip_number": trip.trip_number,
            "duty_id": str(duty.id),
            "duty_status": duty.status.value,
        },
    )
    if is_passenger:
        await notify_passengers_for_duty(
            db,
            duty,
            stage=notify_stage,
            trip=trip,
            actor_user_id=actor_id,
            commit_audit=True,
        )

    return TripResponse.model_validate(trip)


async def complete_trip(
    org_id: uuid.UUID,
    trip_id: uuid.UUID,
    actor_id: uuid.UUID,
    req: TripCompleteRequest,
    db: AsyncSession,
) -> TripResponse:
    stmt = select(Trip).where(Trip.id == trip_id, Trip.organisation_id == org_id).with_for_update()
    res = await db.execute(stmt)
    trip = res.scalars().first()
    if not trip:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trip not found")

    if trip.status in (TripStatus.TRIP_COMPLETED, TripStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot complete trip in status {trip.status.value}",
        )

    # Authoritative Odometer validation
    if req.end_odometer < trip.start_odometer:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"ODOMETER_INVALID: Ending odometer ({req.end_odometer}) cannot be less than starting odometer ({trip.start_odometer})",
        )

    duty_stmt = (
        select(Duty)
        .where(Duty.id == trip.duty_id, Duty.organisation_id == org_id)
        .with_for_update()
    )
    duty_res = await db.execute(duty_stmt)
    duty = duty_res.scalars().first()
    booking: Optional[Booking] = None
    if duty and duty.booking_id:
        booking = (
            await db.execute(
                select(Booking).where(Booking.id == duty.booking_id, Booking.service_provider_id == org_id)
            )
        ).scalars().first()
        if booking and getattr(booking, "status", None) == BookingStatus.CANCELLED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Cannot complete trip for a cancelled booking",
            )
        from app.modules.operations.duties.service import ensure_safe_drop_satisfied
        await ensure_safe_drop_satisfied(db, org_id, duty.booking_id, booking=booking)

    completion_data = validate_trip_completion_data(trip.completion_fields or [], req.completion_data)

    serialized_tolls = [
        {
            "toll_name": entry.toll_name,
            "amount": str(entry.amount),
            "crossed_at": entry.crossed_at.isoformat() if entry.crossed_at else None,
            "receipt_url": entry.receipt_url,
            "notes": entry.notes,
        }
        for entry in (req.tolls or [])
    ]
    computed_toll_total = (
        sum((entry.amount for entry in req.tolls), start=req.toll_amount * 0)
        if req.tolls
        else req.toll_amount
    )

    now = datetime.datetime.now(datetime.timezone.utc)
    trip.end_odometer = req.end_odometer
    trip.total_distance_km = req.end_odometer - trip.start_odometer
    trip.end_timestamp = now
    trip.end_location = req.end_location
    trip.tolls = serialized_tolls
    trip.toll_amount = computed_toll_total
    trip.fuel_amount = req.fuel_amount
    trip.parking_amount = req.parking_amount
    trip.waiting_minutes = req.waiting_minutes
    trip.completion_data = completion_data
    if req.pod_attachment_url:
        trip.pod_attachment_url = req.pod_attachment_url
        trip.pod_uploaded_at = now
    if req.pod_notes:
        trip.pod_notes = req.pod_notes
    if req.notes:
        trip.notes = req.notes

    trip.status = TripStatus.TRIP_COMPLETED
    # Keep Duty in sync so ops can immediately review and complete without clicking through skipped milestones.
    if duty and duty.status in (DutyStatus.STARTED, DutyStatus.ARRIVED_PICKUP, DutyStatus.IN_TRANSIT):
        duty.status = DutyStatus.ARRIVED_DROP
    # Sync vehicle odometer monotonically upward on completion.
    if trip.vehicle_id and req.end_odometer is not None:
        vehicle = (
            await db.execute(
                select(Vehicle).where(Vehicle.id == trip.vehicle_id, Vehicle.organisation_id == org_id)
            )
        ).scalars().first()
        if vehicle is not None and (vehicle.odometer_km is None or req.end_odometer > vehicle.odometer_km):
            vehicle.odometer_km = req.end_odometer
    if trip.share_token and trip.share_token_expires_at:
        trip.share_token_expires_at = min(
            trip.share_token_expires_at,
            now + datetime.timedelta(hours=24),
        )

    # Record completion milestone
    end_lat, end_lng = _extract_coords(req.end_location)
    event = TripEvent(
        id=uuid.uuid4(),
        trip_id=trip.id,
        event_type="TRIP_COMPLETED",
        timestamp=now,
        latitude=end_lat,
        longitude=end_lng,
        notes=f"Ending odometer: {req.end_odometer} KM. Distance: {trip.total_distance_km} KM",
    )
    db.add(event)

    # Persist final odometer values on the booking for configured completion checks.
    if duty and duty.booking_id and req.end_odometer is not None:
        if booking is None:
            booking = (await db.execute(select(Booking).where(Booking.id == duty.booking_id))).scalars().first()
        if booking:
            ri = dict(booking.route_info or {})
            if ri.get("start_odometer") in (None, "") and trip.start_odometer is not None:
                ri["start_odometer"] = float(trip.start_odometer)
            ri["end_odometer"] = float(req.end_odometer)
            booking.route_info = ri
            flag_modified(booking, "route_info")
            append_booking_audit(booking, "TRIP_COMPLETED", actor_id)

    audit = AuditLog(
        id=uuid.uuid4(),
        organisation_id=org_id,
        actor_user_id=actor_id,
        action="TRIP_COMPLETED",
        entity_type="trip",
        entity_id=trip.id,
        metadata_={
            "trip_number": trip.trip_number,
            "total_distance_km": str(trip.total_distance_km),
            "toll_amount": str(trip.toll_amount),
        },
    )
    db.add(audit)

    await db.commit()
    await db.refresh(trip)

    await ws_manager.broadcast_to_org(
        org_id,
        "trip.completed",
        {
            "trip_id": str(trip.id),
            "trip_number": trip.trip_number,
            "total_distance_km": str(trip.total_distance_km),
            "duty_id": str(trip.duty_id),
        },
    )

    return TripResponse.model_validate(trip)


async def add_trip_receipt(
    org_id: uuid.UUID,
    trip_id: uuid.UUID,
    actor_id: uuid.UUID,
    req: TripReceiptAddRequest,
    db: AsyncSession,
) -> TripResponse:
    stmt = select(Trip).where(Trip.id == trip_id, Trip.organisation_id == org_id).with_for_update()
    res = await db.execute(stmt)
    trip = res.scalars().first()
    if not trip:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trip not found")

    if trip.status in (TripStatus.TRIP_COMPLETED, TripStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot add receipt after trip is {trip.status.value}",
        )
    if trip.duty_id:
        booking_status = (
            await db.execute(
                select(Booking.status)
                .join(Duty, Duty.booking_id == Booking.id)
                .where(Duty.id == trip.duty_id, Duty.organisation_id == org_id)
            )
        ).scalar_one_or_none()
        if booking_status == BookingStatus.CANCELLED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Cannot add receipt for a cancelled booking",
            )

    receipts = list(trip.operational_receipts)
    receipts.append({
        "id": uuid.uuid4().hex,
        "type": req.receipt_type,
        "amount": str(req.amount),
        "url": req.receipt_url,
        "notes": req.notes,
        "recorded_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "recorded_by": str(actor_id),
    })
    trip.operational_receipts = receipts

    await db.commit()
    await db.refresh(trip)
    return TripResponse.model_validate(trip)


async def upload_pod(
    org_id: uuid.UUID,
    trip_id: uuid.UUID,
    file_bytes: bytes,
    file_name: str,
    content_type: str,
    notes: Optional[str],
    db: AsyncSession,
) -> str:
    stmt = select(Trip).where(Trip.id == trip_id, Trip.organisation_id == org_id).with_for_update()
    res = await db.execute(stmt)
    trip = res.scalars().first()
    if not trip:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trip not found")

    if trip.status in (TripStatus.TRIP_COMPLETED, TripStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot upload POD after trip is {trip.status.value}",
        )
    if trip.duty_id:
        booking_status = (
            await db.execute(
                select(Booking.status)
                .join(Duty, Duty.booking_id == Booking.id)
                .where(Duty.id == trip.duty_id, Duty.organisation_id == org_id)
            )
        ).scalar_one_or_none()
        if booking_status == BookingStatus.CANCELLED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Cannot upload POD for a cancelled booking",
            )

    url = await upload_document_to_r2(
        file_bytes=file_bytes,
        file_name=file_name,
        content_type=content_type,
        folder=f"tenants/{org_id}/trips/{trip_id}/pod",
    )
    trip.pod_attachment_url = url
    trip.pod_uploaded_at = datetime.datetime.now(datetime.timezone.utc)
    if notes:
        trip.pod_notes = notes

    await db.commit()
    return url


async def get_trip(
    org_id: uuid.UUID,
    trip_id: uuid.UUID,
    db: AsyncSession,
    ctx: Optional[CurrentUserContext] = None,
) -> TripResponse:
    stmt = select(Trip).where(Trip.id == trip_id, Trip.organisation_id == org_id)
    res = await db.execute(stmt)
    trip = res.scalars().first()
    if not trip:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trip not found")
    if ctx is not None:
        await _ensure_loaded_permissions(ctx, db)
        scope = await resolve_operational_scope(ctx, db)
        ensure_staff_duty_permission(
            ctx,
            scope,
            "operations.duties.view",
            "operations.dispatch.view",
            "operations.tracking.view",
            "operations.bookings.view",
            allow_persona=True,
        )
        if trip.duty_id and (scope.is_ou_restricted or scope.is_persona_scoped):
            duty = (await db.execute(select(Duty).where(Duty.id == trip.duty_id))).scalars().first()
            if duty:
                await ensure_duty_access(ctx, db, duty, scope=scope)
    return TripResponse.model_validate(trip)


async def add_trip_event(
    ctx: CurrentUserContext,
    trip_id: uuid.UUID,
    req: TripMilestoneRequest,
    db: AsyncSession,
) -> TripEventResponse:
    """Records a TripEvent (e.g. location_update) for an in-progress trip and broadcasts GPS updates."""
    stmt = select(Trip).where(Trip.id == trip_id, Trip.organisation_id == ctx.organisation_id)
    res = await db.execute(stmt)
    trip = res.scalars().first()
    if not trip:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trip not found")

    await _ensure_trip_tracking_write_access(ctx, trip, db)
    if trip.status in (TripStatus.TRIP_COMPLETED, TripStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot record trip events after trip is {trip.status.value}",
        )

    event_kwargs: dict = {
        "trip_id": trip_id,
        "event_type": req.event_type,
        "latitude": req.latitude,
        "longitude": req.longitude,
        "notes": req.notes,
    }
    if req.timestamp is not None:
        event_kwargs["timestamp"] = (
            req.timestamp
            if req.timestamp.tzinfo is not None
            else req.timestamp.replace(tzinfo=datetime.timezone.utc)
        )

    event = TripEvent(**event_kwargs)
    db.add(event)
    await db.commit()
    await db.refresh(event)

    if event.latitude is not None and event.longitude is not None:
        await ws_manager.broadcast_to_org(
            ctx.organisation_id,
            "trip.location",
            {
                "trip_id": str(trip.id),
                "duty_id": str(trip.duty_id),
                "event_type": event.event_type,
                "latitude": event.latitude,
                "longitude": event.longitude,
                "timestamp": event.timestamp.isoformat(),
            },
        )

    if req.event_type in {
        "DELAY_TRAFFIC",
        "BREAKDOWN",
        "PASSENGER_WAIT",
        "LOADING_WAIT",
        "CHECKPOINT_HOLD",
        "SOS_EMERGENCY",
        "INSPECTION_ISSUE",
    }:
        await ws_manager.broadcast_to_org(
            ctx.organisation_id,
            "trip.exception",
            {
                "trip_id": str(trip.id),
                "trip_number": trip.trip_number,
                "duty_id": str(trip.duty_id),
                "event_type": event.event_type,
                "notes": event.notes,
                "timestamp": event.timestamp.isoformat(),
            },
        )
        await _notify_ops_trip_exception(ctx, trip, event, db)

    return TripEventResponse.model_validate(event)


async def _notify_ops_trip_exception(
    ctx: CurrentUserContext, trip: Trip, event: TripEvent, db: AsyncSession
) -> None:
    """Best-effort push alert to active org commanders/ops members on driver delay or SOS."""
    try:
        from app.core.push import send_trip_exception_push
        from app.modules.core.devices.models import DeviceToken
        from app.modules.identity.organisations.membership_models import MemberStatus, OrganisationMember

        token_stmt = (
            select(DeviceToken.token)
            .join(OrganisationMember, OrganisationMember.user_id == DeviceToken.user_id)
            .where(
                OrganisationMember.organisation_id == ctx.organisation_id,
                OrganisationMember.status == MemberStatus.ACTIVE,
                DeviceToken.user_id != ctx.user_id,
            )
            .distinct()
        )
        tokens = (await db.execute(token_stmt)).scalars().all()
        for tok in tokens:
            await send_trip_exception_push(
                token=tok,
                trip_number=trip.trip_number,
                event_type=event.event_type,
                duty_id=str(trip.duty_id),
                notes=event.notes,
            )
    except Exception:
        logger.debug("Unable to send trip exception push", exc_info=True)


async def list_trip_events(
    ctx: CurrentUserContext,
    trip_id: uuid.UUID,
    db: AsyncSession,
    event_type: Optional[str] = None,
    limit: int = 50,
) -> list[TripEventResponse]:
    """Lists TripEvents newest-first for users with tracking permission or trip ownership."""
    stmt = select(Trip).where(Trip.id == trip_id, Trip.organisation_id == ctx.organisation_id)
    res = await db.execute(stmt)
    trip = res.scalars().first()
    if not trip:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trip not found")

    await _ensure_trip_tracking_read_access(ctx, trip, db)

    ev_stmt = select(TripEvent).where(TripEvent.trip_id == trip_id)
    if event_type:
        ev_stmt = ev_stmt.where(TripEvent.event_type == event_type)
    ev_stmt = ev_stmt.order_by(desc(TripEvent.timestamp)).limit(limit)
    ev_res = await db.execute(ev_stmt)
    return [TripEventResponse.model_validate(e) for e in ev_res.scalars().all()]


async def list_trips(
    org_id: uuid.UUID,
    db: AsyncSession,
    status_filter: Optional[TripStatus] = None,
    limit: int = 50,
    offset: int = 0,
    ctx: Optional[CurrentUserContext] = None,
) -> list[TripResponse]:
    stmt = select(Trip).where(Trip.organisation_id == org_id)
    if ctx is not None:
        await _ensure_loaded_permissions(ctx, db)
        scope = await resolve_operational_scope(ctx, db)
        ensure_staff_duty_permission(
            ctx,
            scope,
            "operations.duties.view",
            "operations.dispatch.view",
            "operations.tracking.view",
            "operations.bookings.view",
            allow_persona=True,
        )
        d_clause = duty_scope_clause(scope, org_id)
        if d_clause is not None:
            stmt = stmt.where(Trip.duty_id.in_(select(Duty.id).where(Duty.organisation_id == org_id, d_clause)))
    if status_filter:
        stmt = stmt.where(Trip.status == status_filter)
    stmt = stmt.order_by(desc(Trip.created_at)).limit(limit).offset(offset)
    res = await db.execute(stmt)
    return [TripResponse.model_validate(t) for t in res.scalars().all()]

