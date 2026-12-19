from collections import OrderedDict
import datetime
from decimal import Decimal
import secrets
import time
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import (
    AuthenticatedIdentity,
    OrgContext,
    get_current_identity,
    require_org_any_permission,
    require_org_permission,
)
from app.db.session import clear_tenant_context, get_db, rls_bypass, set_tenant_context
from app.modules.crm.clients.models import Client, ClientStatus
from app.modules.crm.party_writer import save_party_role
from app.modules.identity.organisations.models import Organisation
from app.modules.finance.payables.enums import PayableStatus
from app.modules.finance.payables.models import Payable, PayableLine
from app.modules.operations.bookings import service as bookings_service
from app.modules.operations.bookings.enums import BookingServiceType, BookingStatus
from app.modules.operations.bookings.models import Booking
from app.modules.operations.bookings.schemas import BookingCreate, BookingStop
from app.modules.operations.bookings.services_catalog import OrganisationService
from app.modules.operations.duties.models import Duty
from app.modules.operations.ride_requests.models import RideRequest
from app.modules.operations.ride_requests.schemas import (
    CaptainStatusUpdate,
    ClaimYatraagoResponse,
    CorporateCaptainRequestCreate,
    RideRequestResponse,
    YatraagoProfileResponse,
    YatraagoRideCreate,
)

router = APIRouter(tags=["YatraaGo & Captain Market"])
IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
_PIN_FAILURES: OrderedDict[tuple[uuid.UUID, uuid.UUID], tuple[int, float]] = OrderedDict()
_PIN_MAX_ATTEMPTS = 5
_PIN_LOCKOUT_SECONDS = 900.0


def _check_pin_rate_limit(request_id: uuid.UUID, user_id: uuid.UUID) -> None:
    key = (request_id, user_id)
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


def _record_pin_failure(request_id: uuid.UUID, user_id: uuid.UUID) -> None:
    key = (request_id, user_id)
    now = time.monotonic()
    hit = _PIN_FAILURES.get(key)
    count = (hit[0] + 1) if hit and hit[1] > now else 1
    while _PIN_FAILURES and next(iter(_PIN_FAILURES.values()))[1] <= now:
        _PIN_FAILURES.popitem(last=False)
    while len(_PIN_FAILURES) >= 10_000:
        _PIN_FAILURES.popitem(last=False)
    _PIN_FAILURES[key] = (count, now + _PIN_LOCKOUT_SECONDS)


def _clear_pin_failures(request_id: uuid.UUID, user_id: uuid.UUID) -> None:
    _PIN_FAILURES.pop((request_id, user_id), None)


async def _next_request_number(db: AsyncSession, prefix: str) -> str:
    year = datetime.datetime.now(IST).year
    if db.bind and db.bind.dialect.name == "postgresql":
        seq = (await db.execute(text("SELECT nextval('public.ride_request_num_seq')"))).scalar_one()
        return f"{prefix}-{year}-{int(seq):06d}"
    return f"{prefix}-{year}-{secrets.randbelow(900000) + 100000}"


def _serialize(
    rr: RideRequest,
    *,
    expose_pin: bool = False,
    mask_contact: bool = False,
    booking: Optional[Booking] = None,
    duty: Optional[Duty] = None,
) -> RideRequestResponse:
    return RideRequestResponse(
        id=rr.id,
        request_number=rr.request_number,
        kind=rr.kind,
        status=rr.status,
        requester_user_id=rr.requester_user_id,
        requester_name=rr.requester_name,
        requester_phone=None if mask_contact else rr.requester_phone,
        requester_email=None if mask_contact else rr.requester_email,
        organisation_id=rr.organisation_id,
        source_organisation_name=rr.source_organisation_name,
        booking_id=rr.booking_id,
        booking_number=booking.booking_number if booking else None,
        booking_status=booking.status.value if booking and hasattr(booking.status, "value") else (str(booking.status) if booking else None),
        duty_id=duty.id if duty else None,
        duty_status=duty.status.value if duty and hasattr(duty.status, "value") else (str(duty.status) if duty else None),
        captain_user_id=rr.captain_user_id,
        captain_name=rr.captain_name,
        captain_phone=rr.captain_phone,
        vehicle_category=rr.vehicle_category,
        pickup_address=rr.pickup_address,
        drop_address=rr.drop_address,
        duty_start_time=rr.duty_start_time,
        stops=list(rr.stops or []),
        boarding_pin=rr.boarding_pin if expose_pin else None,
        boarding_pin_required=bool(rr.boarding_pin),
        offered_fare=float(rr.offered_fare) if rr.offered_fare is not None else None,
        notes=rr.notes,
        accepted_at=rr.accepted_at,
        started_at=rr.started_at,
        completed_at=rr.completed_at,
        cancelled_at=rr.cancelled_at,
        created_at=rr.created_at,
        updated_at=rr.updated_at,
    )


