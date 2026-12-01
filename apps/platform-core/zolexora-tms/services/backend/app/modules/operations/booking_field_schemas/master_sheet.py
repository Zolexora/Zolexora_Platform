"""Master Sheet backed directly by the bookings DB table and org column metadata."""
import uuid
from typing import Any, Dict, List

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.operations.booking_field_schemas.models import BookingFieldSchema
from app.modules.operations.booking_field_schemas.schemas import (
    CustomFieldDefinition,
    CustomFieldType,
    MasterSheetColumnResponse,
    MasterSheetJsonFieldResponse,
    MasterSheetResponse,
    MasterSheetUpsert,
)
from app.modules.operations.bookings.models import Booking

MASTER_SHEET_SCHEMA_NAME = "__MASTER_SHEET__"

_DB_COLUMN_METADATA: List[Dict[str, Any]] = [
    {"key": "booking_number", "label": "Booking #", "export": True, "system": True},
    {"key": "customer_id", "label": "Customer / Client", "export": True, "system": False},
    {"key": "booking_type", "label": "Service Code", "export": True, "system": False},
    {"key": "service_type", "label": "Service Category", "export": True, "system": True},
    {"key": "status", "label": "Booking Status", "export": True, "system": True},
    {"key": "pickup_datetime", "label": "Pickup Date & Time", "export": True, "system": False, "service_key": "pickup_datetime"},
    {"key": "drop_datetime", "label": "Drop Date & Time", "export": True, "system": False, "service_key": "drop_datetime"},
    {"key": "route_info", "label": "Route & Passenger / Cargo", "export": True, "system": False, "service_key": "route_info"},
    {"key": "rate_card_version_id", "label": "Rate-Card Version", "export": False, "system": False, "service_key": "rate_card_version"},
    {"key": "stops", "label": "Intermediate Stops", "export": False, "system": False, "service_key": "intermediate_stops"},
    {"key": "vehicle_requirements", "label": "Vehicle Requirements", "export": True, "system": False, "service_key": "vehicle_requirements"},
    {"key": "driver_requirements", "label": "Driver Requirements", "export": True, "system": False, "service_key": "driver_requirements"},
    {"key": "operational_instructions", "label": "Operational Instructions", "export": True, "system": False, "service_key": "operational_instructions"},
    {"key": "eway_bill_number", "label": "E-Way Bill Number", "export": True, "system": False, "service_key": "eway_bill_number"},
    {"key": "eway_bill_valid_until", "label": "E-Way Bill Validity", "export": False, "system": False, "service_key": "eway_bill_valid_until"},
    {"key": "escort_required", "label": "Escort Required", "export": True, "system": False, "service_key": "escort_required"},
    {"key": "escort_guard_name", "label": "Escort Guard Name", "export": False, "system": False, "service_key": "escort_guard_name"},
    {"key": "boarding_pin", "label": "Boarding PIN", "export": False, "system": False, "service_key": "boarding_pin"},
    {"key": "source", "label": "Booking Source", "export": False, "system": False},
    {"key": "safe_drop_confirmed_at", "label": "Safe Drop Confirmed At", "export": False, "system": True},
    {"key": "schema_name", "label": "Schema Name", "export": False, "system": True},
    {"key": "custom_fields", "label": "Extra Master Columns (JSONB)", "export": False, "system": True},
    {"key": "metadata", "label": "Metadata", "export": False, "system": True},
    {"key": "audit_timestamps", "label": "Audit History", "export": False, "system": True},
    {"key": "parent_booking_id", "label": "Amended From Booking ID", "export": False, "system": True},
    {"key": "service_provider_id", "label": "Organisation ID", "export": False, "system": True},
    {"key": "id", "label": "Booking ID", "export": False, "system": True},
]

_SYSTEM_ENUM_OR_LOCKED_KEYS = frozenset({
    "id",
    "booking_number",
    "service_provider_id",
    "customer_id",
    "booking_type",
    "service_type",
    "status",
    "schema_name",
    "parent_booking_id",
})


def _jf(
    key: str,
    label: str,
    data_type: str = "TEXT",
    field_type: CustomFieldType = "text",
    *,
    export: bool = True,
    supports_allowed: bool = True,
    is_array_item: bool = False,
    system: bool = False,
) -> Dict[str, Any]:
    return {
        "key": key,
        "label": label,
        "data_type": data_type,
        "field_type": field_type,
        "export": export,
        "supports_allowed": supports_allowed,
        "is_array_item": is_array_item,
        "system": system,
    }


