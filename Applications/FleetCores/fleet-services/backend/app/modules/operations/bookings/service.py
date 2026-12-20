import datetime
import logging
import re
import secrets
import uuid
from typing import Any, Optional

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy import Text, and_, cast, func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.auth.dependencies import OrgContext
from app.core.audit import record_audit
from app.core.tenant_quotas import ensure_quota_capacity
from app.core.geocoding import geocoding_service
from app.core.time_engine import (
    DEFAULT_DUTY_DURATION,
    IST,
    TimeWindow,
    WindowIntervalIndex,
    assert_no_booking_vehicle_conflicts,
    assert_no_duty_conflicts,
    normalize_utc,
    parse_datetime,
    resolve_window,
)
from app.core.websocket import ws_manager
from app.modules.crm.clients.models import Client
from app.modules.fleet.drivers.models import Driver
from app.modules.fleet.vehicles.models import Vehicle
from app.modules.identity.organisations.models import Organisation
from app.modules.operations.access_scope import (
    booking_scope_clause,
    caller_has_any_permission,
    ensure_booking_access,
    ensure_operating_unit_access,
    ensure_staff_duty_permission,
    ensure_vehicle_access,
    resolve_operational_scope,
)
from app.modules.operations.booking_field_schemas.service import (
    resolve_effective_schema,
    validate_booking_custom_fields,
)
from app.modules.operations.bookings.models import Booking, BookingSequence
from app.modules.operations.bookings.services_catalog import OrganisationService
from app.modules.operations.operating_units.models import OperatingUnit
from app.modules.operations.duties.models import Duty
from app.modules.operations.duties.schemas import DutyStatus
from app.modules.operations.vehicle_driver_assignments.service import resolve_driver_for_vehicle
from app.modules.operations.bookings.schemas import (
    BookingBulkActionRequest,
    BookingBulkUpdateRequest,
    BookingBulkUpdateResponse,
    BookingBulkActionResponse,
    BookingBulkCreateResponse,
    BookingBulkItemError,
    BookingCreate,
    BookingResponse,
    BookingStatus,
    BookingStop,
    BookingUpdate,
)
from app.modules.finance.billing.selection import select_rate_card_version

IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
logger = logging.getLogger(__name__)
_UNSET_VEHICLE_TOKENS = {"", "NA", "N/A", "NONE", "NULL", "TBD", "-"}


def _norm_vehicle_reg(val: Any) -> str:
    return re.sub(r"[\s-]+", "", str(val or "").strip()).upper()


async def _preload_booking_vehicle_conflicts(
    db: AsyncSession,
    org_id: uuid.UUID,
    vehicle_ids: set[uuid.UUID],
    windows: list[TimeWindow],
) -> tuple[dict[uuid.UUID, WindowIntervalIndex], dict[uuid.UUID, WindowIntervalIndex]]:
    """Load existing duty/booking conflicts once and index their intervals by vehicle."""
    duty_indexes: dict[uuid.UUID, WindowIntervalIndex] = {}
    booking_indexes: dict[uuid.UUID, WindowIntervalIndex] = {}
    if not vehicle_ids or not windows:
        return duty_indexes, booking_indexes

    range_start = min(window.start for window in windows)
    range_end = None if any(window.end is None for window in windows) else max(
        window.end for window in windows if window.end is not None
    )
    batch_range = TimeWindow(start=range_start, end=range_end)

    duty_stmt = select(Duty).where(
        Duty.organisation_id == org_id,
        Duty.vehicle_id.in_(vehicle_ids),
        Duty.status.not_in([DutyStatus.CANCELLED, DutyStatus.DUTY_COMPLETED]),
        Duty.scheduled_end_time > range_start,
    )
    if range_end is not None:
        duty_stmt = duty_stmt.where(Duty.scheduled_start_time < range_end)
    duties = (await db.execute(duty_stmt)).scalars().all()
    for duty in duties:
        window = TimeWindow(start=duty.scheduled_start_time, end=duty.scheduled_end_time)
        duty_indexes.setdefault(duty.vehicle_id, WindowIntervalIndex()).add(
            f"Duty {duty.duty_number}", window
        )

    booking_end_may_overlap = or_(
        Booking.duty_end_time.is_(None),
        Booking.duty_end_time > range_start,
        and_(
            Booking.duty_end_time <= Booking.duty_start_time,
            Booking.duty_start_time > range_start - DEFAULT_DUTY_DURATION,
        ),
    )
    booking_stmt = select(Booking).where(
        Booking.service_provider_id == org_id,
        Booking.is_template.is_(False),
        Booking.status != BookingStatus.CANCELLED,
        Booking.default_vehicle_id.in_(vehicle_ids),
        Booking.duty_start_time.is_not(None),
        booking_end_may_overlap,
    )
    if range_end is not None:
        booking_stmt = booking_stmt.where(Booking.duty_start_time < range_end)
    bookings = (await db.execute(booking_stmt)).scalars().all()
    for booking in bookings:
        start = normalize_utc(booking.duty_start_time)
        if start is None:
            continue
        raw_end = normalize_utc(booking.duty_end_time)
        end = raw_end if raw_end and raw_end > start else start + DEFAULT_DUTY_DURATION
        window = TimeWindow(start=start, end=end)
        if not window.overlaps(batch_range):
            continue
        booking_indexes.setdefault(booking.default_vehicle_id, WindowIntervalIndex()).add(
            f"Booking {booking.booking_number}", window
        )
    return duty_indexes, booking_indexes


def _extract_booking_vehicle_reg(vehicle_requirements: Any) -> str:
    if not isinstance(vehicle_requirements, dict):
        return ""
    return str(vehicle_requirements.get("vehicle_registration_number") or "").strip()


async def _load_org_vehicles_maps(
    ctx: OrgContext,
) -> tuple[dict[uuid.UUID, Vehicle], dict[str, Vehicle]]:
    rows = list(
        (
            await ctx.db.execute(
                select(Vehicle).where(Vehicle.organisation_id == ctx.organisation_id)
            )
        )
        .scalars()
        .all()
    )
    by_id = {v.id: v for v in rows}
    by_reg = {
        _norm_vehicle_reg(getattr(v, "registration_number", None)): v
        for v in rows
        if _norm_vehicle_reg(getattr(v, "registration_number", None))
    }
    return by_id, by_reg


def _match_vehicle_id_from_vreq(
    vehicle_requirements: Any,
    vehicles_by_reg: dict[str, Vehicle],
) -> Optional[uuid.UUID]:
    norm = _norm_vehicle_reg(_extract_booking_vehicle_reg(vehicle_requirements))
    if not norm or norm in _UNSET_VEHICLE_TOKENS:
        return None
    matched = vehicles_by_reg.get(norm)
    return matched.id if matched else None


async def next_booking_numbers_batch(
    db: AsyncSession,
    service_provider_id: uuid.UUID,
    count: int,
) -> list[str]:
    """Atomically allocate `count` sequential booking numbers in a single DB query (IST year)."""
    if count <= 0:
        return []
    year = datetime.datetime.now(IST).year
    stmt = (
        pg_insert(BookingSequence)
        .values(service_provider_id=service_provider_id, year=year, last_seq=count)
        .on_conflict_do_update(
            index_elements=[BookingSequence.service_provider_id, BookingSequence.year],
            set_={"last_seq": BookingSequence.last_seq + count},
        )
        .returning(BookingSequence.last_seq)
    )
    end_seq = (await db.execute(stmt)).scalar_one()
    start_seq = end_seq - count + 1
    return [f"BK-{year}-{seq:06d}" for seq in range(start_seq, end_seq + 1)]


async def next_booking_number(db: AsyncSession, service_provider_id: uuid.UUID) -> str:
    """Atomically allocate one sequential per-provider, per-year booking number (IST year)."""
    return (await next_booking_numbers_batch(db, service_provider_id, 1))[0]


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
    duty_start_time: Optional[datetime.datetime],
    existing_pin: Optional[str] = None,
    existing_escort: Optional[bool] = None,
) -> tuple[Optional[str], bool]:
    """Return (boarding_pin, escort_required) defaults for PASSENGER bookings."""
    pin = existing_pin
    if not pin and service_type_value == "PASSENGER":
        pin = str(secrets.randbelow(9000) + 1000)
    escort = existing_escort
    if escort is None:
        if duty_start_time is None:
            escort = False
        else:
            aware_dt = duty_start_time if duty_start_time.tzinfo else duty_start_time.replace(tzinfo=datetime.timezone.utc)
            local_dt = aware_dt.astimezone(IST)
            escort = service_type_value == "PASSENGER" and (local_dt.hour >= 20 or local_dt.hour < 6)
    return pin, escort


_ROOT_LEGACY_ROUTE_KEYS = (
    "pickup_address",
    "pickup_lat",
    "pickup_lng",
    "drop_address",
    "drop_lat",
    "drop_lng",
    "name",
    "phone",
)
_ITEM_ROUTE_TEXT_FIELDS = ("pickup_address", "drop_address", "actual_pickup_time", "actual_drop_time")
_ITEM_ROUTE_COORD_FIELDS = ("pickup_lat", "pickup_lng", "drop_lat", "drop_lng")
_ROUTE_ODOMETER_FIELDS = ("start_odometer", "end_odometer")
_ITEM_ROUTE_NUM_FIELDS = (*_ITEM_ROUTE_COORD_FIELDS, *_ROUTE_ODOMETER_FIELDS)


def _coerce_float(val: Any) -> Optional[float]:
    if val in (None, ""):
        return None
    try:
        return float(val)
    except (TypeError, ValueError):
        return None


def _clean_route_item(raw_item: dict[str, Any], text_fields: tuple[str, ...]) -> dict[str, Any]:
    cleaned: dict[str, Any] = {
        k: v
        for k, v in raw_item.items()
        if k not in ("same_as_first", *text_fields, *_ITEM_ROUTE_NUM_FIELDS)
    }
    for field in text_fields:
        if raw_item.get(field) is not None:
            txt = str(raw_item[field]).strip()
            if txt:
                cleaned[field] = txt
    for num_field in _ITEM_ROUTE_NUM_FIELDS:
        num = _coerce_float(raw_item.get(num_field))
        if num is not None:
            cleaned[num_field] = num
    return cleaned


def extract_primary_route_summary(raw_ri: Any, service_type_value: Optional[str] = None) -> dict[str, Any]:
    """Read primary pickup/drop/contact summary from item-level arrays (`passengers[]` or `cargo_items[]`)."""
    ri = raw_ri if isinstance(raw_ri, dict) else {}
    pax = [p for p in (ri.get("passengers") or []) if isinstance(p, dict)]
    cargo = [c for c in (ri.get("cargo_items") or []) if isinstance(c, dict)]
    items = cargo if (service_type_value == "CARGO" and cargo) or (not pax and cargo) else pax
    first_item = items[0] if items else {}
    first_pax = pax[0] if pax else {}

    def pick(key: str, source: Optional[dict[str, Any]] = None) -> Any:
        item = source if source is not None else first_item
        val = item.get(key)
        return val if val not in (None, "") else ri.get(key)

    return {
        "pickup_address": pick("pickup_address"),
        "pickup_lat": _coerce_float(pick("pickup_lat")),
        "pickup_lng": _coerce_float(pick("pickup_lng")),
        "drop_address": pick("drop_address"),
        "drop_lat": _coerce_float(pick("drop_lat")),
        "drop_lng": _coerce_float(pick("drop_lng")),
        "name": first_pax.get("name") or ri.get("name") or ri.get("passenger_name"),
        "phone": first_pax.get("phone") or ri.get("phone") or ri.get("passenger_phone"),
    }


