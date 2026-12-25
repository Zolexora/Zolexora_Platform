"""Bulk booking import, update, confirmation, and duty-creation workflows."""
from __future__ import annotations

import datetime
import logging
import uuid
from typing import Any, Optional

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy import select

from app.auth.dependencies import OrgContext
from app.core.time_engine import IST, TimeWindow, WindowIntervalIndex, parse_datetime, resolve_window
from app.modules.crm.clients.models import Client
from app.modules.fleet.vehicles.models import Vehicle
from app.modules.operations.bookings.models import Booking
from app.modules.operations.bookings.schemas import (
    BookingBulkActionRequest,
    BookingBulkActionResponse,
    BookingBulkCreateResponse,
    BookingBulkItemError,
    BookingBulkUpdateRequest,
    BookingBulkUpdateResponse,
    BookingCreate,
    BookingStatus,
)
from app.modules.operations.bookings.services_catalog import OrganisationService
from app.modules.operations.duties.models import Duty

logger = logging.getLogger(__name__)


async def bulk_update_bookings(ctx: OrgContext, req: BookingBulkUpdateRequest) -> BookingBulkUpdateResponse:
    from app.modules.operations.bookings import service as _svc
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
            await _svc.update_booking(ctx, booking_id, item.updates)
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
    from app.modules.operations.bookings import service as _svc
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

    scope = await _svc.resolve_operational_scope(ctx, ctx.db)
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
                schema_cache[cache_key] = await _svc.resolve_effective_schema(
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
            validated_custom = _svc.validate_booking_custom_fields(resolved_schema, raw_custom)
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
                    rate_cache[rc_key] = await _svc.select_rate_card_version(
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
            "route_info": _svc._normalize_route_info(svc_type, extracted["route_info"]),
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
            _svc.validate_booking_standard_fields(resolved_schema, {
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

        pin, escort = _svc.passenger_safety_defaults(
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
        or _svc._norm_vehicle_reg(_svc._extract_booking_vehicle_reg(d.get("vehicle_requirements"))) not in _svc._UNSET_VEHICLE_TOKENS
        for _, _, d, _ in validated_entries
    )
    if has_booking_vehicles:
        _, veh_by_reg_cache = await _svc._load_org_vehicles_maps(ctx)
        veh_scope_errors: list[BookingBulkItemError] = []
        vehicle_access_cache: dict[uuid.UUID, bool] = {}
        candidate_vehicle_windows: list[tuple[int, Optional[str], uuid.UUID, TimeWindow]] = []
        for row_idx, row_ref, data, _ in validated_entries:
            if not data.get("default_vehicle_id"):
                raw_reg = _svc._extract_booking_vehicle_reg(data.get("vehicle_requirements"))
                norm_reg = _svc._norm_vehicle_reg(raw_reg)
                if norm_reg and norm_reg not in _svc._UNSET_VEHICLE_TOKENS:
                    matched_veh = veh_by_reg_cache.get(norm_reg)
                    if matched_veh:
                        if matched_veh.id not in vehicle_access_cache:
                            try:
                                await _svc.ensure_vehicle_access(ctx, ctx.db, matched_veh, scope=scope)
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
        duty_conflicts, booking_conflicts = await _svc._preload_booking_vehicle_conflicts(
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

    booking_numbers = await _svc.next_booking_numbers_batch(ctx.db, ctx.organisation_id, len(validated_entries))
    created_bookings: list[Booking] = []
    for booking_number, (_, _, data, selected_rate) in zip(booking_numbers, validated_entries):
        booking = Booking(
            **data,
            booking_number=booking_number,
            organisation_id=ctx.organisation_id,
            status=BookingStatus.DRAFT,
            audit_timestamps=[_svc.make_audit_entry("CREATED", ctx.user_id)],
        )
        if selected_rate:
            _svc.append_booking_audit(booking, "RATE_CARD_SELECTED", ctx.user_id)
        ctx.db.add(booking)
        created_bookings.append(booking)

    if created_bookings:
        try:
            await ctx.db.flush()
            for b in created_bookings:
                _svc.record_audit(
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
        await _svc.ws_manager.broadcast_to_org(
            ctx.organisation_id,
            "bookings.bulk_created",
            {"count": len(created_bookings)},
        )

    return BookingBulkCreateResponse(
        created_count=len(created_bookings),
        failed_count=0,
        errors=[],
    )


async def bulk_confirm_bookings(
    ctx: OrgContext,
    req: BookingBulkActionRequest,
) -> BookingBulkActionResponse:
    from app.modules.operations.bookings import service as _svc
    unique_ids = list(dict.fromkeys(req.booking_ids))
    rows = list((await ctx.db.execute(
        select(Booking).where(
            Booking.organisation_id == ctx.organisation_id,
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
    scope = await _svc.resolve_operational_scope(ctx, ctx.db)
    for b in ordered:
        await _svc.ensure_booking_access(ctx, ctx.db, b, scope=scope)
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
            or _svc._norm_vehicle_reg(_svc._extract_booking_vehicle_reg(getattr(b, "vehicle_requirements", None)))
            not in _svc._UNSET_VEHICLE_TOKENS
            for b in ordered
        )
        if not has_own_vehicles and not req.vehicle_id:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="A vehicle is required to create duties.",
            )
        if has_own_vehicles and req.vehicle_id is None:
            _svc.ensure_staff_duty_permission(
                ctx,
                scope,
                "operations.duties.create",
                "operations.dispatch.assign",
                "operations.bookings.edit",
                "operations.bookings.confirm",
            )
            vehicles_by_id, vehicles_by_reg = await _svc._load_org_vehicles_maps(ctx)
            eligible: list[Booking] = []
            for b in ordered:
                if not getattr(b, "customer_id", None):
                    skipped_reasons.append(f"{b.booking_number} (missing client)")
                    continue
                chosen: Optional[Vehicle] = None
                b_default_vid = getattr(b, "default_vehicle_id", None)
                raw_reg = _svc._extract_booking_vehicle_reg(getattr(b, "vehicle_requirements", None))
                norm_reg = _svc._norm_vehicle_reg(raw_reg)
                if b_default_vid and b_default_vid in vehicles_by_id:
                    chosen = vehicles_by_id[b_default_vid]
                elif norm_reg and norm_reg not in _svc._UNSET_VEHICLE_TOKENS:
                    chosen = vehicles_by_reg.get(norm_reg)
                if chosen is None:
                    label = raw_reg or "no vehicle"
                    skipped_reasons.append(f"{b.booking_number} ({label})")
                    continue
                if getattr(chosen, "operating_unit_id", None) is None:
                    skipped_reasons.append(
                        f"{b.booking_number} ({raw_reg or chosen.registration_number}: no operating unit)"
                    )
                    continue
                try:
                    await _svc.ensure_vehicle_access(ctx, ctx.db, chosen, scope=scope)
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
            booking_vehicle_map = await _svc._validate_bulk_duty_inputs(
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
            rate_cache[cache_key] = await _svc.select_rate_card_version(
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
        _svc.append_booking_audit(b, "CONFIRMED", ctx.user_id)
        await _svc._apply_amendment_supersession(ctx, b)
        _svc.record_audit(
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
        created_duties, skipped_duties = await _svc._create_duties_for_confirmed_bookings(
            ctx,
            duty_targets,
            vehicle_id=req.vehicle_id,
            driver_id=req.driver_id,
            booking_vehicle_map=booking_vehicle_map,
        )
        if created_duties:
            await ctx.db.flush()
            for duty in created_duties:
                _svc.record_audit(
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
        await _svc.ws_manager.broadcast_to_org(
            ctx.organisation_id,
            "bookings.bulk_confirmed",
            {"count": len(confirmed_bookings)},
        )
    if created_duties:
        await _svc.ws_manager.broadcast_to_org(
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
    from app.modules.operations.bookings import service as _svc
    unique_ids = list(dict.fromkeys(req.booking_ids))
    rows = list((await ctx.db.execute(
        select(Booking).where(
            Booking.organisation_id == ctx.organisation_id,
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
    scope = await _svc.resolve_operational_scope(ctx, ctx.db)
    for b in ordered:
        await _svc.ensure_booking_access(ctx, ctx.db, b, scope=scope)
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

    booking_vehicle_map = await _svc._validate_bulk_duty_inputs(
        ctx, ordered, vehicle_id=req.vehicle_id, driver_id=req.driver_id, scope=scope
    )

    created_duties, skipped = await _svc._create_duties_for_confirmed_bookings(
        ctx,
        ordered,
        vehicle_id=req.vehicle_id,
        driver_id=req.driver_id,
        booking_vehicle_map=booking_vehicle_map,
    )
    if created_duties:
        await ctx.db.flush()
        for duty in created_duties:
            _svc.record_audit(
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
        await _svc.ws_manager.broadcast_to_org(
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