_JSONB_SUBFIELD_SPECS: Dict[str, List[Dict[str, Any]]] = {
    "route_info": [
        _jf("pickup_address", "Pickup Address", "TEXT", "text"),
        _jf("drop_address", "Drop Address", "TEXT", "text"),
        _jf("count", "Passenger Count", "INTEGER", "number", export=False),
        _jf("name", "Primary Passenger / Contact Name", "TEXT", "text", export=False),
        _jf("phone", "Primary Passenger / Contact Phone", "TEXT", "text", export=False),
        _jf("material", "Primary Cargo Material", "TEXT", "text", export=False),
        _jf("weight_kg", "Total Cargo Weight (kg)", "NUMBER", "number", export=False),
        _jf("passengers[].name", "Passenger Name", "TEXT", "text", is_array_item=True),
        _jf("passengers[].phone", "Passenger Phone", "TEXT", "text", is_array_item=True),
        _jf("passengers[].email", "Passenger Email", "TEXT", "text", export=False, is_array_item=True),
        _jf("passengers[].employee_id", "Passenger Employee ID", "TEXT", "text", export=False, is_array_item=True),
        _jf("passengers[].boarding_pin", "Passenger Boarding PIN", "VARCHAR(8)", "text", export=False, supports_allowed=False, is_array_item=True),
        _jf("passengers[].pickup_address", "Passenger Pickup Address", "TEXT", "text", export=False, is_array_item=True),
        _jf("passengers[].drop_address", "Passenger Drop Address", "TEXT", "text", export=False, is_array_item=True),
        _jf("cargo_items[].material", "Cargo Item Material", "TEXT", "text", is_array_item=True),
        _jf("cargo_items[].weight_kg", "Cargo Item Weight (kg)", "NUMBER", "number", is_array_item=True),
        _jf("cargo_items[].quantity", "Cargo Item Quantity", "NUMBER", "number", export=False, is_array_item=True),
        _jf("cargo_items[].notes", "Cargo Item Notes", "TEXT", "text", export=False, is_array_item=True),
    ],
    "vehicle_requirements": [
        _jf("vehicle_type", "Vehicle Type", "TEXT", "text"),
        _jf("min_capacity", "Minimum Seat / Load Capacity", "NUMBER", "number"),
        _jf("body_type", "Vehicle Body Type", "TEXT", "text"),
        _jf("ac_required", "AC Required", "BOOLEAN", "boolean", supports_allowed=False),
        _jf("category", "Vehicle Category", "TEXT", "text"),
        _jf("notes", "Vehicle Notes", "TEXT", "text", export=False),
    ],
    "driver_requirements": [
        _jf("license_class", "Licence Class", "TEXT", "text"),
        _jf("language", "Driver Language", "TEXT", "text"),
        _jf("uniform_required", "Uniform Required", "BOOLEAN", "boolean", supports_allowed=False),
        _jf("badge_required", "Badge Required", "BOOLEAN", "boolean", supports_allowed=False),
        _jf("notes", "Driver Notes", "TEXT", "text", export=False),
    ],
    "stops": [
        _jf("seq", "Stop Sequence", "INTEGER", "number", supports_allowed=False, is_array_item=True),
        _jf("stop_type", "Stop Type (PICKUP / DROP)", "TEXT", "select", is_array_item=True),
        _jf("address", "Stop Address", "TEXT", "text", is_array_item=True),
        _jf("lat", "Stop Latitude", "NUMBER", "number", export=False, supports_allowed=False, is_array_item=True),
        _jf("lng", "Stop Longitude", "NUMBER", "number", export=False, supports_allowed=False, is_array_item=True),
        _jf("contact_name", "Stop Contact Name", "TEXT", "text", is_array_item=True),
        _jf("contact_phone", "Stop Contact Phone", "TEXT", "text", is_array_item=True),
        _jf("employee_id", "Stop Employee ID", "TEXT", "text", export=False, is_array_item=True),
        _jf("boarding_pin", "Stop Boarding PIN", "VARCHAR(8)", "text", export=False, supports_allowed=False, is_array_item=True),
        _jf("status", "Stop Status", "TEXT", "text", is_array_item=True),
        _jf("arrived_at", "Stop Arrived At", "TIMESTAMPTZ", "date", export=False, supports_allowed=False, is_array_item=True),
        _jf("boarded_at", "Stop Boarded At", "TIMESTAMPTZ", "date", export=False, supports_allowed=False, is_array_item=True),
        _jf("dropped_at", "Stop Dropped At", "TIMESTAMPTZ", "date", export=False, supports_allowed=False, is_array_item=True),
        _jf("delivered_at", "Stop Delivered At", "TIMESTAMPTZ", "date", export=False, supports_allowed=False, is_array_item=True),
        _jf("pod_url", "Stop POD URL", "TEXT", "text", export=False, supports_allowed=False, is_array_item=True),
        _jf("notes", "Stop Notes", "TEXT", "text", export=False, is_array_item=True),
    ],
    "metadata": [
        _jf("captain_request_id", "Captain Request ID", "UUID", "text", export=False, supports_allowed=False, system=True),
        _jf("captain_request_number", "Captain Request #", "TEXT", "text", export=False, supports_allowed=False, system=True),
        _jf("captain_status", "Captain Status", "TEXT", "text", export=False, supports_allowed=False, system=True),
        _jf("captain_name", "Captain Name", "TEXT", "text", export=False, supports_allowed=False, system=True),
        _jf("captain_phone", "Captain Phone", "TEXT", "text", export=False, supports_allowed=False, system=True),
    ],
    "audit_timestamps": [
        _jf("event", "Audit Event Name", "TEXT", "text", export=False, supports_allowed=False, is_array_item=True, system=True),
        _jf("at", "Audit Event Timestamp", "TIMESTAMPTZ", "date", export=False, supports_allowed=False, is_array_item=True, system=True),
        _jf("user_id", "Audit Actor User ID", "UUID", "text", export=False, supports_allowed=False, is_array_item=True, system=True),
    ],
    "weekdays": [
        _jf("weekday_index", "Scheduled Weekday (0-6)", "INTEGER", "number", export=False, is_array_item=True),
    ],
}