def _normalize_route_info(service_type_value: str, raw: dict[str, Any]) -> dict[str, Any]:
    """Normalize route_info cleanly into item-level passengers[] / cargo_items[] without root address/contact fields."""
    ri = dict(raw or {})
    ri.pop("shift", None)
    ri.pop("shift_label", None)
    legacy_root = {key: ri.pop(key, None) for key in _ROOT_LEGACY_ROUTE_KEYS}
    if ri.get("route_code") is not None:
        code = str(ri["route_code"]).strip()
        if code:
            ri["route_code"] = code
        else:
            ri.pop("route_code", None)
    for odo_key in _ROUTE_ODOMETER_FIELDS:
        odo_val = _coerce_float(ri.get(odo_key))
        if odo_val is not None:
            ri[odo_key] = odo_val
        else:
            ri.pop(odo_key, None)

    legacy_route_fields = ("pickup_address", "pickup_lat", "pickup_lng", "drop_address", "drop_lat", "drop_lng")

    if service_type_value == "PASSENGER":
        passengers = ri.get("passengers")
        pax_text_fields = ("name", "phone", "email", "employee_id", "gender", "boarding_pin", *_ITEM_ROUTE_TEXT_FIELDS)
        clean_pax: list[dict[str, Any]] = []
        if isinstance(passengers, list):
            for p in passengers:
                if not isinstance(p, dict):
                    continue
                cleaned = _clean_route_item(p, pax_text_fields)
                if any(
                    str(cleaned.get(k) or "").strip()
                    for k in ("name", "phone", "employee_id", "pickup_address", "drop_address")
                ):
                    clean_pax.append(cleaned)

        for idx, p in enumerate(clean_pax):
            for rf in legacy_route_fields:
                if p.get(rf) in (None, "") and legacy_root.get(rf) not in (None, ""):
                    val = _coerce_float(legacy_root[rf]) if rf in _ITEM_ROUTE_COORD_FIELDS else str(legacy_root[rf]).strip()
                    if val not in (None, ""):
                        p[rf] = val
            if idx == 0:
                if not p.get("name") and legacy_root.get("name"):
                    p["name"] = str(legacy_root["name"]).strip()
                if not p.get("phone") and legacy_root.get("phone"):
                    p["phone"] = str(legacy_root["phone"]).strip()

        had_passengers_list = isinstance(passengers, list) and bool(clean_pax)
        if not clean_pax and any(legacy_root.get(k) not in (None, "") for k in _ROOT_LEGACY_ROUTE_KEYS):
            raw_entry = {k: legacy_root[k] for k in _ROOT_LEGACY_ROUTE_KEYS if legacy_root.get(k) not in (None, "")}
            clean_pax = [_clean_route_item(raw_entry, pax_text_fields)]

        if clean_pax:
            ri["passengers"] = clean_pax
            if had_passengers_list or ri.get("count") in (None, "", 0):
                ri["count"] = len(clean_pax)
        else:
            ri.pop("passengers", None)
            if "count" not in ri:
                ri["count"] = 1
    elif service_type_value == "CARGO":
        cargo_items = ri.get("cargo_items")
        cargo_text_fields = ("material", "notes", *_ITEM_ROUTE_TEXT_FIELDS)
        clean_cargo: list[dict[str, Any]] = []
        if isinstance(cargo_items, list):
            for c in cargo_items:
                if not isinstance(c, dict):
                    continue
                cleaned = _clean_route_item(c, cargo_text_fields)
                for num_key in ("weight_kg", "quantity"):
                    num_val = _coerce_float(cleaned.get(num_key))
                    if num_val is not None:
                        cleaned[num_key] = num_val
                if str(cleaned.get("material") or "").strip() or any(
                    str(cleaned.get(k) or "").strip() for k in ("pickup_address", "drop_address")
                ):
                    clean_cargo.append(cleaned)

        for c in clean_cargo:
            for rf in legacy_route_fields:
                if c.get(rf) in (None, "") and legacy_root.get(rf) not in (None, ""):
                    val = _coerce_float(legacy_root[rf]) if rf in _ITEM_ROUTE_COORD_FIELDS else str(legacy_root[rf]).strip()
                    if val not in (None, ""):
                        c[rf] = val

        if not clean_cargo and (
            any(legacy_root.get(k) not in (None, "") for k in legacy_route_fields)
            or str(ri.get("material") or "").strip()
            or ri.get("weight_kg") not in (None, "")
        ):
            raw_item = {
                **({"material": str(ri["material"]).strip()} if str(ri.get("material") or "").strip() else {}),
                **({"weight_kg": _coerce_float(ri.get("weight_kg"))} if _coerce_float(ri.get("weight_kg")) is not None else {}),
                **{rf: legacy_root[rf] for rf in legacy_route_fields if legacy_root.get(rf) not in (None, "")},
            }
            clean_cargo = [_clean_route_item(raw_item, cargo_text_fields)]

        if clean_cargo:
            ri["cargo_items"] = clean_cargo
            total_weight = sum(float(c.get("weight_kg") or 0) for c in clean_cargo)
            if total_weight > 0:
                ri["weight_kg"] = total_weight
            materials = [str(c["material"]).strip() for c in clean_cargo if str(c.get("material") or "").strip()]
            if materials:
                ri["material"] = ", ".join(materials)
        else:
            ri.pop("cargo_items", None)
    return ri


async def ensure_customer(ctx: OrgContext, customer_id: uuid.UUID) -> None:
    res = await ctx.db.execute(
        select(Client.id).where(Client.id == customer_id, Client.organisation_id == ctx.organisation_id)
    )
    if not res.scalar():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Customer not found in organisation")


async def _resolve_service_operating_unit_id(
    db: AsyncSession,
    org_id: uuid.UUID,
    booking_type: str,
    customer_id: Optional[uuid.UUID] = None,
) -> Optional[uuid.UUID]:
    stmt = (
        select(OrganisationService.operating_unit_id)
        .where(
            OrganisationService.organisation_id == org_id,
            OrganisationService.code == booking_type,
        )
        .order_by(
            (OrganisationService.client_id == customer_id).desc() if customer_id else OrganisationService.client_id.is_(None).desc(),
            OrganisationService.client_id.is_(None).asc(),
        )
        .limit(1)
    )
    return (await db.execute(stmt)).scalar_one_or_none()


async def _get(ctx: OrgContext, booking_id: uuid.UUID, *, lock: bool = False) -> Booking:
    stmt = select(Booking).where(
        Booking.id == booking_id,
        Booking.service_provider_id == ctx.organisation_id,
        Booking.is_template.is_(False),
    )
    if lock:
        stmt = stmt.with_for_update()
    res = await ctx.db.execute(stmt)
    booking = res.scalars().first()
    if not booking:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found")
    await ensure_booking_access(ctx, ctx.db, booking)
    return booking


async def _auto_confirm_requested_bookings(ctx: OrgContext) -> bool:
    return bool((
        await ctx.db.execute(
            select(Organisation.auto_confirm_requested_bookings).where(Organisation.id == ctx.organisation_id)
        )
    ).scalar_one())


STANDARD_FIELD_LABELS = {
    "rate_card_version": "Rate-card version",
    "duty_start_time": "Duty start time",
    "duty_end_time": "Duty end time",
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
    for key in ("passengers", "cargo_items"):
        items = value.get(key)
        if isinstance(items, list):
            if any(
                isinstance(item, dict)
                and len(str(item.get("pickup_address") or "").strip()) >= 3
                and len(str(item.get("drop_address") or "").strip()) >= 3
                for item in items
            ):
                return True
    pickup = str(value.get("pickup_address") or "").strip()
    drop = str(value.get("drop_address") or "").strip()
    return len(pickup) >= 3 and len(drop) >= 3


_JSONB_PARENT_FIELD_KEY = {
    "route_info": "route_info",
    "vehicle_requirements": "vehicle_requirements",
    "driver_requirements": "driver_requirements",
    "stops": "intermediate_stops",
}


def _validate_jsonb_subfield_rule(
    standard_fields: dict[str, Any],
    values: dict[str, Any],
    path: str,
    rule: str,
) -> None:
    raw_parent, sub_path = path.split(".", 1)
    parent_col = raw_parent[:-2] if raw_parent.endswith("[]") else raw_parent
    parent_key = _JSONB_PARENT_FIELD_KEY.get(parent_col)
    if not parent_key or standard_fields.get(parent_key) == "HIDDEN":
        return

    parent_val = values.get(parent_key)
    if parent_val is None and parent_col != parent_key:
        parent_val = values.get(parent_col)
    if raw_parent.endswith("[]"):
        items = [item for item in (parent_val or []) if isinstance(item, dict)] if isinstance(parent_val, list) else []
        extracted = [item.get(sub_path) for item in items]
        if rule == "HIDDEN" and any(_has_booking_field_value(v) for v in extracted):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"{path} is not enabled for this service.",
            )
        if rule == "REQUIRED" and items and any(not _has_booking_field_value(v) for v in extracted):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"{path} is required for this service.",
            )
        return

    if not isinstance(parent_val, dict):
        parent_val = {}

    if "[]." in sub_path:
        arr_key, item_key = sub_path.split("[].", 1)
        if arr_key not in parent_val:
            return
        items = [item for item in (parent_val.get(arr_key) or []) if isinstance(item, dict)]
        extracted = [item.get(item_key) for item in items]
        if rule == "HIDDEN" and any(_has_booking_field_value(v) for v in extracted):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"{path} is not enabled for this service.",
            )
        if rule == "REQUIRED" and (not items or any(not _has_booking_field_value(v) for v in extracted)):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"{path} is required for this service.",
            )
        return

    val = parent_val.get(sub_path)
    has_val = _has_booking_field_value(val)
    if rule == "HIDDEN" and has_val:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"{path} is not enabled for this service.",
        )
    if rule == "REQUIRED" and not has_val:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"{path} is required for this service.",
        )


def validate_booking_standard_fields(resolved_schema: Any, values: dict[str, Any]) -> None:
    """Apply a service's built-in field rules to every booking entry path."""
    standard_fields = resolved_schema.standard_fields or {}
    for field, rule in standard_fields.items():
        if "." in field:
            _validate_jsonb_subfield_rule(standard_fields, values, field, rule)
            continue
        if field not in values:
            continue
        if field == "rate_card_version" and rule == "HIDDEN":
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


def _standard_field_validation_payload(
    *,
    rate_card_version_id: Optional[uuid.UUID],
    duty_start_time: Optional[datetime.datetime],
    duty_end_time: Optional[datetime.datetime],
    route_info: dict[str, Any],
    stops: list[Any],
    vehicle_requirements: dict[str, Any],
    driver_requirements: dict[str, Any],
    operational_instructions: Optional[str],
    eway_bill_number: Optional[str],
    eway_bill_valid_until: Optional[datetime.datetime],
    escort_required: Optional[bool],
    escort_guard_name: Optional[str],
    boarding_pin: Optional[str],
    source: str,
) -> tuple[dict[str, Any], dict[str, Any]]:
    standard_values = {
        "rate_card_version": rate_card_version_id,
        "duty_start_time": duty_start_time,
        "duty_end_time": duty_end_time,
        "route_info": route_info,
        "intermediate_stops": stops,
        "vehicle_requirements": vehicle_requirements,
        "driver_requirements": driver_requirements,
        "operational_instructions": operational_instructions,
        "eway_bill_number": eway_bill_number,
        "eway_bill_valid_until": eway_bill_valid_until,
        "escort_required": escort_required,
        "escort_guard_name": escort_guard_name,
        "boarding_pin": boarding_pin,
    }
    master_values = {
        "route_info": route_info,
        "vehicle_requirements": vehicle_requirements,
        "driver_requirements": driver_requirements,
        "operational_instructions": operational_instructions,
        "eway_bill_number": eway_bill_number,
        "escort_guard_name": escort_guard_name,
        "boarding_pin": boarding_pin,
        "source": source,
    }
    return standard_values, master_values


