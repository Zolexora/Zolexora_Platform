import datetime
import secrets
import uuid
from typing import Any, Optional

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import OrgContext
from app.core.audit import record_audit
from app.core.geocoding import geocoding_service
from app.core.websocket import ws_manager
from app.modules.crm.clients.models import Client
from app.modules.identity.organisations.models import Organisation
from app.modules.operations.booking_field_schemas.service import (
    resolve_effective_schema,
    validate_booking_custom_fields,
)
from app.modules.operations.bookings.models import Booking, BookingSequence
from app.modules.operations.duties.models import Duty
from app.modules.operations.bookings.schemas import (
    BookingBulkCreateResponse,
    BookingBulkItemError,
    BookingCreate,
    BookingResponse,
    BookingStatus,
    BookingUpdate,
)
from app.modules.finance.billing.selection import select_rate_card_version

IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))


async def next_booking_number(db: AsyncSession, service_provider_id: uuid.UUID) -> str:
    """Atomically allocate a sequential per-provider, per-year booking number (IST year)."""
    year = datetime.datetime.now(IST).year
    stmt = (
        pg_insert(BookingSequence)
        .values(service_provider_id=service_provider_id, year=year, last_seq=1)
        .on_conflict_do_update(
            index_elements=[BookingSequence.service_provider_id, BookingSequence.year],
            set_={"last_seq": BookingSequence.last_seq + 1},
        )
        .returning(BookingSequence.last_seq)
    )
    seq = (await db.execute(stmt)).scalar_one()
    return f"BK-{year}-{seq:06d}"


def make_audit_entry(event: str, user_id: Optional[uuid.UUID]) -> dict[str, Any]:
    return {
        "event": event,
        "at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "user_id": str(user_id) if user_id else None,
    }


def append_booking_audit(booking: Booking, event: str, user_id: Optional[uuid.UUID]) -> None:
    history = list(booking.audit_timestamps) if isinstance(booking.audit_timestamps, list) else []
    history.append(make_audit_entry(event, user_id))
    booking.audit_timestamps = history


def passenger_safety_defaults(
    service_type_value: str,
    pickup_datetime: Optional[datetime.datetime],
    existing_pin: Optional[str] = None,
    existing_escort: Optional[bool] = None,
) -> tuple[Optional[str], bool]:
    """Return (boarding_pin, escort_required) defaults for PASSENGER bookings."""
    pin = existing_pin
    if not pin and service_type_value == "PASSENGER":
        pin = str(secrets.randbelow(9000) + 1000)
    escort = existing_escort
    if escort is None:
        if pickup_datetime is None:
            escort = False
        else:
            aware_dt = pickup_datetime if pickup_datetime.tzinfo else pickup_datetime.replace(tzinfo=datetime.timezone.utc)
            local_dt = aware_dt.astimezone(IST)
            escort = service_type_value == "PASSENGER" and (local_dt.hour >= 20 or local_dt.hour < 6)
    return pin, escort


def _normalize_route_info(service_type_value: str, raw: dict[str, Any]) -> dict[str, Any]:
    """Normalize route_info: auto-compute passenger count from passengers list and remove shift_label."""
    ri = dict(raw or {})
    ri.pop("shift", None)
    ri.pop("shift_label", None)
    if service_type_value == "PASSENGER":
        passengers = ri.get("passengers")
        if isinstance(passengers, list):
            clean_pax = [
                {
                    **p,
                    **{
                        field: str(p[field]).strip()
                        for field in ("name", "phone", "email", "employee_id", "boarding_pin", "pickup_address", "drop_address")
                        if p.get(field) is not None and str(p[field]).strip()
                    },
                }
                for p in passengers
                if isinstance(p, dict) and any(str(p.get(k) or "").strip() for k in ("name", "phone", "employee_id"))
            ]
            if clean_pax:
                ri["passengers"] = clean_pax
                ri["count"] = len(clean_pax)
                if not ri.get("name") and clean_pax[0].get("name"):
                    ri["name"] = clean_pax[0]["name"]
                if not ri.get("phone") and clean_pax[0].get("phone"):
                    ri["phone"] = clean_pax[0]["phone"]
                ri["pickup_address"] = str(clean_pax[0].get("pickup_address") or ri.get("pickup_address") or "").strip()
                ri["drop_address"] = str(clean_pax[0].get("drop_address") or ri.get("drop_address") or "").strip()
            elif "count" not in ri:
                ri["count"] = 1
    elif service_type_value == "CARGO":
        cargo_items = ri.get("cargo_items")
        if isinstance(cargo_items, list):
            clean_cargo = [c for c in cargo_items if isinstance(c, dict) and str(c.get("material") or "").strip()]
            if clean_cargo:
                ri["cargo_items"] = clean_cargo
                total_weight = sum(float(c.get("weight_kg") or 0) for c in clean_cargo)
                if total_weight > 0:
                    ri["weight_kg"] = total_weight
                if not ri.get("material"):
                    ri["material"] = ", ".join(str(c["material"]).strip() for c in clean_cargo)
    return ri