def _jsonb_path(parent_key: str, sub_key: str, *, is_array_item: bool) -> str:
    if sub_key == "weekday_index":
        return "weekdays[]"
    if parent_key in ("stops", "audit_timestamps") and is_array_item:
        return f"{parent_key}[].{sub_key}"
    return f"{parent_key}.{sub_key}"


def master_sheet_partner_id(organisation_id: uuid.UUID) -> uuid.UUID:
    return uuid.uuid5(organisation_id, "master-sheet")


def _describe_db_column(col: Any) -> tuple[str, CustomFieldType, bool]:
    """Return (db_type_label, ui_field_type, supports_allowed_rules) from SQLAlchemy column type."""
    col_type = col.type
    cls_name = type(col_type).__name__.upper()
    col_key = str(col.key)

    if cls_name == "UUID":
        return "UUID", "text", False
    if cls_name == "BOOLEAN":
        return "BOOLEAN", "boolean", False
    if cls_name == "DATETIME":
        return "TIMESTAMPTZ", "date", False
    if cls_name == "INTEGER":
        return "INTEGER", "number", col_key not in _SYSTEM_ENUM_OR_LOCKED_KEYS
    if cls_name == "JSONB":
        return "JSONB", "text", False
    if cls_name == "ENUM":
        return f"ENUM({getattr(col_type, 'name', col_key)})", "select", False
    if cls_name == "TEXT":
        return "TEXT", "text", col_key not in _SYSTEM_ENUM_OR_LOCKED_KEYS
    length = getattr(col_type, "length", None)
    db_type = f"VARCHAR({length})" if length else cls_name
    return db_type, "text", col_key not in _SYSTEM_ENUM_OR_LOCKED_KEYS


def _custom_supports_allowed_rules(field: CustomFieldDefinition) -> bool:
    if field.type == "boolean":
        return False
    if (field.field_mode or ("REQUIRED" if field.required else "OPTIONAL")) == "CALCULATED":
        return False
    return True


def _clean_values(values: List[str]) -> List[str]:
    seen: set[str] = set()
    cleaned: List[str] = []
    for raw in values:
        item = str(raw).strip()
        if not item:
            continue
        low = item.lower()
        if low not in seen:
            seen.add(low)
            cleaned.append(item)
    return cleaned