async def _enrich_rides(
    db: AsyncSession,
    rows: list[RideRequest],
    *,
    expose_pin: bool,
    mask_open_contact_for: Optional[uuid.UUID] = None,
) -> list[RideRequestResponse]:
    booking_ids = [r.booking_id for r in rows if r.booking_id]
    bookings_by_id: dict[uuid.UUID, Booking] = {}
    duties_by_booking: dict[uuid.UUID, Duty] = {}
    if booking_ids:
        b_res = await db.execute(select(Booking).where(Booking.id.in_(booking_ids)))
        bookings_by_id = {b.id: b for b in b_res.scalars().all()}
        d_res = await db.execute(
            select(Duty).where(Duty.booking_id.in_(booking_ids)).order_by(Duty.created_at.desc())
        )
        for d in d_res.scalars().all():
            duties_by_booking.setdefault(d.booking_id, d)
    return [
        _serialize(
            r,
            expose_pin=expose_pin,
            mask_contact=(
                mask_open_contact_for is not None
                and r.status == "OPEN"
                and r.requester_user_id != mask_open_contact_for
                and r.captain_user_id != mask_open_contact_for
            ),
            booking=bookings_by_id.get(r.booking_id) if r.booking_id else None,
            duty=duties_by_booking.get(r.booking_id) if r.booking_id else None,
        )
        for r in rows
    ]


# ── YatraaGo Individual Rider API (Track 1 personal OR business token) ────────


@router.get("/api/v1/yatraago/me", response_model=YatraagoProfileResponse)
async def get_yatraago_profile(
    identity: AuthenticatedIdentity = Depends(get_current_identity),
):
    return YatraagoProfileResponse(
        id=identity.id,
        full_name=identity.full_name,
        email=identity.email,
        phone_number=identity.phone_number,
        zolexora_id=identity.zolexora_id,
        is_business_session=identity.is_business_session,
        zolexora_org_id=identity.zolexora_org_id,
        org_name=identity.org_name,
    )


@router.post("/api/v1/yatraago/rides", response_model=RideRequestResponse, status_code=status.HTTP_201_CREATED)
async def create_yatraago_ride(
    req: YatraagoRideCreate,
    identity: AuthenticatedIdentity = Depends(get_current_identity),
    db: AsyncSession = Depends(get_db),
):
    pin = (req.boarding_pin or "").strip() or str(secrets.randbelow(9000) + 1000)
    async with rls_bypass(db):
        req_num = await _next_request_number(db, "YG")
        ride = RideRequest(
            request_number=req_num,
            kind="YATRAAGO_RIDE",
            status="OPEN",
            requester_user_id=identity.id,
            requester_name=(req.requester_name or identity.full_name or identity.email or "Rider")[:160],
            requester_phone=(req.requester_phone or identity.phone_number or None),
            requester_email=identity.email,
            vehicle_category=req.vehicle_category.strip().upper(),
            pickup_address=req.pickup_address.strip(),
            drop_address=req.drop_address.strip(),
            duty_start_time=req.duty_start_time,
            stops=[s.model_dump() for s in req.stops],
            boarding_pin=pin,
            offered_fare=req.offered_fare,
            notes=req.notes.strip() if req.notes else None,
        )
        db.add(ride)
        await db.flush()
        await db.refresh(ride)
    return _serialize(ride, expose_pin=True)


