"""GST e-Way Bill validation, update, and expiry alert workflows."""
from __future__ import annotations

import datetime
import logging
import uuid
from typing import Optional

from fastapi import HTTPException, status
from sqlalchemy import select

from app.auth.dependencies import OrgContext
from app.modules.operations.bookings.models import Booking
from app.modules.operations.bookings.schemas import BookingResponse, BookingStatus

logger = logging.getLogger(__name__)


def _validate_eway_bill_format(eway_bill_number: str) -> str:
    cleaned = eway_bill_number.strip().replace("-", "").replace(" ", "")
    if not cleaned.isdigit() or len(cleaned) != 12:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="EWAY_BILL_INVALID: GST e-Way Bill number must be a valid 12-digit NIC number.",
        )
    return cleaned


async def _org_device_tokens(ctx: OrgContext) -> list[str]:
    from app.modules.core.devices.models import DeviceToken
    from app.modules.identity.organisations.membership_models import MemberStatus, OrganisationMember

    return list(
        (
            await ctx.db.execute(
                select(DeviceToken.token)
                .join(OrganisationMember, OrganisationMember.user_id == DeviceToken.user_id)
                .where(
                    OrganisationMember.organisation_id == ctx.organisation_id,
                    OrganisationMember.status == MemberStatus.ACTIVE,
                )
                .distinct()
            )
        ).scalars().all()
    )


async def _notify_eway_bill_alert(
    ctx: OrgContext,
    booking: Booking,
    hours_left: float,
    tokens: Optional[list[str]] = None,
) -> None:
    from app.modules.operations.bookings import service as _svc
    payload = {
        "booking_id": str(booking.id),
        "booking_number": booking.booking_number,
        "eway_bill_number": booking.eway_bill_number,
        "hours_left": round(hours_left, 1),
        "expired": hours_left <= 0,
    }
    await _svc.ws_manager.broadcast_to_org(ctx.organisation_id, "eway_bill.expiring", payload)
    try:
        from app.core.push import send_eway_bill_alert_push

        push_tokens = tokens if tokens is not None else await _org_device_tokens(ctx)
        for tok in push_tokens:
            await send_eway_bill_alert_push(
                token=tok,
                booking_number=booking.booking_number,
                eway_bill_number=booking.eway_bill_number or "",
                hours_left=hours_left,
            )
    except Exception:
        logger.debug("Unable to send e-way bill alert push", exc_info=True)


async def update_eway_bill(
    ctx: OrgContext,
    booking_id: uuid.UUID,
    eway_bill_number: str,
    valid_until: datetime.datetime,
) -> BookingResponse:
    from app.modules.operations.bookings import service as _svc
    booking = await _svc._get(ctx, booking_id)
    if booking.status in (BookingStatus.COMPLETED, BookingStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot update e-Way Bill for booking in status '{booking.status.value}'.",
        )
    cleaned = _validate_eway_bill_format(eway_bill_number)
    booking.eway_bill_number = cleaned
    booking.eway_bill_valid_until = valid_until
    _svc.append_booking_audit(booking, "EWAY_BILL_UPDATED", ctx.user_id)
    _svc.record_audit(
        ctx.db, ctx.organisation_id, ctx.user_id,
        "BOOKING_EWAY_BILL_UPDATED", "booking", booking.id,
        {"eway_bill_number": cleaned, "valid_until": valid_until.isoformat()},
    )
    await ctx.db.commit()
    await ctx.db.refresh(booking)

    now = datetime.datetime.now(datetime.timezone.utc)
    vu = valid_until if valid_until.tzinfo else valid_until.replace(tzinfo=datetime.timezone.utc)
    hours_left = (vu - now).total_seconds() / 3600.0
    if hours_left < 8.0:
        await _notify_eway_bill_alert(ctx, booking, hours_left)

    return BookingResponse.model_validate(booking)


async def check_expiring_eway_bills(ctx: OrgContext, warn_hours: int = 24) -> dict:
    from app.modules.operations.bookings import service as _svc
    now = datetime.datetime.now(datetime.timezone.utc)
    cutoff = now + datetime.timedelta(hours=warn_hours)
    stmt = select(Booking).where(
        Booking.service_provider_id == ctx.organisation_id,
        Booking.is_template.is_(False),
        Booking.eway_bill_number.isnot(None),
        Booking.eway_bill_valid_until.isnot(None),
        Booking.eway_bill_valid_until <= cutoff,
        Booking.status.notin_([BookingStatus.COMPLETED, BookingStatus.CANCELLED]),
    )
    scope = await _svc.resolve_operational_scope(ctx, ctx.db)
    scope_clause = _svc.booking_scope_clause(scope, ctx.organisation_id)
    if scope_clause is not None:
        stmt = stmt.where(scope_clause)
    rows = (await ctx.db.execute(stmt)).scalars().all()
    tokens = await _org_device_tokens(ctx) if rows else []
    expiring_soon = 0
    expired = 0
    alerts: list[dict] = []
    for b in rows:
        vu = b.eway_bill_valid_until
        if vu is None:
            continue
        if vu.tzinfo is None:
            vu = vu.replace(tzinfo=datetime.timezone.utc)
        hours_left = (vu - now).total_seconds() / 3600.0
        if hours_left <= 0:
            expired += 1
        else:
            expiring_soon += 1
        alerts.append({
            "booking_id": str(b.id),
            "booking_number": b.booking_number,
            "eway_bill_number": b.eway_bill_number,
            "hours_left": round(hours_left, 1),
        })
        await _notify_eway_bill_alert(ctx, b, hours_left, tokens=tokens)

    return {
        "checked_count": len(rows),
        "expiring_soon_count": expiring_soon,
        "expired_count": expired,
        "alerts": alerts,
    }