async def _geocode_route_items(ri: dict[str, Any]) -> None:
    for array_key in ("passengers", "cargo_items"):
        for item in ri.get(array_key) or []:
            if not isinstance(item, dict):
                continue
            p_addr = str(item.get("pickup_address") or "").strip()
            if p_addr and (item.get("pickup_lat") is None or item.get("pickup_lng") is None):
                p_geo = await geocoding_service.geocode(p_addr)
                if p_geo:
                    item["pickup_lat"], item["pickup_lng"] = p_geo.latitude, p_geo.longitude
            d_addr = str(item.get("drop_address") or "").strip()
            if d_addr and (item.get("drop_lat") is None or item.get("drop_lng") is None):
                d_geo = await geocoding_service.geocode(d_addr)
                if d_geo:
                    item["drop_lat"], item["drop_lng"] = d_geo.latitude, d_geo.longitude


async def create_booking(
    ctx: OrgContext,
    req: BookingCreate,
    *,
    parent_booking_id: uuid.UUID | None = None,
    audit_event: str = "CREATED",
) -> BookingResponse:
    scope = await resolve_operational_scope(ctx, ctx.db)
    customer_id = req.customer_id
    if scope.client_id and customer_id != scope.client_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Clients may only create bookings for their own client account.",
        )
    await ensure_customer(ctx, customer_id)

    effective_ou_id = req.operating_unit_id or await _resolve_service_operating_unit_id(
        ctx.db, ctx.organisation_id, req.booking_type, customer_id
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

    if req.status not in (BookingStatus.DRAFT, BookingStatus.REQUESTED):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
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
            customer_id=customer_id,
            service_code=req.booking_type,
            effective_at=datetime.datetime.now(datetime.timezone.utc),
            requested_version_id=req.rate_card_version_id,
        )
    resolved_schema = await resolve_effective_schema(
        ctx.db, ctx.organisation_id, customer_id=customer_id, service_code=req.booking_type
    )
    validated_custom = validate_booking_custom_fields(resolved_schema, req.custom_fields)

    ri = _normalize_route_info(req.service_type.value, req.route_info)
    standard_values, master_values = _standard_field_validation_payload(
        rate_card_version_id=req.rate_card_version_id,
        duty_start_time=req.duty_start_time,
        duty_end_time=req.duty_end_time,
        route_info=ri,
        stops=req.stops,
        vehicle_requirements=req.vehicle_requirements,
        driver_requirements=req.driver_requirements,
        operational_instructions=req.operational_instructions,
        eway_bill_number=req.eway_bill_number,
        eway_bill_valid_until=req.eway_bill_valid_until,
        escort_required=req.escort_required,
        escort_guard_name=req.escort_guard_name,
        boarding_pin=req.boarding_pin,
        source=req.source,
    )
    validate_booking_standard_fields(resolved_schema, standard_values)
    from app.modules.operations.booking_field_schemas.master_sheet import validate_master_db_column_rules
    await validate_master_db_column_rules(ctx.db, ctx.organisation_id, master_values, category=req.service_type.value)
    await _geocode_route_items(ri)

    data = req.model_dump(exclude={"status"})
    data["duty_start_time"] = normalize_utc(data.get("duty_start_time"))
    data["duty_end_time"] = normalize_utc(data.get("duty_end_time"))
    if data["duty_start_time"] is not None and data["duty_end_time"] is not None:
        resolve_window(
            data["duty_start_time"],
            data["duty_end_time"],
            fill_default_end_if_missing=False,
            label="booking schedule",
        )
    data["customer_id"] = customer_id
    data["operating_unit_id"] = effective_ou_id
    if selected_rate:
        data["rate_card_version_id"] = selected_rate[1].id
    pin, escort = passenger_safety_defaults(
        req.service_type.value,
        req.duty_start_time,
        existing_pin=data.get("boarding_pin"),
        existing_escort=data.get("escort_required"),
    )
    data["boarding_pin"] = pin
    data["escort_required"] = escort
    data["route_info"] = ri
    data["schema_name"] = req.schema_name or resolved_schema.schema_name
    if not data.get("default_vehicle_id"):
        _raw_reg = _extract_booking_vehicle_reg(req.vehicle_requirements)
        _norm_reg = _norm_vehicle_reg(_raw_reg)
        if _norm_reg and _norm_reg not in _UNSET_VEHICLE_TOKENS:
            _, _veh_by_reg = await _load_org_vehicles_maps(ctx)
            _matched_veh = _veh_by_reg.get(_norm_reg)
            if _matched_veh:
                await ensure_vehicle_access(ctx, ctx.db, _matched_veh, scope=scope)
                data["default_vehicle_id"] = _matched_veh.id
    elif data.get("default_vehicle_id"):
        _veh_by_id, _ = await _load_org_vehicles_maps(ctx)
        _matched_veh = _veh_by_id.get(data["default_vehicle_id"])
        if not _matched_veh:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vehicle not found")
        await ensure_vehicle_access(ctx, ctx.db, _matched_veh, scope=scope)
    if data.get("default_vehicle_id") and data.get("duty_start_time") is not None:
        _booking_win = resolve_window(
            data["duty_start_time"],
            data.get("duty_end_time"),
            label="booking schedule",
        )
        await assert_no_booking_vehicle_conflicts(
            ctx.db,
            ctx.organisation_id,
            vehicle_id=data["default_vehicle_id"],
            window=_booking_win,
            exclude_booking_ids=[parent_booking_id] if parent_booking_id else (),
        )
    data["custom_fields"] = validated_custom
    from app.modules.operations.booking_field_schemas.master_sheet import apply_master_sheet_calculations
    data["custom_fields"] = await apply_master_sheet_calculations(
        ctx.db, ctx.organisation_id, req.service_type.value, data
    )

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
    auto_duties: list[Duty] = []
    if (
        booking.status == BookingStatus.REQUESTED
        and caller_has_any_permission(ctx, "operations.bookings.confirm")
        and await _auto_confirm_requested_bookings(ctx)
    ):
        await _confirm_booking(ctx, booking, event="AUTO_CONFIRMED")
        if caller_has_any_permission(ctx, "operations.duties.create", "operations.dispatch.assign"):
            auto_duties = await _auto_create_duty_on_confirm(ctx, booking)
    record_audit(
        ctx.db, ctx.organisation_id, ctx.user_id,
        "BOOKING_AMENDMENT_CREATED" if parent_booking_id else "BOOKING_CREATED",
        "booking", booking.id,
        {
            "booking_number": booking.booking_number,
            "customer_id": str(customer_id) if customer_id else None,
            "operating_unit_id": str(effective_ou_id) if effective_ou_id else None,
            "status": booking.status.value,
            **({"rate_card_version_id": str(booking.rate_card_version_id)} if booking.rate_card_version_id else {}),
            **({"parent_booking_id": str(parent_booking_id)} if parent_booking_id else {}),
        },
    )
    await ctx.db.commit()

    await ws_manager.broadcast_to_org(
        ctx.organisation_id,
        "booking.created",
        {
            "booking_id": str(booking.id),
            "booking_number": booking.booking_number,
            "customer_id": str(customer_id) if customer_id else None,
        },
    )
    if auto_duties:
        await ws_manager.broadcast_to_org(ctx.organisation_id, "duty.created", {"duty_id": str(auto_duties[0].id)})
    return BookingResponse.model_validate(booking)


async def create_amendment(ctx: OrgContext, booking_id: uuid.UUID, req: BookingCreate) -> BookingResponse:
    """Create a fresh draft revision without altering the confirmed original."""
    original = await _get(ctx, booking_id, lock=True)
    if original.status != BookingStatus.CONFIRMED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only a confirmed booking can be amended.",
        )
    if req.customer_id != original.customer_id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Amendment customer_id must match the original booking.",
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


def _merge_booking_edit_patch(existing: Any, patch: Any) -> Any:
    if isinstance(existing, dict) and isinstance(patch, dict):
        merged = dict(existing)
        for key, value in patch.items():
            merged[key] = _merge_booking_edit_patch(existing.get(key), value) if key in existing else value
        return merged
    if isinstance(existing, list) and isinstance(patch, list):
        merged = list(existing)
        for index, value in enumerate(patch):
            if index < len(merged):
                merged[index] = _merge_booking_edit_patch(merged[index], value)
            else:
                merged.append(value)
        return merged
    return patch