@router.get("/api/v1/yatraago/my-rides", response_model=list[RideRequestResponse])
async def list_my_yatraago_rides(
    identity: AuthenticatedIdentity = Depends(get_current_identity),
    db: AsyncSession = Depends(get_db),
):
    async with rls_bypass(db):
        res = await db.execute(
            select(RideRequest)
            .where(
                RideRequest.requester_user_id == identity.id,
                RideRequest.kind == "YATRAAGO_RIDE",
            )
            .order_by(RideRequest.created_at.desc())
            .limit(50)
        )
        rows = list(res.scalars().all())
        return await _enrich_rides(db, rows, expose_pin=True)


@router.post("/api/v1/yatraago/rides/{request_id}/cancel", response_model=RideRequestResponse)
async def cancel_yatraago_ride(
    request_id: uuid.UUID,
    identity: AuthenticatedIdentity = Depends(get_current_identity),
    db: AsyncSession = Depends(get_db),
):
    async with rls_bypass(db):
        ride = (
            await db.execute(
                select(RideRequest)
                .where(RideRequest.id == request_id, RideRequest.requester_user_id == identity.id)
                .with_for_update()
            )
        ).scalars().first()
        if not ride:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Ride request not found")
        if ride.status in ("IN_PROGRESS", "COMPLETED", "CANCELLED"):
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Cannot cancel ride in {ride.status} state")
        ride.status = "CANCELLED"
        ride.cancelled_at = datetime.datetime.now(datetime.timezone.utc)
        await db.flush()
        await db.refresh(ride)
        return (await _enrich_rides(db, [ride], expose_pin=True))[0]


# ── Corporate SP Intake: View & Claim YatraaGo Rides as REQUESTED Bookings ────


@router.get("/api/v1/bookings/yatraago-requests", response_model=list[RideRequestResponse])
async def list_yatraago_requests_for_corporate(
    status_filter: Optional[str] = Query(None, alias="status"),
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.view")),
):
    async with rls_bypass(ctx.db):
        q = select(RideRequest).where(RideRequest.kind == "YATRAAGO_RIDE")
        if status_filter:
            if status_filter.upper() == "OPEN":
                q = q.where(RideRequest.status == "OPEN")
            else:
                q = q.where(RideRequest.organisation_id == ctx.organisation_id, RideRequest.status == status_filter.upper())
        else:
            q = q.where(
                (RideRequest.status == "OPEN")
                | (RideRequest.organisation_id == ctx.organisation_id)
            )
        res = await ctx.db.execute(q.order_by(RideRequest.created_at.desc()).limit(50))
        rows = list(res.scalars().all())
    # Run booking/duty enrichment strictly inside the caller's tenant RLS context (no bypass).
    return await _enrich_rides(ctx.db, rows, expose_pin=False, mask_open_contact_for=ctx.user_id)