async def ensure_customer(ctx: OrgContext, customer_id: uuid.UUID) -> None:
    res = await ctx.db.execute(
        select(Client.id).where(Client.id == customer_id, Client.organisation_id == ctx.organisation_id)
    )
    if not res.scalar():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Customer not found in organisation")


async def _get(ctx: OrgContext, booking_id: uuid.UUID) -> Booking:
    res = await ctx.db.execute(
        select(Booking).where(
            Booking.id == booking_id,
            Booking.service_provider_id == ctx.organisation_id,
            Booking.is_template.is_(False),
        )
    )
    booking = res.scalars().first()
    if not booking:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found")
    return booking


async def _auto_confirm_requested_bookings(ctx: OrgContext) -> bool:
    return bool((
        await ctx.db.execute(
            select(Organisation.auto_confirm_requested_bookings).where(Organisation.id == ctx.organisation_id)
        )
    ).scalar_one())


STANDARD_FIELD_LABELS = {
    "rate_card_version": "Rate-card version",
    "pickup_datetime": "Pickup date & time",
    "drop_datetime": "Drop date & time",
    "route_info": "Pickup & drop route",
    "intermediate_stops": "Intermediate stops",
    "vehicle_requirements": "Vehicle requirements",
    "driver_requirements": "Driver requirements",
    "operational_instructions": "Operational instructions",
    "eway_bill_number": "E-Way Bill Number",
    "eway_bill_valid_until": "E-Way Bill validity",
    "escort_required": "Escort requirement",
    "escort_guard_name": "Escort guard name",
    "boarding_pin": "Boarding PIN",
}


def _has_booking_field_value(value: Any) -> bool:
    if value is None:
        return False
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, (dict, list, tuple, set)):
        return bool(value)
    return True


def _has_route_addresses(value: Any) -> bool:
    if not isinstance(value, dict):
        return False
    pickup = str(value.get("pickup_address") or "").strip()
    drop = str(value.get("drop_address") or "").strip()
    return len(pickup) >= 3 and len(drop) >= 3


def validate_booking_standard_fields(resolved_schema: Any, values: dict[str, Any]) -> None:
    """Apply a service's built-in field rules to every booking entry path."""
    for field, rule in (resolved_schema.standard_fields or {}).items():
        if field not in values:
            continue
        value = values.get(field)
        has_val = _has_route_addresses(value) if field == "route_info" else _has_booking_field_value(value)
        if rule == "HIDDEN" and has_val:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"{STANDARD_FIELD_LABELS.get(field, field)} is not enabled for this service.",
            )
        if rule == "REQUIRED" and not has_val:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"{STANDARD_FIELD_LABELS.get(field, field)} is required for this service.",
            )