async def update_booking(ctx: OrgContext, booking_id: uuid.UUID, req: BookingUpdate) -> BookingResponse:
    booking = await _get(ctx, booking_id, lock=True)
    data = req.model_dump(exclude_unset=True)
    if "status" in data:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Use the booking submit, confirm, or cancel action to change status.",
        )
    if booking.status in (BookingStatus.COMPLETED, BookingStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot edit booking in status '{booking.status.value}'.",
        )
    if booking.status not in (BookingStatus.DRAFT, BookingStatus.REQUESTED) and set(data) - {"escort_guard_name"}:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Confirmed booking pricing inputs are locked. Create an amendment instead of editing this booking.",
        )
    booking_type = booking.booking_type.value if hasattr(booking.booking_type, "value") else str(booking.booking_type)
    scope = await resolve_operational_scope(ctx, ctx.db)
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
    if "rate_card_version_id" in data and data["rate_card_version_id"] is not None:
        await select_rate_card_version(
            ctx.db,
            organisation_id=ctx.organisation_id,
            customer_id=booking.customer_id,
            service_code=booking_type,
            effective_at=datetime.datetime.now(datetime.timezone.utc),
            requested_version_id=data["rate_card_version_id"],
        )
    resolved_schema = None
    if booking.status in (BookingStatus.DRAFT, BookingStatus.REQUESTED):
        resolved_schema = await resolve_effective_schema(
            ctx.db, ctx.organisation_id, customer_id=booking.customer_id, service_code=booking_type
        )
    if "route_info" in data and data["route_info"] is not None:
        merged_route = _merge_booking_edit_patch(
            booking.route_info if isinstance(booking.route_info, dict) else {}, data["route_info"]
        )
        normalized_route = _normalize_route_info(booking.service_type.value, merged_route)
        await _geocode_route_items(normalized_route)
        data["route_info"] = normalized_route
    for json_key in ("vehicle_requirements", "driver_requirements"):
        if json_key in data and data[json_key] is not None:
            current = getattr(booking, json_key, None)
            data[json_key] = _merge_booking_edit_patch(current if isinstance(current, dict) else {}, data[json_key])
    if "stops" in data and data["stops"] is not None:
        merged_stops = _merge_booking_edit_patch(booking.stops if isinstance(booking.stops, list) else [], data["stops"])
        data["stops"] = [BookingStop.model_validate(stop).model_dump(mode="json") for stop in merged_stops]
    if "custom_fields" in data and data["custom_fields"] is not None:
        merged_custom = _merge_booking_edit_patch(
            booking.custom_fields if isinstance(booking.custom_fields, dict) else {}, data["custom_fields"]
        )
        if resolved_schema is None:
            resolved_schema = await resolve_effective_schema(
                ctx.db, ctx.organisation_id, customer_id=booking.customer_id, service_code=booking_type
            )
        data["custom_fields"] = validate_booking_custom_fields(resolved_schema, merged_custom)
    for ts_key in ("duty_start_time", "duty_end_time", "eway_bill_valid_until"):
        if ts_key in data:
            data[ts_key] = normalize_utc(data[ts_key])
    if (
        "duty_start_time" in data
        and data["duty_start_time"] is not None
        and "escort_required" not in data
        and getattr(booking.service_type, "value", booking.service_type) == "PASSENGER"
    ):
        ist_hour = data["duty_start_time"].astimezone(IST).hour
        if ist_hour >= 20 or ist_hour < 6:
            data["escort_required"] = True
    for k, v in data.items():
        setattr(booking, k, v)
    if "vehicle_requirements" in data:
        raw_reg = _extract_booking_vehicle_reg(booking.vehicle_requirements)
        norm_reg = _norm_vehicle_reg(raw_reg)
        if norm_reg and norm_reg not in _UNSET_VEHICLE_TOKENS:
            _, veh_by_reg = await _load_org_vehicles_maps(ctx)
            matched_veh = veh_by_reg.get(norm_reg)
            if matched_veh:
                await ensure_vehicle_access(ctx, ctx.db, matched_veh)
                booking.default_vehicle_id = matched_veh.id
            else:
                booking.default_vehicle_id = None
        else:
            booking.default_vehicle_id = None
    if resolved_schema is not None:
        standard_values, master_values = _standard_field_validation_payload(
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
        from app.modules.operations.booking_field_schemas.master_sheet import validate_master_db_column_rules
        await validate_master_db_column_rules(ctx.db, ctx.organisation_id, master_values, category=booking.service_type.value)
    if booking.duty_start_time is not None and booking.duty_end_time is not None:
        resolve_window(
            booking.duty_start_time,
            booking.duty_end_time,
            fill_default_end_if_missing=False,
            label="booking schedule",
        )
    if getattr(booking, "default_vehicle_id", None) and booking.duty_start_time is not None:
        _upd_win = resolve_window(
            booking.duty_start_time,
            booking.duty_end_time,
            label="booking schedule",
        )
        await assert_no_booking_vehicle_conflicts(
            ctx.db,
            ctx.organisation_id,
            vehicle_id=booking.default_vehicle_id,
            window=_upd_win,
            exclude_booking_ids=[booking.id, booking.parent_booking_id],
        )
    from app.modules.operations.booking_field_schemas.master_sheet import apply_master_sheet_calculations
    booking_calc_payload = {
        "duty_start_time": booking.duty_start_time,
        "duty_end_time": booking.duty_end_time,
        "route_info": booking.route_info if isinstance(booking.route_info, dict) else {},
        "vehicle_requirements": booking.vehicle_requirements if isinstance(booking.vehicle_requirements, dict) else {},
        "driver_requirements": booking.driver_requirements if isinstance(booking.driver_requirements, dict) else {},
        "custom_fields": booking.custom_fields if isinstance(booking.custom_fields, dict) else {},
    }
    booking.custom_fields = await apply_master_sheet_calculations(
        ctx.db, ctx.organisation_id, booking.service_type.value, booking_calc_payload
    )
    if hasattr(booking, "_sa_instance_state"):
        for _json_col in ("custom_fields", "route_info", "vehicle_requirements", "driver_requirements"):
            flag_modified(booking, _json_col)
    append_booking_audit(booking, "UPDATED", ctx.user_id)
    record_audit(
        ctx.db, ctx.organisation_id, ctx.user_id, "BOOKING_UPDATED", "booking", booking.id,
        {"booking_number": booking.booking_number, "fields": list(data.keys())},
    )
    await ctx.db.commit()
    await ctx.db.refresh(booking)
    await ws_manager.broadcast_to_org(ctx.organisation_id, "booking.updated", {"booking_id": str(booking.id)})
    return BookingResponse.model_validate(booking)


async def bulk_update_bookings(ctx: OrgContext, req: BookingBulkUpdateRequest) -> BookingBulkUpdateResponse:
    updated_ids: list[uuid.UUID] = []
    skipped_reasons: list[str] = []
    seen: set[uuid.UUID] = set()
    for item in req.items:
        booking_id = item.booking_id
        if booking_id in seen:
            skipped_reasons.append(f"{booking_id}: duplicate booking row")
            continue
        seen.add(booking_id)
        if not item.updates.model_dump(exclude_unset=True):
            skipped_reasons.append(f"{booking_id}: no editable values supplied")
            continue
        try:
            await update_booking(ctx, booking_id, item.updates)
            updated_ids.append(booking_id)
        except HTTPException as exc:
            await ctx.db.rollback()
            skipped_reasons.append(f"{booking_id}: {exc.detail}")
        except ValidationError as exc:
            await ctx.db.rollback()
            msg = "; ".join(f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in exc.errors())
            skipped_reasons.append(f"{booking_id}: {msg}")
    return BookingBulkUpdateResponse(
        updated_count=len(updated_ids),
        skipped_count=len(skipped_reasons),
        booking_ids=updated_ids,
        skipped_reasons=skipped_reasons,
    )


def _parse_bulk_datetime(val: Any) -> datetime.datetime:
    dt = parse_datetime(val, label="duty_start_time", default_tz=IST, required=True, preserve_tz=True)
    assert dt is not None
    return dt


def _coerce_bulk_bool(val: Any) -> Optional[bool]:
    if val is None or isinstance(val, bool):
        return val
    s = str(val).strip().lower()
    if s in ("true", "1", "yes", "y"):
        return True
    if s in ("false", "0", "no", "n"):
        return False
    return None


def _coerce_bulk_num(val: Any) -> Any:
    if isinstance(val, (int, float)):
        return val
    s = str(val).strip()
    if not s:
        return None
    try:
        return int(s) if "." not in s else float(s)
    except ValueError:
        return val


def _extract_bulk_row_fields(cleaned: dict[str, Any], svc_type: str) -> dict[str, Any]:
    """Assemble route_info, vehicle/driver requirements, stops, and custom_fields from flat or dot-path bulk inputs."""
    ri = dict(cleaned.get("route_info") or {}) if isinstance(cleaned.get("route_info"), dict) else {}
    v_req = dict(cleaned.get("vehicle_requirements") or {}) if isinstance(cleaned.get("vehicle_requirements"), dict) else {}
    d_req = dict(cleaned.get("driver_requirements") or {}) if isinstance(cleaned.get("driver_requirements"), dict) else {}
    stops_list = list(cleaned.get("stops") or []) if isinstance(cleaned.get("stops"), list) else []
    stop_obj: dict[str, Any] = {}
    pax_item: dict[str, Any] = {}
    cargo_item: dict[str, Any] = {}
    custom_fields = dict(cleaned.get("custom_fields") or {}) if isinstance(cleaned.get("custom_fields"), dict) else {}

    bool_subkeys = {"ac_required", "uniform_required", "badge_required"}
    num_subkeys = {"min_capacity", "start_odometer", "end_odometer", "pickup_lat", "pickup_lng", "drop_lat", "drop_lng", "weight_kg", "quantity"}

    for key, val in cleaned.items():
        if key.startswith("route_info.passengers[]."):
            sub = key.split("[].", 1)[1]
            pax_item[sub] = _coerce_bulk_num(val) if sub in num_subkeys else val
        elif key.startswith("route_info.cargo_items[]."):
            sub = key.split("[].", 1)[1]
            cargo_item[sub] = _coerce_bulk_num(val) if sub in num_subkeys else val
        elif key.startswith("route_info."):
            sub = key.split(".", 1)[1]
            ri[sub] = _coerce_bulk_num(val) if sub in num_subkeys else val
        elif key.startswith("vehicle_requirements."):
            sub = key.split(".", 1)[1]
            if sub in bool_subkeys:
                b = _coerce_bulk_bool(val)
                if b is not None:
                    v_req[sub] = b
            elif sub in num_subkeys:
                v_req[sub] = _coerce_bulk_num(val)
            else:
                v_req[sub] = val
        elif key.startswith("driver_requirements."):
            sub = key.split(".", 1)[1]
            if sub in bool_subkeys:
                b = _coerce_bulk_bool(val)
                if b is not None:
                    d_req[sub] = b
            else:
                d_req[sub] = val
        elif key.startswith("stops[]."):
            sub = key.split("[].", 1)[1]
            stop_obj[sub] = val
        elif key.startswith("custom_fields."):
            custom_fields[key.split(".", 1)[1]] = val

    pickup_addr = str(cleaned["pickup_address"]).strip() if cleaned.get("pickup_address") else None
    drop_addr = str(cleaned["drop_address"]).strip() if cleaned.get("drop_address") else None
    if svc_type == "PASSENGER":
        if cleaned.get("passenger_name"):
            pax_item.setdefault("name", str(cleaned["passenger_name"]))
        if cleaned.get("passenger_phone"):
            pax_item.setdefault("phone", str(cleaned["passenger_phone"]))
        if pickup_addr:
            pax_item.setdefault("pickup_address", pickup_addr)
        if drop_addr:
            pax_item.setdefault("drop_address", drop_addr)
        if pax_item and not ri.get("passengers"):
            ri["passengers"] = [pax_item]
        if cleaned.get("passenger_count") is not None:
            try:
                ri["count"] = int(cleaned["passenger_count"])
            except (TypeError, ValueError):
                pass
    elif svc_type == "CARGO":
        if cleaned.get("cargo_material"):
            cargo_item.setdefault("material", str(cleaned["cargo_material"]))
        if cleaned.get("cargo_weight_kg") is not None:
            try:
                cargo_item.setdefault("weight_kg", float(cleaned["cargo_weight_kg"]))
            except (TypeError, ValueError):
                pass
        if pickup_addr:
            cargo_item.setdefault("pickup_address", pickup_addr)
        if drop_addr:
            cargo_item.setdefault("drop_address", drop_addr)
        if cargo_item and not ri.get("cargo_items"):
            ri["cargo_items"] = [cargo_item]

    if stop_obj and not stops_list:
        stop_obj.setdefault("seq", 1)
        stop_obj.setdefault("stop_type", "PICKUP")
        stops_list = [stop_obj]

    return {
        "route_info": ri,
        "vehicle_requirements": v_req,
        "driver_requirements": d_req,
        "stops": stops_list,
        "custom_fields": custom_fields,
    }


_PASSENGER_ITEM_BULK_KEYS = {"passenger_name", "passenger_phone", "pickup_address", "drop_address", "cargo_material", "cargo_weight_kg"}


_GROUP_IDENTITY_KEYS = frozenset({
    "customer_id",
    "client_code",
    "client_zolexora_id",
    "booking_type",
    "service_type",
    "rate_card_version_id",
})


def _merge_distinct_csv_text(existing: Any, incoming: Any) -> Any:
    if isinstance(existing, str) and isinstance(incoming, str):
        prev_clean = existing.strip()
        next_clean = incoming.strip()
        if not prev_clean:
            return next_clean
        if not next_clean:
            return prev_clean
        seen = {part.strip().casefold() for part in prev_clean.split(",") if part.strip()}
        if next_clean.casefold() in seen:
            return prev_clean
        return f"{prev_clean}, {next_clean}"
    return existing


def _prepare_bulk_items(items: list[dict[str, Any]]) -> list[tuple[int, Optional[str], dict[str, Any], Optional[str]]]:
    """Expand ungrouped rows and merge rows sharing a non-empty booking_group/trip_ref into one booking."""
    prepared: list[tuple[int, Optional[str], dict[str, Any], Optional[str]]] = []
    grouped: dict[str, dict[str, Any]] = {}
    order: list[tuple[str, Any]] = []

    for idx, raw in enumerate(items, start=1):
        cleaned = {
            k: (v.strip() if isinstance(v, str) else v)
            for k, v in raw.items()
            if v is not None and not (isinstance(v, str) and v.strip() == "")
        }
        group_id = str(cleaned.get("booking_group") or cleaned.get("trip_ref") or "").strip()
        if not group_id:
            prepared_entry = ("single", (idx, None, cleaned, None))
            order.append(prepared_entry)
            continue

        if group_id not in grouped:
            grouped[group_id] = {
                "first_idx": idx,
                "entries": [],
            }
            order.append(("group", group_id))
        grouped[group_id]["entries"].append((idx, cleaned))

    def _merge_nested_dict(target: dict[str, Any], incoming: dict[str, Any], *, join_diffs: bool = False) -> None:
        for k, v in incoming.items():
            if k not in target:
                target[k] = v
            elif join_diffs:
                target[k] = _merge_distinct_csv_text(target[k], v)

    for kind, token in order:
        if kind == "single":
            prepared.append(token)
            continue
        group_id = str(token)
        entries = grouped[group_id]["entries"]
        first_idx = grouped[group_id]["first_idx"]
        if len(entries) == 1:
            row_idx, single_cleaned = entries[0]
            prepared.append((row_idx, group_id, single_cleaned, None))
            continue

        merged: dict[str, Any] = {}
        merged_ri: dict[str, Any] = {}
        merged_v_req: dict[str, Any] = {}
        merged_d_req: dict[str, Any] = {}
        merged_custom: dict[str, Any] = {}
        merged_passengers: list[dict[str, Any]] = []
        merged_cargo: list[dict[str, Any]] = []
        merged_stops: list[dict[str, Any]] = []
        conflict_err: Optional[str] = None

        explicit_group_svc_types = {
            str(entry["service_type"]).strip().upper()
            for _, entry in entries
            if entry.get("service_type")
        }
        group_svc_type = (
            next(iter(explicit_group_svc_types))
            if len(explicit_group_svc_types) == 1
            else "PASSENGER"
        )
        for row_idx, entry in entries:
            if len(explicit_group_svc_types) > 1:
                conflict_err = f"Booking group '{group_id}' (row {row_idx}) has conflicting 'service_type'"
                break
            svc_type = str(entry.get("service_type") or group_svc_type).upper()
            extracted = _extract_bulk_row_fields(entry, svc_type)
            entry_ri = dict(extracted["route_info"])
            pax_list = entry_ri.pop("passengers", None)
            cargo_list = entry_ri.pop("cargo_items", None)
            entry_ri.pop("count", None)
            if isinstance(pax_list, list):
                merged_passengers.extend(p for p in pax_list if isinstance(p, dict))
            if isinstance(cargo_list, list):
                merged_cargo.extend(c for c in cargo_list if isinstance(c, dict))
            for stop in extracted["stops"]:
                if isinstance(stop, dict):
                    stop_copy = dict(stop)
                    stop_copy["seq"] = len(merged_stops) + 1
                    merged_stops.append(stop_copy)

            _merge_nested_dict(merged_ri, entry_ri)
            _merge_nested_dict(merged_v_req, extracted["vehicle_requirements"])
            _merge_nested_dict(merged_d_req, extracted["driver_requirements"])
            _merge_nested_dict(merged_custom, extracted["custom_fields"], join_diffs=True)

            for key, val in entry.items():
                if (
                    key in ("booking_group", "trip_ref", "route_info", "vehicle_requirements", "driver_requirements", "stops", "custom_fields", "passenger_count")
                    or key in _PASSENGER_ITEM_BULK_KEYS
                    or key.startswith(("route_info.", "vehicle_requirements.", "driver_requirements.", "stops[].", "custom_fields."))
                ):
                    continue
                if key in _GROUP_IDENTITY_KEYS and key in merged and merged[key] != val:
                    conflict_err = f"Booking group '{group_id}' (row {row_idx}) has conflicting '{key}'"
                    break
                if key == "escort_required":
                    prev_b = _coerce_bulk_bool(merged.get(key))
                    next_b = _coerce_bulk_bool(val)
                    merged[key] = bool(prev_b) or bool(next_b)
                elif key not in merged:
                    merged[key] = val
            if conflict_err:
                break

        if not conflict_err:
            if merged_passengers:
                merged_ri["passengers"] = merged_passengers
                merged_ri["count"] = len(merged_passengers)
            if merged_cargo:
                merged_ri["cargo_items"] = merged_cargo
            merged["route_info"] = merged_ri
            merged["vehicle_requirements"] = merged_v_req
            merged["driver_requirements"] = merged_d_req
            merged["stops"] = merged_stops
            merged["custom_fields"] = merged_custom
        prepared.append((first_idx, group_id, merged, conflict_err))

    return prepared


def _format_bulk_rejection_detail(errors: list[BookingBulkItemError]) -> str:
    summary = f"CSV upload rejected: {len(errors)} invalid booking row(s) found. No bookings were imported."
    details = [
        f"• Row {e.row}{f' ({e.reference})' if e.reference else ''}: {e.error}"
        for e in errors[:25]
    ]
    if len(errors) > 25:
        details.append(f"• ...and {len(errors) - 25} more error(s).")
    return "\n".join([summary, *details])


async def bulk_create_bookings(
    ctx: OrgContext,
    items: list[dict[str, Any]],
) -> BookingBulkCreateResponse:
    from app.modules.operations.booking_field_schemas.master_sheet import (
        _get_master_sheet_row,
        _normalize_category,
        apply_master_sheet_calculations_from_sheet,
        get_master_sheet,
        validate_master_db_column_rules_from_row,
    )

    clients_rows = (
        await ctx.db.execute(
            select(Client.id, Client.client_code, Client.zolexora_id).where(
                Client.organisation_id == ctx.organisation_id,
            )
        )
    ).all()

    valid_client_ids = {r.id for r in clients_rows}
    by_code: dict[str, uuid.UUID] = {r.client_code.strip().upper(): r.id for r in clients_rows if r.client_code}
    by_zolexora_id: dict[str, uuid.UUID] = {
        (r.zolexora_id.strip().lower() if "@" in r.zolexora_id else r.zolexora_id.strip().upper()): r.id
        for r in clients_rows
        if r.zolexora_id
    }

    scope = await resolve_operational_scope(ctx, ctx.db)
    svc_rows = (
        await ctx.db.execute(
            select(OrganisationService.code, OrganisationService.client_id, OrganisationService.operating_unit_id).where(
                OrganisationService.organisation_id == ctx.organisation_id,
            )
        )
    ).all()
    svc_ou_by_key: dict[tuple[str, Optional[uuid.UUID]], Optional[uuid.UUID]] = {
        (r.code, r.client_id): r.operating_unit_id for r in svc_rows
    }

    validated_entries: list[tuple[int, Optional[str], dict[str, Any], Any]] = []
    errors: list[BookingBulkItemError] = []
    schema_cache: dict[tuple[Optional[uuid.UUID], str], Any] = {}
    rate_cache: dict[tuple[uuid.UUID, str, uuid.UUID], Any] = {}
    master_row_cache: dict[str, Any] = {}
    master_sheet_cache: dict[str, Any] = {}

    for idx, group_ref, cleaned, pre_error in _prepare_bulk_items(items):
        public_id_raw = str(cleaned.get("client_zolexora_id") or "").strip()
        public_id = public_id_raw.lower() if "@" in public_id_raw else public_id_raw.upper()
        code_raw = str(cleaned.get("client_code") or "").strip().upper()
        ref = group_ref or public_id or code_raw or (str(cleaned.get("pickup_address") or "").strip() or None)
        if pre_error:
            errors.append(BookingBulkItemError(row=idx, reference=ref, error=pre_error))
            continue

        resolved_cid: Optional[uuid.UUID] = None
        if cleaned.get("customer_id"):
            try:
                candidate_cid = uuid.UUID(str(cleaned["customer_id"]))
                if candidate_cid in valid_client_ids:
                    resolved_cid = candidate_cid
            except ValueError:
                resolved_cid = None
        if not resolved_cid:
            resolved_cid = by_zolexora_id.get(public_id) if public_id else None
        if not resolved_cid:
            resolved_cid = by_code.get(code_raw) if code_raw else None
        if scope.client_id:
            if resolved_cid and resolved_cid != scope.client_id:
                errors.append(BookingBulkItemError(row=idx, reference=ref, error="Client does not match your account"))
                continue
            resolved_cid = scope.client_id
        elif not resolved_cid:
            errors.append(BookingBulkItemError(row=idx, reference=ref, error="Client not found in organisation"))
            continue

        duty_start: Optional[datetime.datetime] = None
        raw_start = cleaned.get("duty_start_time") or cleaned.get("pickup_datetime")
        if raw_start:
            try:
                duty_start = _parse_bulk_datetime(raw_start)
            except Exception:
                errors.append(BookingBulkItemError(row=idx, reference=ref, error="Invalid duty_start_time (use YYYY-MM-DD HH:MM, DD-MM-YYYY HH:MM, or ISO)"))
                continue

        duty_end: Optional[datetime.datetime] = None
        raw_end = cleaned.get("duty_end_time") or cleaned.get("drop_datetime")
        if raw_end:
            try:
                duty_end = _parse_bulk_datetime(raw_end)
            except Exception:
                errors.append(BookingBulkItemError(row=idx, reference=ref, error="Invalid duty_end_time"))
                continue

        if duty_start is not None and duty_end is not None:
            try:
                resolve_window(duty_start, duty_end, fill_default_end_if_missing=False, label="booking schedule")
            except HTTPException as exc:
                errors.append(BookingBulkItemError(row=idx, reference=ref, error=str(exc.detail)))
                continue

        eway_valid_until: Optional[datetime.datetime] = None
        if cleaned.get("eway_bill_valid_until"):
            try:
                eway_valid_until = _parse_bulk_datetime(cleaned["eway_bill_valid_until"])
            except Exception:
                errors.append(BookingBulkItemError(row=idx, reference=ref, error="Invalid eway_bill_valid_until"))
                continue

        svc_type = str(cleaned.get("service_type") or "PASSENGER").upper()
        booking_type = str(cleaned.get("booking_type") or "ETS").upper()
        effective_ou_id: Optional[uuid.UUID] = None
        if cleaned.get("operating_unit_id"):
            try:
                effective_ou_id = uuid.UUID(str(cleaned["operating_unit_id"]))
            except ValueError:
                errors.append(BookingBulkItemError(row=idx, reference=ref, error="Invalid operating_unit_id UUID"))
                continue
        else:
            effective_ou_id = svc_ou_by_key.get((booking_type, resolved_cid)) or svc_ou_by_key.get((booking_type, None))
        if scope.is_ou_restricted and not scope.allows_operating_unit(effective_ou_id):
            errors.append(
                BookingBulkItemError(
                    row=idx,
                    reference=ref,
                    error="Selected service Operating Unit is outside your assigned Operating Unit access",
                )
            )
            continue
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

        extracted = _extract_bulk_row_fields(cleaned, svc_type)
        raw_custom = extracted["custom_fields"]
        for cf in resolved_schema.custom_fields:
            if cf.key in cleaned and cf.key not in raw_custom:
                raw_custom[cf.key] = cleaned[cf.key]
        try:
            validated_custom = validate_booking_custom_fields(resolved_schema, raw_custom)
        except HTTPException as exc:
            errors.append(BookingBulkItemError(row=idx, reference=ref, error=str(exc.detail)))
            continue

        selected_rate = None
        req_rcv_id = None
        if cleaned.get("rate_card_version_id"):
            try:
                req_rcv_id = uuid.UUID(str(cleaned["rate_card_version_id"]))
            except ValueError:
                errors.append(BookingBulkItemError(row=idx, reference=ref, error="Invalid rate_card_version_id UUID"))
                continue
            if resolved_cid is None:
                errors.append(BookingBulkItemError(row=idx, reference=ref, error="Cannot select a rate card version without a client"))
                continue
            rc_key = (resolved_cid, booking_type, req_rcv_id)
            if rc_key not in rate_cache:
                try:
                    rate_cache[rc_key] = await select_rate_card_version(
                        ctx.db,
                        organisation_id=ctx.organisation_id,
                        customer_id=resolved_cid,
                        service_code=booking_type,
                        effective_at=datetime.datetime.now(datetime.timezone.utc),
                        requested_version_id=req_rcv_id,
                    )
                except HTTPException as exc:
                    errors.append(BookingBulkItemError(row=idx, reference=ref, error=str(exc.detail)))
                    continue
            selected_rate = rate_cache[rc_key]

        escort_flag = _coerce_bulk_bool(cleaned.get("escort_required"))
        payload = {
            "customer_id": resolved_cid,
            "operating_unit_id": effective_ou_id,
            "rate_card_version_id": selected_rate[1].id if selected_rate else req_rcv_id,
            "schema_name": cleaned.get("schema_name") or resolved_schema.schema_name,
            "custom_fields": validated_custom,
            "booking_type": booking_type,
            "service_type": svc_type,
            "duty_start_time": duty_start,
            "duty_end_time": duty_end,
            "route_info": _normalize_route_info(svc_type, extracted["route_info"]),
            "vehicle_requirements": extracted["vehicle_requirements"],
            "driver_requirements": extracted["driver_requirements"],
            "stops": extracted["stops"],
            "operational_instructions": cleaned.get("operational_instructions"),
            "eway_bill_number": cleaned.get("eway_bill_number"),
            "eway_bill_valid_until": eway_valid_until,
            "escort_required": escort_flag,
            "escort_guard_name": cleaned.get("escort_guard_name"),
            "boarding_pin": cleaned.get("boarding_pin"),
            "source": "BULK_CSV",
            "status": BookingStatus.DRAFT,
        }
        try:
            req = BookingCreate.model_validate(payload)
            validate_booking_standard_fields(resolved_schema, {
                "rate_card_version": req.rate_card_version_id,
                "duty_start_time": req.duty_start_time,
                "duty_end_time": req.duty_end_time,
                "route_info": req.route_info,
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
            norm_cat = _normalize_category(req.service_type.value)
            if norm_cat not in master_row_cache:
                master_row_cache[norm_cat] = await _get_master_sheet_row(ctx.db, ctx.organisation_id, norm_cat)
            validate_master_db_column_rules_from_row(master_row_cache[norm_cat], {
                "route_info": req.route_info,
                "vehicle_requirements": req.vehicle_requirements,
                "driver_requirements": req.driver_requirements,
                "operational_instructions": req.operational_instructions,
                "eway_bill_number": req.eway_bill_number,
                "escort_guard_name": req.escort_guard_name,
                "boarding_pin": req.boarding_pin,
                "source": req.source,
            })
            if norm_cat not in master_sheet_cache:
                master_sheet_cache[norm_cat] = await get_master_sheet(ctx.db, ctx.organisation_id, category=norm_cat)
            data = req.model_dump(exclude={"status"})
            if selected_rate:
                data["rate_card_version_id"] = selected_rate[1].id
            data["custom_fields"] = apply_master_sheet_calculations_from_sheet(master_sheet_cache[norm_cat], data)
        except (ValidationError, HTTPException) as exc:
            if isinstance(exc, HTTPException):
                errors.append(BookingBulkItemError(row=idx, reference=ref, error=str(exc.detail)))
                continue
            msg = "; ".join(f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in exc.errors())
            errors.append(BookingBulkItemError(row=idx, reference=ref, error=msg))
            continue
        except Exception as exc:
            errors.append(BookingBulkItemError(row=idx, reference=ref, error=str(exc)))
            continue

        pin, escort = passenger_safety_defaults(
            req.service_type.value,
            req.duty_start_time,
            existing_pin=data.get("boarding_pin"),
            existing_escort=data.get("escort_required"),
        )
        data["boarding_pin"] = pin
        data["escort_required"] = escort
        validated_entries.append((idx, ref, data, selected_rate))

    # Reject the entire CSV atomically if any row has an error.
    if errors:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=_format_bulk_rejection_detail(errors),
        )

    has_booking_vehicles = any(
        d.get("default_vehicle_id") is not None
        or _norm_vehicle_reg(_extract_booking_vehicle_reg(d.get("vehicle_requirements"))) not in _UNSET_VEHICLE_TOKENS
        for _, _, d, _ in validated_entries
    )
    if has_booking_vehicles:
        _, veh_by_reg_cache = await _load_org_vehicles_maps(ctx)
        veh_scope_errors: list[BookingBulkItemError] = []
        vehicle_access_cache: dict[uuid.UUID, bool] = {}
        candidate_vehicle_windows: list[tuple[int, Optional[str], uuid.UUID, TimeWindow]] = []
        for row_idx, row_ref, data, _ in validated_entries:
            if not data.get("default_vehicle_id"):
                raw_reg = _extract_booking_vehicle_reg(data.get("vehicle_requirements"))
                norm_reg = _norm_vehicle_reg(raw_reg)
                if norm_reg and norm_reg not in _UNSET_VEHICLE_TOKENS:
                    matched_veh = veh_by_reg_cache.get(norm_reg)
                    if matched_veh:
                        if matched_veh.id not in vehicle_access_cache:
                            try:
                                await ensure_vehicle_access(ctx, ctx.db, matched_veh, scope=scope)
                                vehicle_access_cache[matched_veh.id] = True
                            except HTTPException:
                                vehicle_access_cache[matched_veh.id] = False
                        if not vehicle_access_cache[matched_veh.id]:
                            veh_scope_errors.append(
                                BookingBulkItemError(
                                    row=row_idx,
                                    reference=row_ref,
                                    error=f"Vehicle '{raw_reg}' is outside your assigned Operating Unit scope.",
                                )
                            )
                            continue
                        data["default_vehicle_id"] = matched_veh.id
            if data.get("default_vehicle_id") and data.get("duty_start_time") is not None:
                row_win = resolve_window(
                    data["duty_start_time"],
                    data.get("duty_end_time"),
                    label="booking schedule",
                )
                candidate_vehicle_windows.append(
                    (row_idx, row_ref, data["default_vehicle_id"], row_win)
                )

        candidate_vehicle_ids = {vehicle_id for _, _, vehicle_id, _ in candidate_vehicle_windows}
        candidate_windows = [window for _, _, _, window in candidate_vehicle_windows]
        duty_conflicts, booking_conflicts = await _preload_booking_vehicle_conflicts(
            ctx.db,
            ctx.organisation_id,
            candidate_vehicle_ids,
            candidate_windows,
        )
        planned_conflicts: dict[uuid.UUID, WindowIntervalIndex] = {}
        for row_idx, row_ref, vehicle_id, row_win in candidate_vehicle_windows:
            planned_index = planned_conflicts.get(vehicle_id)
            conflict = planned_index.find_overlap(row_win) if planned_index else None
            if conflict is None:
                conflict_index = duty_conflicts.get(vehicle_id)
                conflict = conflict_index.find_overlap(row_win) if conflict_index else None
            if conflict is None:
                conflict_index = booking_conflicts.get(vehicle_id)
                conflict = conflict_index.find_overlap(row_win) if conflict_index else None
            if conflict:
                conflict_label, conflict_window = conflict
                conflict_msg = (
                    f"Time overlap conflict for vehicle: requested window ({row_win.format_ist()}) "
                    f"overlaps with {conflict_label} ({conflict_window.format_ist()})."
                )
                if conflict_msg:
                    veh_scope_errors.append(
                        BookingBulkItemError(
                            row=row_idx,
                            reference=row_ref,
                            error=conflict_msg,
                        )
                    )
                    continue
            planned_conflicts.setdefault(vehicle_id, WindowIntervalIndex()).add(
                f"CSV row {row_idx}", row_win
            )
        if veh_scope_errors:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=_format_bulk_rejection_detail(veh_scope_errors),
            )

    booking_numbers = await next_booking_numbers_batch(ctx.db, ctx.organisation_id, len(validated_entries))
    created_bookings: list[Booking] = []
    for booking_number, (_, _, data, selected_rate) in zip(booking_numbers, validated_entries):
        booking = Booking(
            **data,
            booking_number=booking_number,
            service_provider_id=ctx.organisation_id,
            status=BookingStatus.DRAFT,
            audit_timestamps=[make_audit_entry("CREATED", ctx.user_id)],
        )
        if selected_rate:
            append_booking_audit(booking, "RATE_CARD_SELECTED", ctx.user_id)
        ctx.db.add(booking)
        created_bookings.append(booking)

    if created_bookings:
        try:
            await ctx.db.flush()
            for b in created_bookings:
                record_audit(
                    ctx.db, ctx.organisation_id, ctx.user_id, "BOOKING_CREATED", "booking", b.id,
                    {"booking_number": b.booking_number, "customer_id": str(b.customer_id) if b.customer_id else None, "source": "BULK_CSV"},
                )
            await ctx.db.commit()
        except Exception as exc:
            await ctx.db.rollback()
            logger.error(
                "Bulk booking import persistence failed (organisation_id=%s, booking_count=%d, error_type=%s)",
                ctx.organisation_id,
                len(created_bookings),
                type(exc).__name__,
            )
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="CSV upload rejected due to a database validation error (0 bookings imported).",
            ) from exc
        await ws_manager.broadcast_to_org(
            ctx.organisation_id,
            "bookings.bulk_created",
            {"count": len(created_bookings)},
        )

    return BookingBulkCreateResponse(
        created_count=len(created_bookings),
        failed_count=0,
        errors=[],
    )