def _db_column_specs() -> List[Dict[str, Any]]:
    meta_by_key = {item["key"]: item for item in _DB_COLUMN_METADATA}
    ordered_keys = [item["key"] for item in _DB_COLUMN_METADATA]
    remaining_keys = [col.key for col in Booking.__table__.columns if col.key not in meta_by_key]
    specs: List[Dict[str, Any]] = []
    for key in [*ordered_keys, *remaining_keys]:
        col = Booking.__table__.columns.get(key)
        if col is None:
            continue
        meta = meta_by_key.get(key, {})
        db_type, field_type, supports_allowed = _describe_db_column(col)
        specs.append({
            "key": key,
            "label": meta.get("label") or key.replace("_", " ").title(),
            "db_type": db_type,
            "field_type": field_type,
            "use_in_export": bool(meta.get("export", False)),
            "supports_allowed_rules": supports_allowed,
            "service_configurable": bool(meta.get("service_key")),
            "service_field_key": meta.get("service_key"),
            "system_managed": bool(meta.get("system", key not in meta_by_key)),
            "json_fields": _JSONB_SUBFIELD_SPECS.get(key, []),
        })
    return specs


async def _get_master_sheet_row(
    db: AsyncSession,
    organisation_id: uuid.UUID,
) -> BookingFieldSchema | None:
    partner_id = master_sheet_partner_id(organisation_id)
    return (
        await db.execute(
            select(BookingFieldSchema).where(
                BookingFieldSchema.organisation_id == organisation_id,
                BookingFieldSchema.schema_scope == "ORG_SELF",
                BookingFieldSchema.partner_id == partner_id,
            )
        )
    ).scalars().first()


async def get_master_sheet(
    db: AsyncSession,
    organisation_id: uuid.UUID,
) -> MasterSheetResponse:
    row = await _get_master_sheet_row(db, organisation_id)
    saved_db_cols: Dict[str, Dict[str, Any]] = {}
    saved_custom: List[CustomFieldDefinition] = []
    if row is not None:
        raw_std = row.standard_fields if isinstance(row.standard_fields, dict) else {}
        saved_db_cols = raw_std.get("columns", {}) if isinstance(raw_std.get("columns"), dict) else {}
        for item in row.custom_fields or []:
            saved_custom.append(CustomFieldDefinition.model_validate(item))

    columns: List[MasterSheetColumnResponse] = []
    for spec in _db_column_specs():
        saved = saved_db_cols.get(spec["key"]) or {}
        saved_jf = saved.get("json_fields") if isinstance(saved.get("json_fields"), dict) else {}
        supports_allowed = spec["supports_allowed_rules"]
        if spec["key"] == "custom_fields":
            jf_items = [
                MasterSheetJsonFieldResponse(
                    key=cf.key,
                    path=f"custom_fields.{cf.key}",
                    label=cf.label,
                    data_type=f"CUSTOM ({cf.type.upper()})",
                    field_type=cf.type,
                    use_in_export=bool(cf.use_in_export),
                    supports_allowed_rules=_custom_supports_allowed_rules(cf),
                    allowed=cf.allowed if _custom_supports_allowed_rules(cf) else [],
                    not_allowed=cf.not_allowed if _custom_supports_allowed_rules(cf) else [],
                    is_array_item=False,
                    system_managed=False,
                )
                for cf in saved_custom
            ]
        else:
            jf_items = []
            for sub in spec.get("json_fields", []):
                sub_saved = saved_jf.get(sub["key"]) if isinstance(saved_jf.get(sub["key"]), dict) else {}
                sub_supports = bool(sub["supports_allowed"])
                jf_items.append(
                    MasterSheetJsonFieldResponse(
                        key=sub["key"],
                        path=_jsonb_path(spec["key"], sub["key"], is_array_item=bool(sub["is_array_item"])),
                        label=str(sub_saved.get("label") or sub["label"]),
                        data_type=sub["data_type"],
                        field_type=sub["field_type"],
                        use_in_export=bool(sub_saved.get("use_in_export", sub["export"])),
                        supports_allowed_rules=sub_supports,
                        allowed=_clean_values(sub_saved.get("allowed", [])) if sub_supports else [],
                        not_allowed=_clean_values(sub_saved.get("not_allowed", [])) if sub_supports else [],
                        is_array_item=bool(sub["is_array_item"]),
                        system_managed=bool(sub["system"]),
                    )
                )
        columns.append(
            MasterSheetColumnResponse(
                key=spec["key"],
                label=str(saved.get("label") or spec["label"]),
                db_type=spec["db_type"],
                field_type=spec["field_type"],
                source="DATABASE",
                use_in_export=bool(saved.get("use_in_export", spec["use_in_export"])),
                supports_allowed_rules=supports_allowed,
                allowed=_clean_values(saved.get("allowed", [])) if supports_allowed else [],
                not_allowed=_clean_values(saved.get("not_allowed", [])) if supports_allowed else [],
                field_mode="OPTIONAL",
                service_configurable=spec["service_configurable"],
                service_field_key=spec["service_field_key"],
                system_managed=spec["system_managed"],
                json_fields=jf_items,
            )
        )

    for cf in saved_custom:
        supports_allowed = _custom_supports_allowed_rules(cf)
        mode = cf.field_mode or ("REQUIRED" if cf.required else "OPTIONAL")
        columns.append(
            MasterSheetColumnResponse(
                key=cf.key,
                label=cf.label,
                db_type=f"CUSTOM ({cf.type.upper()})",
                field_type=cf.type,
                source="CUSTOM",
                use_in_export=bool(cf.use_in_export),
                supports_allowed_rules=supports_allowed,
                allowed=cf.allowed if supports_allowed else [],
                not_allowed=cf.not_allowed if supports_allowed else [],
                field_mode=mode,
                service_configurable=True,
                service_field_key=cf.key,
                system_managed=False,
            )
        )

    return MasterSheetResponse(table_name="bookings", columns=columns)