async def create_booking(
    ctx: OrgContext,
    req: BookingCreate,
    *,
    parent_booking_id: uuid.UUID | None = None,
    audit_event: str = "CREATED",
) -> BookingResponse:
    await ensure_customer(ctx, req.customer_id)
    if req.status not in (BookingStatus.DRAFT, BookingStatus.REQUESTED):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="New bookings must start as DRAFT or REQUESTED. Confirm the booking to lock its rate card.",
        )
    selected_rate = None
    if req.rate_card_version_id is not None:
        # A user may choose a pricing version while preparing a booking.  It is
        # only a proposed selection until confirmation, when it is validated
        # once more and becomes immutable.
        selected_rate = await select_rate_card_version(
            ctx.db,
            organisation_id=ctx.organisation_id,
            customer_id=req.customer_id,
            service_code=req.booking_type,
            effective_at=datetime.datetime.now(datetime.timezone.utc),
            requested_version_id=req.rate_card_version_id,
        )
    resolved_schema = await resolve_effective_schema(
        ctx.db, ctx.organisation_id, customer_id=req.customer_id, service_code=req.booking_type
    )
    validated_custom = validate_booking_custom_fields(resolved_schema, req.custom_fields)

    ri = _normalize_route_info(req.service_type.value, req.route_info)
    validate_booking_standard_fields(resolved_schema, {
        "rate_card_version": req.rate_card_version_id,
        "pickup_datetime": req.pickup_datetime,
        "drop_datetime": req.drop_datetime,
        "route_info": ri,
        "intermediate_stops": req.stops,
        "vehicle_requirements": req.vehicle_requirements,
        "driver_requirements": req.driver_requirements,
        "operational_instructions": req.operational_instructions,
        "eway_bill_number": req.eway_bill_number,
        "eway_bill_valid_until": req.eway_bill_valid_until,
        "escort_required": req.escort_required,
        "escort_guard_name": req.escort_guard_name,
        "boarding_pin": req.boarding_pin,
    })
    from app.modules.operations.booking_field_schemas.master_sheet import validate_master_db_column_rules
    await validate_master_db_column_rules(ctx.db, ctx.organisation_id, {
        "operational_instructions": req.operational_instructions,
        "eway_bill_number": req.eway_bill_number,
        "escort_guard_name": req.escort_guard_name,
        "boarding_pin": req.boarding_pin,
        "source": req.source,
    })
    if str(ri.get("pickup_address") or "").strip() and (ri.get("pickup_lat") is None or ri.get("pickup_lng") is None):
        p_geo = await geocoding_service.geocode(str(ri.get("pickup_address") or ""))
        if p_geo:
            ri["pickup_lat"], ri["pickup_lng"] = p_geo.latitude, p_geo.longitude

    if str(ri.get("drop_address") or "").strip() and (ri.get("drop_lat") is None or ri.get("drop_lng") is None):
        d_geo = await geocoding_service.geocode(str(ri.get("drop_address") or ""))
        if d_geo:
            ri["drop_lat"], ri["drop_lng"] = d_geo.latitude, d_geo.longitude

    data = req.model_dump(exclude={"status"})
    if selected_rate:
        data["rate_card_version_id"] = selected_rate[1].id
    pin, escort = passenger_safety_defaults(
        req.service_type.value,
        req.pickup_datetime,
        existing_pin=data.get("boarding_pin"),
        existing_escort=data.get("escort_required"),
    )
    data["boarding_pin"] = pin
    data["escort_required"] = escort
    data["route_info"] = ri
    data["schema_name"] = req.schema_name or resolved_schema.schema_name
    data["custom_fields"] = validated_custom

    booking_number = await next_booking_number(ctx.db, ctx.organisation_id)
    booking = Booking(
        **data,
        booking_number=booking_number,
        service_provider_id=ctx.organisation_id,
        status=req.status,
        parent_booking_id=parent_booking_id,
        audit_timestamps=[make_audit_entry(audit_event, ctx.user_id)],
    )
    if selected_rate:
        append_booking_audit(booking, "RATE_CARD_SELECTED", ctx.user_id)
    ctx.db.add(booking)
    await ctx.db.flush()
    if booking.status == BookingStatus.REQUESTED and await _auto_confirm_requested_bookings(ctx):
        await _confirm_booking(ctx, booking, event="AUTO_CONFIRMED")
    record_audit(
        ctx.db, ctx.organisation_id, ctx.user_id,
        "BOOKING_AMENDMENT_CREATED" if parent_booking_id else "BOOKING_CREATED",
        "booking", booking.id,
        {
            "booking_number": booking.booking_number,
            "customer_id": str(req.customer_id),
            "status": booking.status.value,
            **({"rate_card_version_id": str(booking.rate_card_version_id)} if booking.rate_card_version_id else {}),
            **({"parent_booking_id": str(parent_booking_id)} if parent_booking_id else {}),
        },
    )
    await ctx.db.commit()

    await ws_manager.broadcast_to_org(
        ctx.organisation_id,
        "booking.created",
        {"booking_id": str(booking.id), "booking_number": booking.booking_number, "customer_id": str(req.customer_id)},
    )
    return BookingResponse.model_validate(booking)