@router.post("/api/v1/bookings/yatraago-requests/{request_id}/take", response_model=ClaimYatraagoResponse)
async def take_yatraago_request(
    request_id: uuid.UUID,
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.create")),
):
    async with rls_bypass(ctx.db):
        ride = (
            await ctx.db.execute(
                select(RideRequest)
                .where(RideRequest.id == request_id, RideRequest.kind == "YATRAAGO_RIDE")
                .with_for_update()
            )
        ).scalars().first()
        if not ride:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="YatraaGo ride request not found")
        if ride.status != "OPEN":
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Ride request already {ride.status}")

        org_name = (
            await ctx.db.execute(select(Organisation.name).where(Organisation.id == ctx.organisation_id))
        ).scalar_one_or_none()

        # Assign org ownership on ride row inside rls_bypass so tenant RLS allows update
        ride.organisation_id = ctx.organisation_id
        ride.source_organisation_name = org_name
        ride.status = "CLAIMED_BY_CORP"
        await ctx.db.flush()

    # Inside strict tenant context: ensure YatraaGo Riders Client and create REQUESTED Booking
    client = (
        await ctx.db.execute(
            select(Client).where(Client.organisation_id == ctx.organisation_id, Client.client_code == "YATRAAGO")
        )
    ).scalars().first()
    if not client:
        client = Client(
            id=uuid.uuid4(),
            organisation_id=ctx.organisation_id,
            client_code="YATRAAGO",
            name="YatraaGo Riders",
            status=ClientStatus.ACTIVE,
            notes="Auto-created client account for claimed YatraaGo rider requests",
        )
        await save_party_role(
            ctx.db,
            role="client",
            organisation_id=ctx.organisation_id,
            party_id=client.id,
            values={
                "name": client.name,
                "client_code": client.client_code,
                "status": client.status,
                "notes": client.notes,
            },
        )
        await ctx.db.flush()
        client = (await ctx.db.execute(select(Client).where(Client.id == client.id))).scalar_one()

    org_service = (
        await ctx.db.execute(
            select(OrganisationService).where(
                OrganisationService.organisation_id == ctx.organisation_id,
                OrganisationService.code == "YATRAAGO",
                OrganisationService.is_active.is_(True),
            )
        )
    ).scalars().first()
    if not org_service:
        org_service = OrganisationService(
            organisation_id=ctx.organisation_id,
            client_id=None,
            name="YatraaGo Ride",
            code="YATRAAGO",
            service_category="PASSENGER",
            standard_fields={},
            custom_fields=[],
            is_active=True,
        )
        ctx.db.add(org_service)
        await ctx.db.flush()

    stops = [
        BookingStop(seq=i + 1, stop_type=str(s.get("stop_type") or "PICKUP"), address=str(s.get("address") or ""), lat=s.get("lat"), lng=s.get("lng"))
        for i, s in enumerate(ride.stops or [])
        if str(s.get("address") or "").strip()
    ]
    booking = await bookings_service.create_booking(
        ctx,
        BookingCreate(
            customer_id=client.id,
            booking_type="YATRAAGO",
            service_type=BookingServiceType.PASSENGER,
            status=BookingStatus.REQUESTED,
            source="YATRAAGO",
            duty_start_time=ride.duty_start_time,
            boarding_pin=ride.boarding_pin,
            stops=stops,
            operational_instructions=ride.notes,
            vehicle_requirements={"category": ride.vehicle_category},
            route_info={
                "pickup_address": ride.pickup_address,
                "drop_address": ride.drop_address,
                "name": ride.requester_name or "YatraaGo Rider",
                "phone": ride.requester_phone,
                "count": 1,
                "yatraago_request_id": str(ride.id),
                "yatraago_request_number": ride.request_number,
            },
        ),
        audit_event="CLAIMED_FROM_YATRAAGO",
    )
    ride.booking_id = booking.id
    await ctx.db.flush()
    await ctx.db.refresh(ride)

    return ClaimYatraagoResponse(
        ride_request=_serialize(ride, expose_pin=False),
        booking_id=booking.id,
        booking_number=booking.booking_number,
        booking_status=booking.status.value if hasattr(booking.status, "value") else str(booking.status),
    )


# ── Captain Market: Corporate -> Individual Captain Requests & YatraaGo Rides ─


@router.post("/api/v1/captain-market/requests", response_model=RideRequestResponse, status_code=status.HTTP_201_CREATED)
async def create_corporate_captain_request(
    req: CorporateCaptainRequestCreate,
    ctx: OrgContext = Depends(require_org_any_permission("operations.bookings.create", "operations.dispatch.assign")),
):
    pickup = req.pickup_address
    drop = req.drop_address
    duty_start_dt = req.duty_start_time
    stops = [s.model_dump() for s in req.stops]
    pin = req.boarding_pin
    req_name = req.requester_name
    req_phone = req.requester_phone

    if req.booking_id:
        booking = (
            await ctx.db.execute(
                select(Booking).where(Booking.id == req.booking_id, Booking.service_provider_id == ctx.organisation_id)
            )
        ).scalars().first()
        if not booking:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found in organisation")
        ri = dict(booking.route_info or {})
        summary = bookings_service.extract_primary_route_summary(
            ri,
            booking.service_type.value if hasattr(booking.service_type, "value") else str(booking.service_type),
        )
        pickup = pickup or str(summary["pickup_address"] or "")
        drop = drop or str(summary["drop_address"] or "")
        duty_start_dt = duty_start_dt or booking.duty_start_time
        if not stops and booking.stops:
            stops = list(booking.stops)
        pin = pin or booking.boarding_pin
        req_name = req_name or summary["name"]
        req_phone = req_phone or summary["phone"]

    if not pickup or len(pickup.strip()) < 3 or not drop or len(drop.strip()) < 3:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Valid pickup and drop addresses are required (either directly or from booking_id).",
        )

    org_name = (
        await ctx.db.execute(select(Organisation.name).where(Organisation.id == ctx.organisation_id))
    ).scalar_one_or_none()
    pin = (pin or "").strip() or str(secrets.randbelow(9000) + 1000)

    async with rls_bypass(ctx.db):
        req_num = await _next_request_number(ctx.db, "CR")
        ride = RideRequest(
            request_number=req_num,
            kind="CORPORATE_CAPTAIN_REQUEST",
            status="OPEN",
            requester_user_id=ctx.user_id,
            requester_name=(req_name or org_name or "Corporate Operator")[:160],
            requester_phone=req_phone,
            requester_email=None,
            organisation_id=ctx.organisation_id,
            source_organisation_name=org_name,
            booking_id=req.booking_id,
            vehicle_category=req.vehicle_category.strip().upper(),
            pickup_address=pickup.strip(),
            drop_address=drop.strip(),
            duty_start_time=duty_start_dt,
            stops=stops,
            boarding_pin=pin,
            offered_fare=req.offered_fare,
            notes=req.notes.strip() if req.notes else None,
        )
        ctx.db.add(ride)
        await ctx.db.flush()
        await ctx.db.refresh(ride)
        return _serialize(ride, expose_pin=False)