async def upsert_master_sheet(
    db: AsyncSession,
    organisation_id: uuid.UUID,
    payload: MasterSheetUpsert,
) -> MasterSheetResponse:
    from app.modules.operations.bookings.services_catalog import OrganisationService

    specs = {spec["key"]: spec for spec in _db_column_specs()}
    db_config_map: Dict[str, Dict[str, Any]] = {}
    for col_upd in payload.database_columns:
        spec = specs.get(col_upd.key)
        if spec is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Unknown booking database column '{col_upd.key}'",
            )
        allowed = _clean_values(col_upd.allowed)
        not_allowed = _clean_values(col_upd.not_allowed)
        if not spec["supports_allowed_rules"] and (allowed or not_allowed):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Allowed/Not Allowed rules are not supported for database column '{col_upd.key}' ({spec['db_type']})",
            )
        overlap = {v.lower() for v in allowed} & {v.lower() for v in not_allowed}
        if overlap:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"'{col_upd.key}' has overlapping allowed and not_allowed values",
            )
        jf_specs = {sub["key"]: sub for sub in spec.get("json_fields", [])}
        jf_map: Dict[str, Dict[str, Any]] = {}
        for jf_upd in col_upd.json_fields:
            sub_spec = jf_specs.get(jf_upd.key)
            if sub_spec is None:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=f"Unknown JSONB field '{jf_upd.key}' for column '{col_upd.key}'",
                )
            jf_allowed = _clean_values(jf_upd.allowed)
            jf_not_allowed = _clean_values(jf_upd.not_allowed)
            if not sub_spec["supports_allowed"] and (jf_allowed or jf_not_allowed):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=f"Allowed/Not Allowed rules are not supported for JSONB field '{col_upd.key}.{jf_upd.key}' ({sub_spec['data_type']})",
                )
            jf_overlap = {v.lower() for v in jf_allowed} & {v.lower() for v in jf_not_allowed}
            if jf_overlap:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=f"'{col_upd.key}.{jf_upd.key}' has overlapping allowed and not_allowed values",
                )
            jf_map[jf_upd.key] = {
                "label": (jf_upd.label or sub_spec["label"]).strip(),
                "use_in_export": bool(jf_upd.use_in_export),
                "allowed": jf_allowed,
                "not_allowed": jf_not_allowed,
            }
        db_config_map[col_upd.key] = {
            "label": (col_upd.label or spec["label"]).strip(),
            "use_in_export": bool(col_upd.use_in_export),
            "allowed": allowed,
            "not_allowed": not_allowed,
            **({"json_fields": jf_map} if jf_map else {}),
        }

    custom_by_key: Dict[str, Dict[str, Any]] = {}
    clean_custom: List[Dict[str, Any]] = []
    for cf in payload.custom_columns:
        if cf.key in specs:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Key '{cf.key}' already exists on the bookings table",
            )
        if cf.key in custom_by_key:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Duplicate Master Sheet column key '{cf.key}'",
            )
        supports_allowed = _custom_supports_allowed_rules(cf)
        if not supports_allowed and (cf.allowed or cf.not_allowed):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Allowed/Not Allowed values are not supported for '{cf.label}' ({cf.type})",
            )
        dumped = cf.model_dump(exclude={"locked"})
        if not supports_allowed:
            dumped["allowed"] = []
            dumped["not_allowed"] = []
        custom_by_key[cf.key] = dumped
        clean_custom.append(dumped)

    row = await _get_master_sheet_row(db, organisation_id)
    if row is None:
        row = BookingFieldSchema(
            organisation_id=organisation_id,
            schema_scope="ORG_SELF",
            partner_id=master_sheet_partner_id(organisation_id),
            schema_name=MASTER_SHEET_SCHEMA_NAME,
            preset_type="CUSTOM",
            standard_fields={"columns": db_config_map},
            custom_fields=clean_custom,
            is_active=True,
        )
        db.add(row)
    else:
        row.standard_fields = {"columns": db_config_map}
        row.custom_fields = clean_custom
        row.is_active = True

    # Keep all service custom fields synced to Master Sheet definitions (preserving per-service mode).
    services = (
        await db.execute(
            select(OrganisationService).where(OrganisationService.organisation_id == organisation_id)
        )
    ).scalars().all()
    for svc in services:
        synced_fields: List[Dict[str, Any]] = []
        for existing in svc.custom_fields or []:
            key = existing.get("key")
            if key in custom_by_key:
                master_def = custom_by_key[key]
                mode = existing.get("field_mode") or master_def.get("field_mode") or "OPTIONAL"
                if master_def.get("field_mode") == "CALCULATED":
                    mode = "CALCULATED"
                synced_fields.append({
                    **master_def,
                    "field_mode": mode,
                    "required": mode == "REQUIRED",
                })
        svc.custom_fields = synced_fields

    await db.commit()
    return await get_master_sheet(db, organisation_id)