async def create_amendment(ctx: OrgContext, booking_id: uuid.UUID, req: BookingCreate) -> BookingResponse:
    """Create a fresh draft revision without altering the confirmed original."""
    original = await _get(ctx, booking_id)
    if original.status != BookingStatus.CONFIRMED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only a confirmed booking can be amended.",
        )
    has_duty = (await ctx.db.execute(
        select(Duty.id).where(Duty.booking_id == original.id).limit(1)
    )).scalar_one_or_none()
    if has_duty:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A booking with a duty cannot be amended. Cancel and replan the duty, or use a finance adjustment after dispatch.",
        )
    existing_amendment = (await ctx.db.execute(
        select(Booking.id).where(
            Booking.parent_booking_id == original.id,
            Booking.service_provider_id == ctx.organisation_id,
            Booking.source == "AMENDMENT",
            Booking.status != BookingStatus.CANCELLED,
        ).limit(1)
    )).scalar_one_or_none()
    if existing_amendment:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This booking already has an active amendment.",
        )

    amendment = req.model_copy(update={
        "status": BookingStatus.DRAFT,
        "source": "AMENDMENT",
    })
    return await create_booking(
        ctx,
        amendment,
        parent_booking_id=original.id,
        audit_event="AMENDMENT_CREATED",
    )


async def update_booking(ctx: OrgContext, booking_id: uuid.UUID, req: BookingUpdate) -> BookingResponse:
    booking = await _get(ctx, booking_id)
    data = req.model_dump(exclude_unset=True)
    if "status" in data:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Use the booking submit, confirm, or cancel action to change status.",
        )
    if booking.status not in (BookingStatus.DRAFT, BookingStatus.REQUESTED) and set(data) - {"escort_guard_name"}:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Confirmed booking pricing inputs are locked. Create an amendment instead of editing this booking.",
        )
    if "route_info" in data and data["route_info"] is not None:
        data["route_info"] = _normalize_route_info(booking.service_type.value, data["route_info"])
    for k, v in data.items():
        setattr(booking, k, v)
    append_booking_audit(booking, "UPDATED", ctx.user_id)
    record_audit(
        ctx.db, ctx.organisation_id, ctx.user_id, "BOOKING_UPDATED", "booking", booking.id,
        {"booking_number": booking.booking_number, "fields": list(data.keys())},
    )
    await ctx.db.commit()
    await ctx.db.refresh(booking)
    return BookingResponse.model_validate(booking)


def _parse_bulk_datetime(val: Any) -> datetime.datetime:
    if isinstance(val, datetime.datetime):
        return val if val.tzinfo else val.replace(tzinfo=datetime.timezone.utc)
    s = str(val).strip()
    if not s:
        raise ValueError("pickup_datetime is required")
    normalized = s.replace(" ", "T", 1) if len(s) >= 16 and s[10] == " " else s
    dt = datetime.datetime.fromisoformat(normalized)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=IST)
    return dt