async def list_bookings(
    ctx: OrgContext,
    status_filter: Optional[BookingStatus] = None,
    customer_id: Optional[uuid.UUID] = None,
    skip: int = 0,
    limit: int = 50,
    search: Optional[str] = None,
    start_date: Optional[datetime.date] = None,
    end_date: Optional[datetime.date] = None,
    booking_type: Optional[str] = None,
) -> list[BookingResponse]:
    filters = [
        Booking.service_provider_id == ctx.organisation_id,
        Booking.is_template.is_(False),
    ]
    scope = await resolve_operational_scope(ctx, ctx.db)
    scope_clause = booking_scope_clause(scope, ctx.organisation_id)
    if scope_clause is not None:
        filters.append(scope_clause)
    if status_filter:
        filters.append(Booking.status == status_filter)
    if customer_id:
        filters.append(Booking.customer_id == customer_id)
    if start_date:
        filters.append(Booking.duty_start_time >= datetime.datetime.combine(start_date, datetime.time.min, tzinfo=IST))
    if end_date:
        filters.append(Booking.duty_start_time < datetime.datetime.combine(end_date + datetime.timedelta(days=1), datetime.time.min, tzinfo=IST))
    if booking_type:
        filters.append(Booking.booking_type == booking_type)
    if search and (term := search.strip()):
        pattern = f"%{term}%"
        client_match = select(Client.id).where(
            Client.id == Booking.customer_id,
            Client.name.ilike(pattern),
        ).exists()
        filters.append(or_(
            Booking.booking_number.ilike(pattern),
            cast(Booking.route_info, Text).ilike(pattern),
            client_match,
        ))
    stmt = select(Booking).where(*filters)
    stmt = stmt.order_by(Booking.booking_number.desc(), Booking.id.desc()).limit(limit).offset(skip)
    res = await ctx.db.execute(stmt)
    return [BookingResponse.model_validate(b) for b in res.scalars().all()]


