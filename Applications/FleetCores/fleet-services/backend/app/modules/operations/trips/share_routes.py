"""Share-link endpoints for Zolexora FleetCores trips.

POST /api/v1/trips/{trip_id}/share-link
  — Generates a signed share token (valid 72h or until trip completes +24h)
  — Returns { share_url } pointing to public GET endpoint

GET /api/v1/tracking/public/{token}
  — No auth required
  — Returns trip status, latest GPS ping, and ETA (read-only)
"""
from __future__ import annotations

import datetime
import secrets
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select

from app.auth.dependencies import get_current_active_organisation, CurrentUserContext
from app.core.audit import record_audit
from app.db.session import get_db, rls_bypass, set_tenant_context
from app.modules.operations.trips.models import Trip, TripEvent, TripStatus
from app.modules.operations.trips.service import ensure_trip_share_access

share_router = APIRouter(tags=["Tracking"])
public_router = APIRouter(tags=["Public Tracking"])


class ShareLinkResponse(BaseModel):
    share_token: str
    share_url: str
    expires_at: datetime.datetime


class PublicTrackingStop(BaseModel):
    seq: int
    stop_type: str
    address: str
    status: str


class PublicTrackingResponse(BaseModel):
    trip_number: str
    status: str
    booking_type: Optional[str] = None
    vehicle_registration: Optional[str] = None
    driver_name: Optional[str] = None
    pickup_address: Optional[str] = None
    pickup_lat: Optional[float] = None
    pickup_lng: Optional[float] = None
    drop_address: Optional[str] = None
    drop_lat: Optional[float] = None
    drop_lng: Optional[float] = None
    latest_latitude: Optional[float] = None
    latest_longitude: Optional[float] = None
    latest_location_at: Optional[datetime.datetime] = None
    stops: list[PublicTrackingStop] = []
    expires_at: datetime.datetime


@share_router.post(
    "/api/v1/trips/{trip_id}/share-link",
    response_model=ShareLinkResponse,
    summary="Generate a shareable public tracking link for a trip",
)
async def create_share_link(
    trip_id: uuid.UUID,
    ctx: CurrentUserContext = Depends(get_current_active_organisation),
    db: AsyncSession = Depends(get_db),
) -> ShareLinkResponse:
    stmt = select(Trip).where(Trip.id == trip_id, Trip.organisation_id == ctx.organisation_id)
    res = await db.execute(stmt)
    trip = res.scalars().first()
    if not trip:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trip not found")
    await ensure_trip_share_access(ctx, trip, db)
    if trip.status in (TripStatus.TRIP_COMPLETED, TripStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Tracking links cannot be issued for completed or cancelled trips.",
        )

    # Re-use existing token if still valid
    now = datetime.datetime.now(datetime.timezone.utc)
    reused = bool(trip.share_token and trip.share_token_expires_at and trip.share_token_expires_at > now)
    if not reused:
        # Generate a new token valid for 72 hours.
        trip.share_token = secrets.token_urlsafe(32)
        trip.share_token_expires_at = now + datetime.timedelta(hours=72)
    record_audit(
        db,
        ctx.organisation_id,
        ctx.user_id,
        "TRIP_SHARE_LINK_ISSUED",
        "trip",
        trip.id,
        {
            "trip_number": trip.trip_number,
            "expires_at": trip.share_token_expires_at.isoformat() if trip.share_token_expires_at else None,
            "reused": reused,
        },
    )
    await db.commit()
    await db.refresh(trip)

    return _build_response(trip)


def _build_response(trip: Trip) -> ShareLinkResponse:
    return ShareLinkResponse(
        share_token=trip.share_token,  # type: ignore[arg-type]
        share_url=f"https://track.zolexora.com/t/{trip.share_token}",
        expires_at=trip.share_token_expires_at,  # type: ignore[arg-type]
    )


@public_router.get(
    "/api/v1/tracking/public/{token}",
    response_model=PublicTrackingResponse,
    summary="Public live tracking — no authentication required",
)
async def public_tracking(
    token: str,
    db: AsyncSession = Depends(get_db),
) -> PublicTrackingResponse:
    async with rls_bypass(db):
        stmt = select(Trip).where(Trip.share_token == token)
        res = await db.execute(stmt)
        trip = res.scalars().first()

    now = datetime.datetime.now(datetime.timezone.utc)
    if (
        not trip
        or trip.status == TripStatus.CANCELLED
        or not trip.share_token_expires_at
        or trip.share_token_expires_at < now
    ):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Tracking link not found or expired",
        )

    await set_tenant_context(db, trip.organisation_id)

    # Pull latest GPS event from booking_trip_events (most recent location_update)
    evt_stmt = (
        select(TripEvent)
        .where(TripEvent.trip_id == trip.id, TripEvent.event_type.in_(["location_update", "GPS_PING"]))
        .order_by(TripEvent.timestamp.desc())
        .limit(1)
    )
    evt_res = await db.execute(evt_stmt)
    latest_evt = evt_res.scalars().first()

    # Pull Duty, Booking, Vehicle, and Driver in one joined query
    from app.modules.operations.duties.models import Duty
    from app.modules.operations.bookings.models import Booking
    from app.modules.fleet.vehicles.models import Vehicle
    from app.modules.fleet.drivers.models import Driver

    row = (
        await db.execute(
            select(Duty, Booking, Vehicle, Driver)
            .outerjoin(Booking, Booking.id == Duty.booking_id)
            .outerjoin(Vehicle, Vehicle.id == trip.vehicle_id)
            .outerjoin(Driver, Driver.id == trip.driver_id)
            .where(Duty.id == trip.duty_id)
        )
    ).first()
    duty, booking, vehicle, driver = row if row else (None, None, None, None)

    raw_stops = booking.stops if (booking and isinstance(booking.stops, list)) else []
    sanitized_stops = [
        PublicTrackingStop(
            seq=int(s.get("seq", idx + 1)),
            stop_type=str(s.get("stop_type", "PICKUP")),
            address=str(s.get("address", "")),
            status=str(s.get("status", "PENDING")),
        )
        for idx, s in enumerate(raw_stops)
    ]

    ri = booking.route_info if (booking and isinstance(booking.route_info, dict)) else {}
    from app.modules.operations.bookings.service import extract_primary_route_summary

    svc_val = (
        booking.service_type.value
        if booking and hasattr(booking.service_type, 'value')
        else (str(booking.service_type) if booking else None)
    )
    summary = extract_primary_route_summary(ri, svc_val)
    return PublicTrackingResponse(
        trip_number=trip.trip_number,
        status=trip.status.value if hasattr(trip.status, 'value') else str(trip.status),
        booking_type=(
            booking.booking_type.value
            if booking and hasattr(booking.booking_type, 'value')
            else (str(booking.booking_type) if booking else None)
        ),
        vehicle_registration=vehicle.registration_number if vehicle else None,
        driver_name=driver.full_name.split()[0] if (driver and driver.full_name) else None,
        pickup_address=summary["pickup_address"],
        pickup_lat=summary["pickup_lat"],
        pickup_lng=summary["pickup_lng"],
        drop_address=summary["drop_address"],
        drop_lat=summary["drop_lat"],
        drop_lng=summary["drop_lng"],
        latest_latitude=latest_evt.latitude if latest_evt else None,
        latest_longitude=latest_evt.longitude if latest_evt else None,
        latest_location_at=latest_evt.timestamp if latest_evt else None,
        stops=sanitized_stops,
        expires_at=trip.share_token_expires_at,
    )