async def bulk_create_bookings(
    ctx: OrgContext,
    items: list[dict[str, Any]],
) -> BookingBulkCreateResponse:
    clients_rows = (
        await ctx.db.execute(
            select(Client.id, Client.client_code).where(
                Client.organisation_id == ctx.organisation_id,
                Client.client_code.is_not(None),
            )
        )
    ).all()

    by_code: dict[str, uuid.UUID] = {r.client_code.strip().upper(): r.id for r in clients_rows if r.client_code}

    created_bookings: list[Booking] = []
    errors: list[BookingBulkItemError] = []
    schema_cache: dict[tuple[uuid.UUID, str], Any] = {}

    for idx, raw in enumerate(items, start=1):
        cleaned = {
            k: (v.strip() if isinstance(v, str) else v)
            for k, v in raw.items()
            if not (isinstance(v, str) and v.strip() == "")
        }
        code_raw = str(cleaned.get("client_code") or "").strip().upper()
        ref = code_raw or (str(cleaned.get("pickup_address") or "").strip() or None)

        resolved_cid: Optional[uuid.UUID] = by_code.get(code_raw) if code_raw else None
        if not resolved_cid:
            errors.append(BookingBulkItemError(row=idx, reference=ref, error="Client Code not found in organisation"))
            continue

        try:
            pickup_dt = _parse_bulk_datetime(cleaned.get("pickup_datetime", ""))
        except Exception:
            errors.append(BookingBulkItemError(row=idx, reference=ref, error="Invalid pickup_datetime (use YYYY-MM-DD HH:MM or ISO)"))
            continue

        drop_dt = None
        if cleaned.get("drop_datetime"):
            try:
                drop_dt = _parse_bulk_datetime(cleaned["drop_datetime"])
            except Exception:
                errors.append(BookingBulkItemError(row=idx, reference=ref, error="Invalid drop_datetime"))
                continue

        svc_type = str(cleaned.get("service_type") or "PASSENGER").upper()
        ri = dict(cleaned.get("route_info") or {})
        if cleaned.get("pickup_address"):
            ri["pickup_address"] = str(cleaned["pickup_address"]).strip()
        if cleaned.get("drop_address"):
            ri["drop_address"] = str(cleaned["drop_address"]).strip()
        if svc_type == "PASSENGER":
            pax_entry: dict[str, Any] = {}
            if cleaned.get("passenger_name"):
                ri["name"] = str(cleaned["passenger_name"])
                pax_entry["name"] = str(cleaned["passenger_name"])
            if cleaned.get("passenger_phone"):
                ri["phone"] = str(cleaned["passenger_phone"])
                pax_entry["phone"] = str(cleaned["passenger_phone"])
            if pax_entry:
                ri.setdefault("passengers", [pax_entry])
            if cleaned.get("passenger_count") is not None:
                try:
                    ri["count"] = int(cleaned["passenger_count"])
                except (TypeError, ValueError):
                    pass
        elif svc_type == "CARGO":
            cargo_entry: dict[str, Any] = {}
            if cleaned.get("cargo_material"):
                ri["material"] = str(cleaned["cargo_material"])
                cargo_entry["material"] = str(cleaned["cargo_material"])
            if cleaned.get("cargo_weight_kg") is not None:
                try:
                    w = float(cleaned["cargo_weight_kg"])
                    ri["weight_kg"] = w
                    cargo_entry["weight_kg"] = w
                except (TypeError, ValueError):
                    pass
            if cargo_entry:
                ri.setdefault("cargo_items", [cargo_entry])

        booking_type = str(cleaned.get("booking_type") or "ETS").upper()
        cache_key = (resolved_cid, booking_type)
        if cache_key not in schema_cache:
            try:
                schema_cache[cache_key] = await resolve_effective_schema(
                    ctx.db, ctx.organisation_id, customer_id=resolved_cid, service_code=booking_type
                )
            except HTTPException as exc:
                errors.append(BookingBulkItemError(row=idx, reference=ref, error=str(exc.detail)))
                continue
        resolved_schema = schema_cache[cache_key]
        raw_custom = dict(cleaned.get("custom_fields") or {})
        for cf in resolved_schema.custom_fields:
            if cf.key in cleaned and cf.key not in raw_custom:
                raw_custom[cf.key] = cleaned[cf.key]
        try:
            validated_custom = validate_booking_custom_fields(resolved_schema, raw_custom)
        except HTTPException as exc:
            errors.append(BookingBulkItemError(row=idx, reference=ref, error=str(exc.detail)))
            continue

        payload = {
            "customer_id": resolved_cid,
            "schema_name": cleaned.get("schema_name") or resolved_schema.schema_name,
            "custom_fields": validated_custom,
            "booking_type": booking_type,
            "service_type": svc_type,
            "pickup_datetime": pickup_dt,
            "drop_datetime": drop_dt,
            "route_info": _normalize_route_info(svc_type, ri),
            "operational_instructions": cleaned.get("operational_instructions"),
            "eway_bill_number": cleaned.get("eway_bill_number"),
            "source": "BULK_CSV",
            "status": BookingStatus.DRAFT,
        }
        try:
            req = BookingCreate.model_validate(payload)
            validate_booking_standard_fields(resolved_schema, {
                "rate_card_version": req.rate_card_version_id,
                "drop_datetime": req.drop_datetime,
                "intermediate_stops": req.stops,
                "vehicle_requirements": req.vehicle_requirements,
                "driver_requirements": req.driver_requirements,
                "operational_instructions": req.operational_instructions,
                "eway_bill_number": req.eway_bill_number,
                "eway_bill_valid_until": req.eway_bill_valid_until,
                "escort_required": req.escort_required,
            })
        except (ValidationError, HTTPException) as exc:
            if isinstance(exc, HTTPException):
                errors.append(BookingBulkItemError(row=idx, reference=ref, error=str(exc.detail)))
                continue
            msg = "; ".join(f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in exc.errors())
            errors.append(BookingBulkItemError(row=idx, reference=ref, error=msg))
            continue

        data = req.model_dump(exclude={"status", "rate_card_version_id"})
        pin, escort = passenger_safety_defaults(
            req.service_type.value,
            req.pickup_datetime,
            existing_pin=data.get("boarding_pin"),
            existing_escort=data.get("escort_required"),
        )
        data["boarding_pin"] = pin
        data["escort_required"] = escort

        booking_number = await next_booking_number(ctx.db, ctx.organisation_id)
        booking = Booking(
            **data,
            booking_number=booking_number,
            service_provider_id=ctx.organisation_id,
            status=BookingStatus.DRAFT,
            audit_timestamps=[make_audit_entry("CREATED", ctx.user_id)],
        )
        ctx.db.add(booking)
        created_bookings.append(booking)

    if created_bookings:
        await ctx.db.flush()
        for b in created_bookings:
            record_audit(
                ctx.db, ctx.organisation_id, ctx.user_id, "BOOKING_CREATED", "booking", b.id,
                {"booking_number": b.booking_number, "customer_id": str(b.customer_id), "source": "BULK_CSV"},
            )
        await ctx.db.commit()
        for b in created_bookings:
            await ctx.db.refresh(b)
        await ws_manager.broadcast_to_org(
            ctx.organisation_id,
            "bookings.bulk_created",
            {"count": len(created_bookings)},
        )

    return BookingBulkCreateResponse(
        created_count=len(created_bookings),
        failed_count=len(errors),
        created=[BookingResponse.model_validate(b) for b in created_bookings],
        errors=errors,
    )