@router.get("/api/v1/captain-market/requests", response_model=list[RideRequestResponse])
async def list_captain_market_requests(
    tab: str = Query("open", pattern="^(open|mine|all)$"),
    kind: Optional[str] = Query(None),
    identity: AuthenticatedIdentity = Depends(get_current_identity),
    db: AsyncSession = Depends(get_db),
):
    async with rls_bypass(db):
        q = select(RideRequest)
        if tab == "open":
            q = q.where(RideRequest.status == "OPEN")
        elif tab == "mine":
            q = q.where(RideRequest.captain_user_id == identity.id)
        else:
            q = q.where((RideRequest.status == "OPEN") | (RideRequest.captain_user_id == identity.id))
        if kind:
            q = q.where(RideRequest.kind == kind.strip().upper())
        res = await db.execute(q.order_by(RideRequest.created_at.desc()).limit(50))
        rows = list(res.scalars().all())
        return await _enrich_rides(db, rows, expose_pin=False, mask_open_contact_for=identity.id)


@router.post("/api/v1/captain-market/requests/{request_id}/accept", response_model=RideRequestResponse)
async def accept_captain_request(
    request_id: uuid.UUID,
    identity: AuthenticatedIdentity = Depends(get_current_identity),
    db: AsyncSession = Depends(get_db),
):
    async with rls_bypass(db):
        ride = (
            await db.execute(
                select(RideRequest).where(RideRequest.id == request_id).with_for_update()
            )
        ).scalars().first()
        if not ride:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Captain request not found")
        if ride.requester_user_id == identity.id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Requesters cannot accept their own ride request")
        if ride.status != "OPEN":
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Request already {ride.status}")
        ride.status = "ACCEPTED_BY_CAPTAIN"
        ride.captain_user_id = identity.id
        ride.captain_name = (identity.full_name or identity.email or "Captain")[:160]
        ride.captain_phone = identity.phone_number
        ride.accepted_at = datetime.datetime.now(datetime.timezone.utc)
        await db.flush()
        await db.refresh(ride)
        return (await _enrich_rides(db, [ride], expose_pin=False))[0]


