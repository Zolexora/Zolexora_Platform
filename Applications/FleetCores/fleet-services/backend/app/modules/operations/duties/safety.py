"""Night-shift escort verification, safe-drop confirmation, and boarding PIN rate limiting."""
from __future__ import annotations

from collections import OrderedDict
import datetime
import time
import uuid
from typing import Optional

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import OrgContext
from app.modules.operations.bookings.enums import BookingStatus
from app.modules.operations.bookings.models import Booking
from app.modules.operations.duties.schemas import (
    DutyResponse,
    DutyStatus,
    EscortVerifyRequest,
    SafeDropConfirmRequest,
)
from app.modules.operations.trips.models import Trip, TripEvent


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


async def verify_escort(ctx: OrgContext, duty_id: uuid.UUID, req: EscortVerifyRequest) -> DutyResponse:
    from app.modules.operations.duties import service as _svc
    scope = await _svc.resolve_operational_scope(ctx, ctx.db)
    _svc.ensure_staff_duty_permission(ctx, scope, "operations.duties.edit", "operations.dispatch.assign")
    duty = await _svc._get(ctx, duty_id, scope=scope)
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
    _svc.append_booking_audit(booking, "ESCORT_VERIFIED", ctx.user_id)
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
    _svc.record_audit(
        ctx.db, ctx.organisation_id, ctx.user_id, "DUTY_ESCORT_VERIFIED", "duty", duty.id,
        {"escort_guard_name": booking.escort_guard_name},
    )
    await ctx.db.commit()
    return (await _svc.enrich_duties(ctx.db, [duty]))[0]


async def confirm_safe_drop(ctx: OrgContext, duty_id: uuid.UUID, req: SafeDropConfirmRequest) -> DutyResponse:
    from app.modules.operations.duties import service as _svc
    scope = await _svc.resolve_operational_scope(ctx, ctx.db)
    duty = await _svc._get(ctx, duty_id, scope=scope)
    if duty.status in (DutyStatus.DUTY_COMPLETED, DutyStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot confirm safe drop on a {duty.status.value} duty.",
        )
    _svc._ensure_driver_or_staff_duty_write(ctx, scope, duty, "operations.duties.edit", "operations.dispatch.assign")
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
    _svc.append_booking_audit(booking, "SAFE_DROP_CONFIRMED", ctx.user_id)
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
    _svc.record_audit(ctx.db, ctx.organisation_id, ctx.user_id, "DUTY_SAFE_DROP_CONFIRMED", "duty", duty.id)
    await ctx.db.commit()
    await _svc.ws_manager.broadcast_to_org(
        ctx.organisation_id,
        "duty.safe_drop_confirmed",
        {"duty_id": str(duty.id), "confirmed_at": now.isoformat()},
    )
    return (await _svc.enrich_duties(ctx.db, [duty]))[0]