async def list_bookings(
    ctx: OrgContext,
    status_filter: Optional[BookingStatus] = None,
    customer_id: Optional[uuid.UUID] = None,
    skip: int = 0,
    limit: int = 50,
) -> list[BookingResponse]:
    stmt = select(Booking).where(
        Booking.service_provider_id == ctx.organisation_id,
        Booking.is_template.is_(False),
    )
    if status_filter:
        stmt = stmt.where(Booking.status == status_filter)
    if customer_id:
        stmt = stmt.where(Booking.customer_id == customer_id)
    stmt = stmt.order_by(Booking.booking_number.desc()).limit(limit).offset(skip)
    res = await ctx.db.execute(stmt)
    return [BookingResponse.model_validate(b) for b in res.scalars().all()]


async def get_booking(ctx: OrgContext, booking_id: uuid.UUID) -> BookingResponse:
    return BookingResponse.model_validate(await _get(ctx, booking_id))


async def submit_booking(ctx: OrgContext, booking_id: uuid.UUID) -> BookingResponse:
    booking = await _get(ctx, booking_id)
    if booking.status != BookingStatus.DRAFT:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only DRAFT bookings can be submitted")
    booking.status = BookingStatus.REQUESTED
    append_booking_audit(booking, "SUBMITTED", ctx.user_id)
    if await _auto_confirm_requested_bookings(ctx):
        await _confirm_booking(ctx, booking, event="AUTO_CONFIRMED")
    record_audit(ctx.db, ctx.organisation_id, ctx.user_id, "BOOKING_SUBMITTED", "booking", booking.id,
                 {"booking_number": booking.booking_number, "status": booking.status.value})
    await ctx.db.commit()
    await ws_manager.broadcast_to_org(
        ctx.organisation_id,
        "booking.confirmed" if booking.status == BookingStatus.CONFIRMED else "booking.submitted",
        {"booking_id": str(booking.id)},
    )
    return BookingResponse.model_validate(booking)