async def list_bookings_page(
    ctx: OrgContext,
    *,
    status_filter: Optional[BookingStatus] = None,
    requests_only: bool = False,
    search: Optional[str] = None,
    skip: int = 0,
    limit: int = 100,
) -> dict[str, Any]:
    """Return a bounded, scoped booking page and matching status totals."""
    base_filters = [
        Booking.service_provider_id == ctx.organisation_id,
        Booking.is_template.is_(False),
    ]
    scope = await resolve_operational_scope(ctx, ctx.db)
    scope_clause = booking_scope_clause(scope, ctx.organisation_id)
    if scope_clause is not None:
        base_filters.append(scope_clause)
    if search and (term := search.strip()):
        pattern = f"%{term}%"
        client_match = select(Client.id).where(
            Client.id == Booking.customer_id,
            Client.name.ilike(pattern),
        ).exists()
        base_filters.append(or_(
            Booking.booking_number.ilike(pattern),
            cast(Booking.route_info, Text).ilike(pattern),
            client_match,
        ))

    count_filters = list(base_filters)
    filters = list(base_filters)
    if requests_only:
        count_filters.append(Booking.status.in_([BookingStatus.DRAFT, BookingStatus.REQUESTED]))
        filters.append(Booking.status.in_([BookingStatus.DRAFT, BookingStatus.REQUESTED]))
    elif status_filter is not None:
        filters.append(Booking.status == status_filter)

    total = (await ctx.db.execute(
        select(func.count(Booking.id)).where(*filters)
    )).scalar_one()
    grouped_statuses = (await ctx.db.execute(
        select(Booking.status, func.count(Booking.id))
        .where(*count_filters)
        .group_by(Booking.status)
    )).all()
    status_counts = {status.value: count for status, count in grouped_statuses}
    result = await ctx.db.execute(
        select(Booking)
        .where(*filters)
        .order_by(Booking.booking_number.desc(), Booking.id.desc())
        .offset(skip)
        .limit(limit)
    )
    return {
        "items": [BookingResponse.model_validate(booking) for booking in result.scalars().all()],
        "total": total,
        "status_counts": status_counts,
    }