async def _sync_corporate_captain_progress(
    db: AsyncSession,
    ride: RideRequest,
    actor_user_id: uuid.UUID,
) -> None:
    """Propagate Captain trip milestones back to a linked Corporate Booking & Payable."""
    if ride.kind != "CORPORATE_CAPTAIN_REQUEST" or not ride.booking_id or not ride.organisation_id:
        return
    booking = (
        await db.execute(
            select(Booking)
            .where(Booking.id == ride.booking_id, Booking.service_provider_id == ride.organisation_id)
            .with_for_update()
        )
    ).scalars().first()
    if not booking or booking.status in (BookingStatus.COMPLETED, BookingStatus.CANCELLED):
        return

    meta = dict(booking.metadata_ or {})
    meta.update({
        "captain_request_id": str(ride.id),
        "captain_request_number": ride.request_number,
        "captain_status": ride.status,
        "captain_name": ride.captain_name,
        "captain_phone": ride.captain_phone,
    })
    booking.metadata_ = meta

    if ride.status == "IN_PROGRESS" and booking.status in (BookingStatus.CONFIRMED, BookingStatus.REQUESTED):
        booking.status = BookingStatus.IN_PROGRESS
        bookings_service.append_booking_audit(booking, "CAPTAIN_STARTED", actor_user_id)
    elif ride.status == "COMPLETED":
        if booking.status in (BookingStatus.CONFIRMED, BookingStatus.IN_PROGRESS, BookingStatus.REQUESTED):
            booking.status = BookingStatus.COMPLETED
            bookings_service.append_booking_audit(booking, "CAPTAIN_COMPLETED", actor_user_id)
        if ride.offered_fare is not None and Decimal(str(ride.offered_fare)) > 0:
            ref = f"CAP-{ride.request_number}"
            existing = (
                await db.execute(
                    select(Payable.id).where(
                        Payable.organisation_id == ride.organisation_id,
                        Payable.reference_number == ref,
                    )
                )
            ).scalar_one_or_none()
            if not existing:
                amount = Decimal(str(ride.offered_fare)).quantize(Decimal("0.01"))
                payable = Payable(
                    organisation_id=ride.organisation_id,
                    reference_number=ref,
                    subtotal=amount,
                    grand_total=amount,
                    status=PayableStatus.APPROVED,
                    notes=f"Captain payout for {ride.request_number} ({ride.captain_name or ride.captain_user_id})",
                    created_by_user_id=actor_user_id,
                )
                payable.lines.append(
                    PayableLine(
                        description=f"Captain Trip {ride.request_number}: {ride.pickup_address} -> {ride.drop_address}"[:255],
                        amount=amount,
                    )
                )
                db.add(payable)


@router.post("/api/v1/captain-market/requests/{request_id}/status", response_model=RideRequestResponse)
async def update_captain_request_status(
    request_id: uuid.UUID,
    req: CaptainStatusUpdate,
    identity: AuthenticatedIdentity = Depends(get_current_identity),
    db: AsyncSession = Depends(get_db),
):
    async with rls_bypass(db):
        ride = (
            await db.execute(
                select(RideRequest)
                .where(RideRequest.id == request_id, RideRequest.captain_user_id == identity.id)
                .with_for_update()
            )
        ).scalars().first()
        if not ride:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assigned captain request not found")

        now = datetime.datetime.now(datetime.timezone.utc)
        if req.status == "IN_PROGRESS":
            if ride.status != "ACCEPTED_BY_CAPTAIN":
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Cannot start from {ride.status}")
            _check_pin_rate_limit(request_id, identity.id)
            if ride.boarding_pin and (req.boarding_pin or "").strip() != ride.boarding_pin:
                _record_pin_failure(request_id, identity.id)
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid boarding PIN")
            _clear_pin_failures(request_id, identity.id)
            ride.status = "IN_PROGRESS"
            ride.started_at = now
        elif req.status == "COMPLETED":
            if ride.status != "IN_PROGRESS":
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Cannot complete from {ride.status}")
            ride.status = "COMPLETED"
            ride.completed_at = now
        elif req.status == "CANCELLED":
            if ride.status in ("COMPLETED", "CANCELLED"):
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Cannot cancel from {ride.status}")
            ride.status = "CANCELLED"
            ride.cancelled_at = now

        await db.flush()
        await db.refresh(ride)

    # Sync corporate booking/payable strictly inside the target tenant's RLS context (outside bypass).
    if ride.kind == "CORPORATE_CAPTAIN_REQUEST" and ride.booking_id and ride.organisation_id:
        await set_tenant_context(db, ride.organisation_id)
        try:
            await _sync_corporate_captain_progress(db, ride, identity.id)
            await db.flush()
            return (await _enrich_rides(db, [ride], expose_pin=False))[0]
        finally:
            await clear_tenant_context(db)

    async with rls_bypass(db):
        return (await _enrich_rides(db, [ride], expose_pin=False))[0]