async def confirm_booking(ctx: OrgContext, booking_id: uuid.UUID) -> BookingResponse:
    booking = await _get(ctx, booking_id)
    if booking.status not in (BookingStatus.DRAFT, BookingStatus.REQUESTED):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot confirm booking from this status")
    await _confirm_booking(ctx, booking)
    await ctx.db.commit()
    await ws_manager.broadcast_to_org(ctx.organisation_id, "booking.confirmed", {"booking_id": str(booking.id)})
    return BookingResponse.model_validate(booking)


async def _confirm_booking(ctx: OrgContext, booking: Booking, *, event: str = "CONFIRMED") -> None:
    """Validate the selected version (or select one) and permanently pin it."""
    selected_rate = await select_rate_card_version(
        ctx.db,
        organisation_id=ctx.organisation_id,
        customer_id=booking.customer_id,
        service_code=booking.booking_type,
        effective_at=datetime.datetime.now(datetime.timezone.utc),
        requested_version_id=booking.rate_card_version_id,
    )
    if not selected_rate:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="No active paired rate card is available for this client and service. Create or activate one before confirming.",
        )
    booking.rate_card_version_id = selected_rate[1].id
    booking.status = BookingStatus.CONFIRMED
    append_booking_audit(booking, event, ctx.user_id)

    if booking.source == "AMENDMENT" and booking.parent_booking_id:
        original = (await ctx.db.execute(
            select(Booking).where(
                Booking.id == booking.parent_booking_id,
                Booking.service_provider_id == ctx.organisation_id,
            )
        )).scalars().first()
        if not original or original.status != BookingStatus.CONFIRMED:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The original booking is no longer available to supersede.",
            )
        has_duty = (await ctx.db.execute(
            select(Duty.id).where(Duty.booking_id == original.id).limit(1)
        )).scalar_one_or_none()
        if has_duty:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The original booking now has a duty and cannot be superseded. Use a finance adjustment after dispatch.",
            )
        original.status = BookingStatus.CANCELLED
        append_booking_audit(original, "SUPERSEDED_BY_AMENDMENT", ctx.user_id)
        record_audit(
            ctx.db,
            ctx.organisation_id,
            ctx.user_id,
            "BOOKING_SUPERSEDED_BY_AMENDMENT",
            "booking",
            original.id,
            {"booking_number": original.booking_number, "amendment_booking_id": str(booking.id)},
        )
    record_audit(
        ctx.db,
        ctx.organisation_id,
        ctx.user_id,
        f"BOOKING_{event}",
        "booking",
        booking.id,
        {
            "booking_number": booking.booking_number,
            "rate_card_version_id": str(booking.rate_card_version_id),
            "confirmed_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        },
    )


async def cancel_booking(ctx: OrgContext, booking_id: uuid.UUID, reason: Optional[str]) -> BookingResponse:
    booking = await _get(ctx, booking_id)
    if booking.status in (BookingStatus.COMPLETED, BookingStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot cancel booking with status '{booking.status.value}'.",
        )
    previous = booking.status
    booking.status = BookingStatus.CANCELLED
    append_booking_audit(booking, "CANCELLED", ctx.user_id)
    record_audit(ctx.db, ctx.organisation_id, ctx.user_id, "BOOKING_CANCELLED", "booking", booking.id,
                 {"booking_number": booking.booking_number, "previous_status": previous.value, "reason": reason})
    await ctx.db.commit()

    await ws_manager.broadcast_to_org(
        ctx.organisation_id,
        "booking.cancelled",
        {"booking_id": str(booking.id), "booking_number": booking.booking_number},
    )
    return BookingResponse.model_validate(booking)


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
    payload = {
        "booking_id": str(booking.id),
        "booking_number": booking.booking_number,
        "eway_bill_number": booking.eway_bill_number,
        "hours_left": round(hours_left, 1),
        "expired": hours_left <= 0,
    }
    await ws_manager.broadcast_to_org(ctx.organisation_id, "eway_bill.expiring", payload)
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
        pass


async def update_eway_bill(
    ctx: OrgContext,
    booking_id: uuid.UUID,
    eway_bill_number: str,
    valid_until: datetime.datetime,
) -> BookingResponse:
    booking = await _get(ctx, booking_id)
    cleaned = _validate_eway_bill_format(eway_bill_number)
    booking.eway_bill_number = cleaned
    booking.eway_bill_valid_until = valid_until
    append_booking_audit(booking, "EWAY_BILL_UPDATED", ctx.user_id)
    record_audit(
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