async def get_booking(ctx: OrgContext, booking_id: uuid.UUID) -> BookingResponse:
    return BookingResponse.model_validate(await _get(ctx, booking_id))


async def _auto_create_duty_on_confirm(ctx: OrgContext, booking: Booking) -> list[Duty]:
    """Create the operational Duty automatically when a confirmed booking has a registered vehicle."""
    auto_vehicle_id: Optional[uuid.UUID] = None
    b_default_vid = getattr(booking, "default_vehicle_id", None)
    raw_reg = _extract_booking_vehicle_reg(getattr(booking, "vehicle_requirements", None))
    norm_reg = _norm_vehicle_reg(raw_reg)
    if b_default_vid:
        by_id, _ = await _load_org_vehicles_maps(ctx)
        matched = by_id.get(b_default_vid)
        if not matched:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vehicle not found")
        scope = await resolve_operational_scope(ctx, ctx.db)
        await ensure_vehicle_access(ctx, ctx.db, matched, scope=scope)
        auto_vehicle_id = matched.id
    elif norm_reg and norm_reg not in _UNSET_VEHICLE_TOKENS:
        _, by_reg = await _load_org_vehicles_maps(ctx)
        matched = by_reg.get(norm_reg)
        if not matched:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=(
                    f"Vehicle '{raw_reg}' on booking {booking.booking_number} is not registered in Fleet -> Vehicles. "
                    "Register the vehicle first."
                ),
            )
        scope = await resolve_operational_scope(ctx, ctx.db)
        await ensure_vehicle_access(ctx, ctx.db, matched, scope=scope)
        auto_vehicle_id = matched.id

    created_duties: list[Duty] = []
    if auto_vehicle_id is not None and booking.customer_id:
        created_duties, _ = await _create_duties_for_confirmed_bookings(
            ctx,
            [booking],
            vehicle_id=auto_vehicle_id,
            booking_vehicle_map={booking.id: auto_vehicle_id},
        )
        if created_duties:
            await ctx.db.flush()
            for duty in created_duties:
                record_audit(
                    ctx.db,
                    ctx.organisation_id,
                    ctx.user_id,
                    "DUTY_CREATED",
                    "duty",
                    duty.id,
                    {"duty_number": duty.duty_number, "booking_id": str(duty.booking_id), "auto_on_confirm": True},
                )
    return created_duties


async def submit_booking(ctx: OrgContext, booking_id: uuid.UUID) -> BookingResponse:
    booking = await _get(ctx, booking_id, lock=True)
    if booking.status != BookingStatus.DRAFT:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only DRAFT bookings can be submitted")
    booking.status = BookingStatus.REQUESTED
    append_booking_audit(booking, "SUBMITTED", ctx.user_id)
    auto_duties: list[Duty] = []
    if (
        caller_has_any_permission(ctx, "operations.bookings.confirm")
        and await _auto_confirm_requested_bookings(ctx)
    ):
        await _confirm_booking(ctx, booking, event="AUTO_CONFIRMED")
        if caller_has_any_permission(ctx, "operations.duties.create", "operations.dispatch.assign"):
            auto_duties = await _auto_create_duty_on_confirm(ctx, booking)
    record_audit(ctx.db, ctx.organisation_id, ctx.user_id, "BOOKING_SUBMITTED", "booking", booking.id,
                 {"booking_number": booking.booking_number, "status": booking.status.value})
    await ctx.db.commit()
    await ws_manager.broadcast_to_org(
        ctx.organisation_id,
        "booking.confirmed" if booking.status == BookingStatus.CONFIRMED else "booking.submitted",
        {"booking_id": str(booking.id)},
    )
    if auto_duties:
        await ws_manager.broadcast_to_org(ctx.organisation_id, "duty.created", {"duty_id": str(auto_duties[0].id)})
    return BookingResponse.model_validate(booking)


async def confirm_booking(ctx: OrgContext, booking_id: uuid.UUID) -> BookingResponse:
    booking = await _get(ctx, booking_id, lock=True)
    if booking.status not in (BookingStatus.DRAFT, BookingStatus.REQUESTED):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot confirm booking from this status")
    await _confirm_booking(ctx, booking)
    created_duties = await _auto_create_duty_on_confirm(ctx, booking)

    await ctx.db.commit()
    await ws_manager.broadcast_to_org(ctx.organisation_id, "booking.confirmed", {"booking_id": str(booking.id)})
    if created_duties:
        await ws_manager.broadcast_to_org(ctx.organisation_id, "duty.created", {"duty_id": str(created_duties[0].id)})
    return BookingResponse.model_validate(booking)


async def _apply_amendment_supersession(ctx: OrgContext, booking: Booking) -> None:
    if booking.source != "AMENDMENT" or not booking.parent_booking_id:
        return
    original = (await ctx.db.execute(
        select(Booking).where(
            Booking.id == booking.parent_booking_id,
            Booking.service_provider_id == ctx.organisation_id,
        ).with_for_update()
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
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="No active paired rate card is available for this client and service. Create or activate one before confirming.",
        )
    selected_rate[1].is_immutable = True
    booking.rate_card_version_id = selected_rate[1].id
    booking.status = BookingStatus.CONFIRMED
    append_booking_audit(booking, event, ctx.user_id)
    await _apply_amendment_supersession(ctx, booking)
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


async def resolve_duty_vehicle_id(
    ctx: OrgContext,
    booking_id: uuid.UUID,
    explicit_vehicle_id: Optional[Any],
) -> uuid.UUID:
    """Uses explicit `vehicle_id` if given, else falls back to the booking's stored vehicle."""
    if explicit_vehicle_id:
        return uuid.UUID(str(explicit_vehicle_id))
    booking = await _get(ctx, booking_id)
    if getattr(booking, "default_vehicle_id", None):
        return booking.default_vehicle_id
    raw_reg = _extract_booking_vehicle_reg(getattr(booking, "vehicle_requirements", None))
    norm = _norm_vehicle_reg(raw_reg)
    if norm and norm not in _UNSET_VEHICLE_TOKENS:
        _, by_reg = await _load_org_vehicles_maps(ctx)
        matched = by_reg.get(norm)
        if not matched:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=(
                    f"Vehicle '{raw_reg}' on booking {booking.booking_number} is not registered in the fleet database. "
                    "Register the vehicle first or select a vehicle manually."
                ),
            )
        return matched.id
    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail="A vehicle is required to create a duty.",
    )


async def _validate_bulk_duty_inputs(
    ctx: OrgContext,
    bookings: list[Booking],
    *,
    vehicle_id: Optional[uuid.UUID],
    driver_id: Optional[uuid.UUID],
    scope,
) -> dict[uuid.UUID, uuid.UUID]:
    ensure_staff_duty_permission(
        ctx,
        scope,
        "operations.duties.create",
        "operations.dispatch.assign",
        "operations.bookings.edit",
        "operations.bookings.confirm",
    )
    missing_client = [b.booking_number for b in bookings if not b.customer_id]
    if missing_client:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"A client is required on bookings before creating duties: {', '.join(missing_client[:10])}",
        )
    has_own_vehicles = any(
        getattr(b, "default_vehicle_id", None)
        or _norm_vehicle_reg(_extract_booking_vehicle_reg(getattr(b, "vehicle_requirements", None))) not in _UNSET_VEHICLE_TOKENS
        for b in bookings
    )
    if not has_own_vehicles and not vehicle_id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="A vehicle is required to create duties.",
        )

    if not has_own_vehicles and vehicle_id is not None:
        fallback_vehicle = (
            await ctx.db.execute(
                select(Vehicle).where(Vehicle.id == vehicle_id, Vehicle.organisation_id == ctx.organisation_id)
            )
        ).scalars().first()
        if not fallback_vehicle:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vehicle not found")
        await ensure_vehicle_access(ctx, ctx.db, fallback_vehicle, scope=scope)
        if driver_id is not None:
            drv = (
                await ctx.db.execute(
                    select(Driver.id).where(Driver.id == driver_id, Driver.organisation_id == ctx.organisation_id)
                )
            ).scalar_one_or_none()
            if not drv:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Driver not found")
        return {b.id: vehicle_id for b in bookings}

    vehicles_by_id, vehicles_by_reg = await _load_org_vehicles_maps(ctx)
    fallback_vehicle: Optional[Vehicle] = None
    if vehicle_id is not None:
        fallback_vehicle = vehicles_by_id.get(vehicle_id)
        if not fallback_vehicle:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vehicle not found")
        await ensure_vehicle_access(ctx, ctx.db, fallback_vehicle, scope=scope)

    booking_vehicle_map: dict[uuid.UUID, uuid.UUID] = {}
    unregistered_msgs: list[str] = []
    missing_vehicle_refs: list[str] = []
    for b in bookings:
        chosen: Optional[Vehicle] = None
        b_default_vid = getattr(b, "default_vehicle_id", None)
        if b_default_vid and b_default_vid in vehicles_by_id:
            chosen = vehicles_by_id[b_default_vid]
        else:
            raw_reg = _extract_booking_vehicle_reg(getattr(b, "vehicle_requirements", None))
            norm = _norm_vehicle_reg(raw_reg)
            if norm and norm not in _UNSET_VEHICLE_TOKENS:
                chosen = vehicles_by_reg.get(norm)
                if chosen is None and fallback_vehicle is None:
                    unregistered_msgs.append(f"{b.booking_number} ({raw_reg})")
                    continue
        if chosen is None:
            chosen = fallback_vehicle
        if chosen is None:
            missing_vehicle_refs.append(b.booking_number)
            continue
        await ensure_vehicle_access(ctx, ctx.db, chosen, scope=scope)
        booking_vehicle_map[b.id] = chosen.id

    if unregistered_msgs:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=(
                f"Vehicle not found in fleet database for booking(s): {', '.join(unregistered_msgs[:10])}. "
                "Register the vehicle(s) first or select a fallback vehicle."
            ),
        )
    if missing_vehicle_refs:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"A vehicle is required to create duties for booking(s): {', '.join(missing_vehicle_refs[:10])}.",
        )
    if driver_id is not None:
        drv = (
            await ctx.db.execute(
                select(Driver.id).where(Driver.id == driver_id, Driver.organisation_id == ctx.organisation_id)
            )
        ).scalar_one_or_none()
        if not drv:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Driver not found")
    return booking_vehicle_map


async def _create_duties_for_confirmed_bookings(
    ctx: OrgContext,
    bookings: list[Booking],
    *,
    vehicle_id: Optional[uuid.UUID],
    driver_id: Optional[uuid.UUID] = None,
    booking_vehicle_map: Optional[dict[uuid.UUID, uuid.UUID]] = None,
) -> tuple[list[Duty], int]:
    """Create duties in bulk for CONFIRMED bookings that do not already have a duty."""
    if not bookings:
        return [], 0
    booking_ids = [b.id for b in bookings]
    existing_duty_bids = set(
        (await ctx.db.execute(
            select(Duty.booking_id).where(
                Duty.organisation_id == ctx.organisation_id,
                Duty.booking_id.in_(booking_ids),
            )
        )).scalars().all()
    )
    await ensure_quota_capacity(
        ctx.db,
        ctx.organisation_id,
        "duties",
        sum(1 for booking in bookings if booking.id not in existing_duty_bids),
    )
    now = datetime.datetime.now(datetime.timezone.utc)
    year = datetime.datetime.now(IST).year
    created: list[Duty] = []
    skipped = 0
    planned_duties: list[tuple[str, Optional[uuid.UUID], Optional[uuid.UUID], TimeWindow]] = []
    for b in bookings:
        if b.id in existing_duty_bids:
            skipped += 1
            continue
        effective_vehicle_id = (booking_vehicle_map or {}).get(b.id) or vehicle_id
        duty_win = resolve_window(
            b.duty_start_time,
            b.duty_end_time,
            fallback_start=now,
            label=f"booking {b.booking_number} duty schedule",
        )
        resolved_driver_id = driver_id
        if resolved_driver_id is None and effective_vehicle_id is not None:
            pairing = await resolve_driver_for_vehicle(
                ctx.db, ctx.organisation_id, effective_vehicle_id, at_time=duty_win.start
            )
            if pairing:
                resolved_driver_id = pairing.driver_id
        await assert_no_duty_conflicts(
            ctx.db,
            ctx.organisation_id,
            window=duty_win,
            vehicle_id=effective_vehicle_id,
            driver_id=resolved_driver_id,
            exclude_booking_id=b.id,
            planned_duties=planned_duties,
        )
        planned_duties.append((f"Booking {b.booking_number}", effective_vehicle_id, resolved_driver_id, duty_win))
        duty = Duty(
            duty_number=f"DTY-{year}-{uuid.uuid4().hex[:8].upper()}",
            organisation_id=ctx.organisation_id,
            booking_id=b.id,
            vehicle_id=effective_vehicle_id,
            driver_id=resolved_driver_id,
            scheduled_start_time=duty_win.start,
            scheduled_end_time=duty_win.end,
            status=DutyStatus.ASSIGNED if (effective_vehicle_id and resolved_driver_id) else DutyStatus.UNASSIGNED,
            notes=b.operational_instructions,
        )
        ctx.db.add(duty)
        created.append(duty)
    return created, skipped