async def get_master_sheet_custom_columns(
    db: AsyncSession,
    organisation_id: uuid.UUID,
) -> Dict[str, CustomFieldDefinition]:
    row = await _get_master_sheet_row(db, organisation_id)
    if row is None:
        return {}
    out: Dict[str, CustomFieldDefinition] = {}
    for item in row.custom_fields or []:
        parsed = CustomFieldDefinition.model_validate(item)
        out[parsed.key] = parsed
    return out


def _enforce_value_rule(raw_val: Any, label: str, rule: Dict[str, Any]) -> None:
    if raw_val is None or isinstance(raw_val, (dict, list)):
        return
    text = str(raw_val).strip()
    if not text:
        return
    low = text.lower()
    not_allowed = [str(v).strip() for v in (rule.get("not_allowed") or []) if str(v).strip()]
    if any(item.lower() == low for item in not_allowed):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Value '{text}' is not allowed for '{label}'.",
        )
    allowed = [str(v).strip() for v in (rule.get("allowed") or []) if str(v).strip()]
    if allowed and not any(item.lower() == low for item in allowed):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Value '{text}' for '{label}' must be one of: {', '.join(allowed)}.",
        )


def _iter_json_path_values(container: Any, sub_key: str) -> List[Any]:
    if sub_key == "weekday_index":
        return container if isinstance(container, list) else []
    if "[]." in sub_key:
        arr_key, leaf_key = sub_key.split("[].", 1)
        items = container.get(arr_key) if isinstance(container, dict) else None
        if not isinstance(items, list):
            return []
        return [item.get(leaf_key) for item in items if isinstance(item, dict)]
    if isinstance(container, list):
        return [item.get(sub_key) for item in container if isinstance(item, dict)]
    if isinstance(container, dict):
        return [container.get(sub_key)]
    return []


async def validate_master_db_column_rules(
    db: AsyncSession,
    organisation_id: uuid.UUID,
    values: Dict[str, Any],
) -> None:
    """Enforce software-level allowed / not_allowed rules on booking DB and JSONB subfield columns."""
    row = await _get_master_sheet_row(db, organisation_id)
    if row is None or not isinstance(row.standard_fields, dict):
        return
    cols = row.standard_fields.get("columns")
    if not isinstance(cols, dict):
        return

    for db_key, rule in cols.items():
        if not isinstance(rule, dict):
            continue
        raw_val = values.get(db_key)
        _enforce_value_rule(raw_val, str(rule.get("label") or db_key), rule)
        jf_rules = rule.get("json_fields")
        if isinstance(jf_rules, dict) and raw_val is not None:
            for sub_key, sub_rule in jf_rules.items():
                if not isinstance(sub_rule, dict):
                    continue
                sub_label = str(sub_rule.get("label") or f"{db_key}.{sub_key}")
                for item_val in _iter_json_path_values(raw_val, sub_key):
                    _enforce_value_rule(item_val, sub_label, sub_rule)