async def bulk_confirm_bookings(
    ctx: OrgContext,
    req: BookingBulkActionRequest,
) -> BookingBulkActionResponse:
    unique_ids = list(dict.fromkeys(req.booking_ids))
    rows = list((await ctx.db.execute(
        select(Booking).where(
            Booking.service_provider_id == ctx.organisation_id,
            Booking.id.in_(unique_ids),
            Booking.is_template.is_(False),
        ).order_by(Booking.id).with_for_update()
    )).scalars().all())
    by_id = {b.id: b for b in rows}
    missing = [str(bid) for bid in unique_ids if bid not in by_id]
    if missing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Booking(s) not found: {', '.join(missing[:5])}",
        )

    ordered = [by_id[bid] for bid in unique_ids]
    scope = await resolve_operational_scope(ctx, ctx.db)
    for b in ordered:
        await ensure_booking_access(ctx, ctx.db, b, scope=scope)
    bad_status = [
        f"{b.booking_number} ({b.status.value})"
        for b in ordered
        if b.status not in (BookingStatus.DRAFT, BookingStatus.REQUESTED, BookingStatus.CONFIRMED)
    ]
    if bad_status:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Cannot confirm bookings in status: {', '.join(bad_status[:10])}",
        )
    booking_vehicle_map: dict[uuid.UUID, uuid.UUID] = {}
    confirm_targets = ordered
    duty_targets = ordered
    skipped_reasons: list[str] = []
    if req.create_duties:
        has_own_vehicles = any(
            getattr(b, "default_vehicle_id", None)
            or _norm_vehicle_reg(_extract_booking_vehicle_reg(getattr(b, "vehicle_requirements", None)))
            not in _UNSET_VEHICLE_TOKENS
            for b in ordered
        )
        if not has_own_vehicles and not req.vehicle_id:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="A vehicle is required to create duties.",
            )
        if has_own_vehicles and req.vehicle_id is None:
            ensure_staff_duty_permission(
                ctx,
                scope,
                "operations.duties.create",
                "operations.dispatch.assign",
                "operations.bookings.edit",
                "operations.bookings.confirm",
            )
            vehicles_by_id, vehicles_by_reg = await _load_org_vehicles_maps(ctx)
            eligible: list[Booking] = []
            for b in ordered:
                if not getattr(b, "customer_id", None):
                    skipped_reasons.append(f"{b.booking_number} (missing client)")
                    continue
                chosen: Optional[Vehicle] = None
                b_default_vid = getattr(b, "default_vehicle_id", None)
                raw_reg = _extract_booking_vehicle_reg(getattr(b, "vehicle_requirements", None))
                norm_reg = _norm_vehicle_reg(raw_reg)
                if b_default_vid and b_default_vid in vehicles_by_id:
                    chosen = vehicles_by_id[b_default_vid]
                elif norm_reg and norm_reg not in _UNSET_VEHICLE_TOKENS:
                    chosen = vehicles_by_reg.get(norm_reg)
                if chosen is None:
                    label = raw_reg or "no vehicle"
                    skipped_reasons.append(f"{b.booking_number} ({label})")
                    continue
                try:
                    await ensure_vehicle_access(ctx, ctx.db, chosen, scope=scope)
                except HTTPException:
                    skipped_reasons.append(f"{b.booking_number} ({raw_reg or chosen.registration_number}: outside unit scope)")
                    continue
                booking_vehicle_map[b.id] = chosen.id
                eligible.append(b)
            if not eligible:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"No selected bookings could be confirmed with duties: {', '.join(skipped_reasons[:10])}",
                )
            confirm_targets = eligible
            duty_targets = eligible
        else:
            booking_vehicle_map = await _validate_bulk_duty_inputs(
                ctx, ordered, vehicle_id=req.vehicle_id, driver_id=req.driver_id, scope=scope
            )

    rate_cache: dict[tuple[uuid.UUID, str, Optional[uuid.UUID]], Any] = {}
    now = datetime.datetime.now(datetime.timezone.utc)
    confirmed_bookings: list[Booking] = []
    skipped_confirm = 0
    for b in confirm_targets:
        if b.status == BookingStatus.CONFIRMED and b.rate_card_version_id is not None:
            skipped_confirm += 1
            continue
        cache_key = (b.customer_id, b.booking_type, b.rate_card_version_id)
        if cache_key not in rate_cache:
            rate_cache[cache_key] = await select_rate_card_version(
                ctx.db,
                organisation_id=ctx.organisation_id,
                customer_id=b.customer_id,
                service_code=b.booking_type,
                effective_at=now,
                requested_version_id=b.rate_card_version_id,
            )
        selected_rate = rate_cache[cache_key]
        if not selected_rate:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"No active rate card version found for {b.booking_number} ({b.booking_type}).",
            )
        b.rate_card_version_id = selected_rate[1].id
        b.status = BookingStatus.CONFIRMED
        append_booking_audit(b, "CONFIRMED", ctx.user_id)
        await _apply_amendment_supersession(ctx, b)
        record_audit(
            ctx.db,
            ctx.organisation_id,
            ctx.user_id,
            "BOOKING_CONFIRMED",
            "booking",
            b.id,
            {
                "booking_number": b.booking_number,
                "rate_card_version_id": str(b.rate_card_version_id),
                "confirmed_at": now.isoformat(),
                "bulk": True,
            },
        )
        confirmed_bookings.append(b)

    created_duties: list[Duty] = []
    skipped_duties = 0
    if req.create_duties:
        created_duties, skipped_duties = await _create_duties_for_confirmed_bookings(
            ctx,
            duty_targets,
            vehicle_id=req.vehicle_id,
            driver_id=req.driver_id,
            booking_vehicle_map=booking_vehicle_map,
        )
        if created_duties:
            await ctx.db.flush()
            for duty in created_duties:
                record_audit(
                    ctx.db,
                    ctx.organisation_id,
                    ctx.user_id,
                    "DUTY_CREATED",
                    "duty",
                    duty.id,
                    {"duty_number": duty.duty_number, "booking_id": str(duty.booking_id), "bulk": True},
                )

    await ctx.db.commit()
    if confirmed_bookings:
        await ws_manager.broadcast_to_org(
            ctx.organisation_id,
            "bookings.bulk_confirmed",
            {"count": len(confirmed_bookings)},
        )
    if created_duties:
        await ws_manager.broadcast_to_org(
            ctx.organisation_id,
            "duties.bulk_created",
            {"count": len(created_duties)},
        )

    total_skipped = (skipped_duties + len(skipped_reasons)) if req.create_duties else skipped_confirm
    return BookingBulkActionResponse(
        confirmed_count=len(confirmed_bookings),
        created_duties_count=len(created_duties),
        skipped_count=total_skipped,
        booking_ids=[b.id for b in confirmed_bookings],
        duty_ids=[d.id for d in created_duties],
        skipped_reasons=skipped_reasons,
    )


async def bulk_create_duties_for_bookings(
    ctx: OrgContext,
    req: BookingBulkActionRequest,
) -> BookingBulkActionResponse:
    unique_ids = list(dict.fromkeys(req.booking_ids))
    rows = list((await ctx.db.execute(
        select(Booking).where(
            Booking.service_provider_id == ctx.organisation_id,
            Booking.id.in_(unique_ids),
            Booking.is_template.is_(False),
        ).order_by(Booking.id).with_for_update()
    )).scalars().all())
    by_id = {b.id: b for b in rows}
    missing = [str(bid) for bid in unique_ids if bid not in by_id]
    if missing:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Booking(s) not found: {', '.join(missing[:5])}",
        )

    ordered = [by_id[bid] for bid in unique_ids]
    scope = await resolve_operational_scope(ctx, ctx.db)
    for b in ordered:
        await ensure_booking_access(ctx, ctx.db, b, scope=scope)
    not_confirmed = [
        f"{b.booking_number} ({b.status.value})"
        for b in ordered
        if b.status != BookingStatus.CONFIRMED or b.rate_card_version_id is None
    ]
    if not_confirmed:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Confirm bookings before creating duties: {', '.join(not_confirmed[:10])}",
        )

    booking_vehicle_map = await _validate_bulk_duty_inputs(
        ctx, ordered, vehicle_id=req.vehicle_id, driver_id=req.driver_id, scope=scope
    )

    created_duties, skipped = await _create_duties_for_confirmed_bookings(
        ctx,
        ordered,
        vehicle_id=req.vehicle_id,
        driver_id=req.driver_id,
        booking_vehicle_map=booking_vehicle_map,
    )
    if created_duties:
        await ctx.db.flush()
        for duty in created_duties:
            record_audit(
                ctx.db,
                ctx.organisation_id,
                ctx.user_id,
                "DUTY_CREATED",
                "duty",
                duty.id,
                {"duty_number": duty.duty_number, "booking_id": str(duty.booking_id), "bulk": True},
            )
    await ctx.db.commit()
    if created_duties:
        await ws_manager.broadcast_to_org(
            ctx.organisation_id,
            "duties.bulk_created",
            {"count": len(created_duties)},
        )

    return BookingBulkActionResponse(
        confirmed_count=0,
        created_duties_count=len(created_duties),
        skipped_count=skipped,
        booking_ids=[d.booking_id for d in created_duties],
        duty_ids=[d.id for d in created_duties],
    )


async def cancel_booking(ctx: OrgContext, booking_id: uuid.UUID, reason: Optional[str]) -> BookingResponse:
    booking = await _get(ctx, booking_id, lock=True)
    if booking.status in (BookingStatus.COMPLETED, BookingStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot cancel booking with status '{booking.status.value}'.",
        )
    has_active_duty = (
        await ctx.db.execute(
            select(Duty.id).where(
                Duty.booking_id == booking.id,
                Duty.organisation_id == ctx.organisation_id,
                Duty.status != DutyStatus.CANCELLED,
            ).limit(1)
        )
    ).scalar_one_or_none()
    if has_active_duty is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot cancel a booking that has non-cancelled duties; cancel or close its duties first.",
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
        logger.debug("Unable to send e-way bill alert push", exc_info=True)


async def update_eway_bill(
    ctx: OrgContext,
    booking_id: uuid.UUID,
    eway_bill_number: str,
    valid_until: datetime.datetime,
) -> BookingResponse:
    booking = await _get(ctx, booking_id)
    if booking.status in (BookingStatus.COMPLETED, BookingStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot update e-Way Bill for booking in status '{booking.status.value}'.",
        )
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
    scope = await resolve_operational_scope(ctx, ctx.db)
    scope_clause = booking_scope_clause(scope, ctx.organisation_id)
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
