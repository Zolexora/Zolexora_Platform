"""Master Sheet backed directly by the bookings DB table and org column metadata."""
import uuid
from typing import Any, Dict, List, Optional

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.operations.booking_field_schemas.models import BookingFieldSchema
from app.modules.operations.booking_field_schemas.formula_engine import (
    FormulaError,
    evaluate_formula_map,
    topological_sort_formulas,
)
from app.modules.operations.booking_field_schemas.schemas import (
    CalculationFormula,
    CustomFieldDefinition,
    CustomFieldType,
    MasterSheetCategory,
    MasterSheetColumnResponse,
    MasterSheetJsonFieldResponse,
    MasterSheetMergedColumn,
    MasterSheetResponse,
    MasterSheetUpsert,
    RateCardFactorField,
    RateCardRole,
)
from app.modules.operations.bookings.models import Booking

MASTER_SHEET_SCHEMA_NAME = "__MASTER_SHEET__"
MASTER_SHEET_SCHEMA_NAMES_BY_CATEGORY: Dict[str, str] = {
    "PASSENGER": "__MASTER_SHEET_PASSENGER__",
    "CARGO": "__MASTER_SHEET_CARGO__",
}
MASTER_SHEET_PRESET_BY_CATEGORY: Dict[str, str] = {
    "PASSENGER": "PASSENGER_STANDARD",
    "CARGO": "CARGO_STANDARD",
}
MASTER_SHEET_SCHEMA_NAMES = frozenset({
    MASTER_SHEET_SCHEMA_NAME,
    *MASTER_SHEET_SCHEMA_NAMES_BY_CATEGORY.values(),
})
_PASSENGER_ONLY_DB_KEYS = frozenset({"escort_required", "escort_guard_name", "boarding_pin"})
_CARGO_ONLY_DB_KEYS = frozenset({"eway_bill_number", "eway_bill_valid_until", "safe_drop_confirmed_at"})

_DB_COLUMN_METADATA: List[Dict[str, Any]] = [
    {"key": "booking_number", "label": "Booking #", "export": True, "system": True},
    {"key": "customer_id", "label": "Customer / Client", "export": True, "system": False},
    {"key": "booking_type", "label": "Service Code", "export": True, "system": False},
    {"key": "service_type", "label": "Service Category", "export": True, "system": True},
    {"key": "status", "label": "Booking Status", "export": True, "system": True},
    {"key": "duty_start_time", "label": "Duty Start Time", "export": True, "system": False, "service_key": "duty_start_time"},
    {"key": "duty_end_time", "label": "Duty End Time", "export": True, "system": False, "service_key": "duty_end_time"},
    {"key": "route_info", "label": "Route & Passenger / Cargo", "export": True, "system": False, "service_key": "route_info"},
    {"key": "rate_card_version_id", "label": "Rate-Card Version", "export": False, "system": True},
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
    {"key": "organisation_id", "label": "Organisation ID", "export": False, "system": True},
    {"key": "id", "label": "Booking ID", "export": False, "system": True},
]

_SYSTEM_ENUM_OR_LOCKED_KEYS = frozenset({
    "id",
    "booking_number",
    "organisation_id",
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
    group: str = "General",
    description: str = "",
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
        "group": group,
        "description": description,
        "export": export,
        "supports_allowed": supports_allowed,
        "is_array_item": is_array_item,
        "system": system,
    }


_PASSENGER_ROUTE_INFO_SUBFIELDS: List[Dict[str, Any]] = [
    _jf(
        "route_code",
        "Route Code",
        "TEXT",
        "text",
        group="Route",
        description="Fixed route identifier for routed or recurring passenger shuttle trips.",
    ),
    _jf(
        "start_odometer",
        "Duty Start Odometer (km)",
        "NUMBER",
        "number",
        group="Odometer",
        description="Vehicle odometer reading recorded at trip / duty start.",
        supports_allowed=False,
    ),
    _jf(
        "end_odometer",
        "Duty End Odometer (km)",
        "NUMBER",
        "number",
        group="Odometer",
        description="Vehicle odometer reading recorded at trip / duty end.",
        supports_allowed=False,
    ),
    _jf(
        "count",
        "Passenger Count",
        "INTEGER",
        "number",
        group="Computed",
        description="Auto-computed total passengers from route_info.passengers[].",
        export=False,
        system=True,
    ),
    _jf(
        "passengers[].name",
        "Passenger Name",
        "TEXT",
        "text",
        group="Passenger",
        description="Full name of the passenger.",
        is_array_item=True,
    ),
    _jf(
        "passengers[].gender",
        "Passenger Gender",
        "TEXT",
        "select",
        group="Passenger",
        description="Passenger gender (e.g., FEMALE, MALE, OTHER) for safety & escort planning.",
        is_array_item=True,
    ),
    _jf(
        "passengers[].phone",
        "Passenger Phone",
        "TEXT",
        "text",
        group="Passenger",
        description="Passenger contact phone for driver coordination and trip tracking alerts.",
        is_array_item=True,
    ),
    _jf(
        "passengers[].email",
        "Passenger Email",
        "TEXT",
        "text",
        group="Passenger",
        description="Optional email address for booking confirmation & alerts.",
        export=False,
        is_array_item=True,
    ),
    _jf(
        "passengers[].employee_id",
        "Passenger Employee ID",
        "TEXT",
        "text",
        group="Passenger",
        description="Client employee / staff ID used for shift rostering & billing reconciliation.",
        export=False,
        is_array_item=True,
    ),
    _jf(
        "passengers[].boarding_pin",
        "Passenger Boarding PIN",
        "VARCHAR(8)",
        "text",
        group="Passenger",
        description="Per-passenger boarding verification PIN.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "passengers[].pickup_address",
        "Passenger Pickup Address",
        "TEXT",
        "text",
        group="Passenger",
        description="Boarding pickup address specific to this passenger.",
        is_array_item=True,
    ),
    _jf(
        "passengers[].pickup_lat",
        "Passenger Pickup Latitude",
        "NUMBER",
        "number",
        group="Passenger",
        description="GPS latitude of this passenger's pickup location.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "passengers[].pickup_lng",
        "Passenger Pickup Longitude",
        "NUMBER",
        "number",
        group="Passenger",
        description="GPS longitude of this passenger's pickup location.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "passengers[].drop_address",
        "Passenger Drop Address",
        "TEXT",
        "text",
        group="Passenger",
        description="Alighting drop address specific to this passenger.",
        is_array_item=True,
    ),
    _jf(
        "passengers[].drop_lat",
        "Passenger Drop Latitude",
        "NUMBER",
        "number",
        group="Passenger",
        description="GPS latitude of this passenger's drop location.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "passengers[].drop_lng",
        "Passenger Drop Longitude",
        "NUMBER",
        "number",
        group="Passenger",
        description="GPS longitude of this passenger's drop location.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "passengers[].actual_pickup_time",
        "Passenger Actual Pickup Time",
        "TIMESTAMPTZ",
        "date",
        group="Passenger",
        description="Actual timestamp when this passenger boarded the cab.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "passengers[].actual_drop_time",
        "Passenger Actual Drop Time",
        "TIMESTAMPTZ",
        "date",
        group="Passenger",
        description="Actual timestamp when this passenger was dropped off.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "passengers[].start_odometer",
        "Passenger Boarding Odometer (km)",
        "NUMBER",
        "number",
        group="Odometer",
        description="Vehicle odometer reading when this passenger boarded.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "passengers[].end_odometer",
        "Passenger Drop Odometer (km)",
        "NUMBER",
        "number",
        group="Odometer",
        description="Vehicle odometer reading when this passenger was dropped off.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
]

_CARGO_ROUTE_INFO_SUBFIELDS: List[Dict[str, Any]] = [
    _jf(
        "route_code",
        "Route Code",
        "TEXT",
        "text",
        group="Route",
        description="Fixed route identifier for routed cargo lane / milk-run trips.",
    ),
    _jf(
        "start_odometer",
        "Duty Start Odometer (km)",
        "NUMBER",
        "number",
        group="Odometer",
        description="Vehicle odometer reading recorded at trip / duty start.",
        supports_allowed=False,
    ),
    _jf(
        "end_odometer",
        "Duty End Odometer (km)",
        "NUMBER",
        "number",
        group="Odometer",
        description="Vehicle odometer reading recorded at trip / duty end.",
        supports_allowed=False,
    ),
    _jf(
        "material",
        "Summary Cargo Material",
        "TEXT",
        "text",
        group="Computed",
        description="Auto-joined material summary across route_info.cargo_items[].",
        export=False,
        system=True,
    ),
    _jf(
        "weight_kg",
        "Total Cargo Weight (kg)",
        "NUMBER",
        "number",
        group="Computed",
        description="Auto-summed weight in kg across route_info.cargo_items[].",
        export=False,
        system=True,
    ),
    _jf(
        "cargo_items[].material",
        "Cargo Item Material",
        "TEXT",
        "text",
        group="Cargo Item",
        description="Commodity / material name for this cargo line item.",
        is_array_item=True,
    ),
    _jf(
        "cargo_items[].weight_kg",
        "Cargo Item Weight (kg)",
        "NUMBER",
        "number",
        group="Cargo Item",
        description="Weight of this cargo item in kg (summed into route_info.weight_kg).",
        is_array_item=True,
    ),
    _jf(
        "cargo_items[].quantity",
        "Cargo Item Quantity",
        "NUMBER",
        "number",
        group="Cargo Item",
        description="Optional package / box / pallet count for this cargo item.",
        export=False,
        is_array_item=True,
    ),
    _jf(
        "cargo_items[].notes",
        "Cargo Item Notes",
        "TEXT",
        "text",
        group="Cargo Item",
        description="Special handling or packaging notes for this cargo item.",
        export=False,
        is_array_item=True,
    ),
    _jf(
        "cargo_items[].pickup_address",
        "Item Pickup Address",
        "TEXT",
        "text",
        group="Cargo Item",
        description="Origin warehouse / dock pickup address for this cargo item.",
        is_array_item=True,
    ),
    _jf(
        "cargo_items[].pickup_lat",
        "Item Pickup Latitude",
        "NUMBER",
        "number",
        group="Cargo Item",
        description="GPS latitude of this cargo item's pickup point.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "cargo_items[].pickup_lng",
        "Item Pickup Longitude",
        "NUMBER",
        "number",
        group="Cargo Item",
        description="GPS longitude of this cargo item's pickup point.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "cargo_items[].drop_address",
        "Item Drop Address",
        "TEXT",
        "text",
        group="Cargo Item",
        description="Destination warehouse / consignee drop address for this cargo item.",
        is_array_item=True,
    ),
    _jf(
        "cargo_items[].drop_lat",
        "Item Drop Latitude",
        "NUMBER",
        "number",
        group="Cargo Item",
        description="GPS latitude of this cargo item's drop point.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "cargo_items[].drop_lng",
        "Item Drop Longitude",
        "NUMBER",
        "number",
        group="Cargo Item",
        description="GPS longitude of this cargo item's drop point.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "cargo_items[].actual_pickup_time",
        "Item Actual Pickup Time",
        "TIMESTAMPTZ",
        "date",
        group="Cargo Item",
        description="Actual timestamp when this cargo item was loaded / picked up.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "cargo_items[].actual_drop_time",
        "Item Actual Drop Time",
        "TIMESTAMPTZ",
        "date",
        group="Cargo Item",
        description="Actual timestamp when this cargo item was unloaded / delivered.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "cargo_items[].start_odometer",
        "Item Pickup Odometer (km)",
        "NUMBER",
        "number",
        group="Odometer",
        description="Vehicle odometer reading when this cargo item was picked up.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
    _jf(
        "cargo_items[].end_odometer",
        "Item Delivery Odometer (km)",
        "NUMBER",
        "number",
        group="Odometer",
        description="Vehicle odometer reading when this cargo item was delivered.",
        export=False,
        supports_allowed=False,
        is_array_item=True,
    ),
]


_JSONB_SUBFIELD_SPECS: Dict[str, List[Dict[str, Any]]] = {
    "route_info": _PASSENGER_ROUTE_INFO_SUBFIELDS,
    "vehicle_requirements": [
        _jf("vehicle_type", "Vehicle Type", "TEXT", "text", group="Vehicle", description="Requested vehicle model/segment (e.g., SEDAN, SUV, 32FT_MXL)."),
        _jf("min_capacity", "Minimum Seat / Load Capacity", "NUMBER", "number", group="Vehicle", description="Minimum passenger seats or payload capacity required."),
        _jf("body_type", "Vehicle Body Type", "TEXT", "text", group="Vehicle", description="Requested vehicle body type (e.g., Closed, Open, Reefer)."),
        _jf("ac_required", "AC Required", "BOOLEAN", "boolean", group="Vehicle", description="Whether air conditioning is required.", supports_allowed=False),
        _jf("category", "Vehicle Category", "TEXT", "text", group="Vehicle", description="Marketplace vehicle category tag."),
        _jf("vehicle_registration_number", "Vehicle Registration Number", "TEXT", "text", group="Vehicle", description="Specific requested vehicle registration / plate number (if fixed)."),
        _jf("vehicle_owner", "Vehicle Owner", "TEXT", "text", group="Vehicle", description="Requested vehicle ownership type or owner name (e.g., Own Fleet, Vendor, Client)."),
        _jf("notes", "Vehicle Notes", "TEXT", "text", group="Vehicle", description="Additional vehicle requirements for dispatchers.", export=False),
    ],
    "driver_requirements": [
        _jf("license_class", "Licence Class", "TEXT", "text", group="Driver", description="Required driving licence class (e.g., LMV, HMV, Transport)."),
        _jf("language", "Driver Language", "TEXT", "text", group="Driver", description="Preferred spoken language for the driver."),
        _jf("uniform_required", "Uniform Required", "BOOLEAN", "boolean", group="Driver", description="Whether driver uniform is mandatory.", supports_allowed=False),
        _jf("badge_required", "Badge Required", "BOOLEAN", "boolean", group="Driver", description="Whether commercial driver badge is mandatory.", supports_allowed=False),
        _jf("notes", "Driver Notes", "TEXT", "text", group="Driver", description="Additional driver notes.", export=False),
    ],
    "stops": [
        _jf("seq", "Stop Sequence", "INTEGER", "number", group="Stop", description="1-based waypoint sequence number.", supports_allowed=False, is_array_item=True),
        _jf("stop_type", "Stop Type (PICKUP / DROP)", "TEXT", "select", group="Stop", description="Waypoint type: PICKUP or DROP.", is_array_item=True),
        _jf("address", "Stop Address", "TEXT", "text", group="Stop", description="Waypoint street address.", is_array_item=True),
        _jf("lat", "Stop Latitude", "NUMBER", "number", group="Stop", description="GPS latitude of the waypoint.", export=False, supports_allowed=False, is_array_item=True),
        _jf("lng", "Stop Longitude", "NUMBER", "number", group="Stop", description="GPS longitude of the waypoint.", export=False, supports_allowed=False, is_array_item=True),
        _jf("contact_name", "Stop Contact Name", "TEXT", "text", group="Stop", description="Contact or passenger name at this stop.", is_array_item=True),
        _jf("contact_phone", "Stop Contact Phone", "TEXT", "text", group="Stop", description="Contact phone at this stop.", is_array_item=True),
        _jf("employee_id", "Stop Employee ID", "TEXT", "text", group="Stop", description="Employee badge/ID linked to this stop.", export=False, is_array_item=True),
        _jf("boarding_pin", "Stop Boarding PIN", "VARCHAR(8)", "text", group="Stop", description="Boarding OTP verified at this stop.", export=False, supports_allowed=False, is_array_item=True),
        _jf("status", "Stop Status", "TEXT", "text", group="Stop", description="Stop execution state (PENDING, ARRIVED, BOARDED, DROPPED, NO_SHOW, DELIVERED).", is_array_item=True),
        _jf("arrived_at", "Stop Arrived At", "TIMESTAMPTZ", "date", group="Stop", description="Actual arrival time at this stop.", export=False, supports_allowed=False, is_array_item=True),
        _jf("boarded_at", "Stop Boarded At", "TIMESTAMPTZ", "date", group="Stop", description="Actual boarding time at this stop.", export=False, supports_allowed=False, is_array_item=True),
        _jf("dropped_at", "Stop Dropped At", "TIMESTAMPTZ", "date", group="Stop", description="Actual passenger drop time at this stop.", export=False, supports_allowed=False, is_array_item=True),
        _jf("delivered_at", "Stop Delivered At", "TIMESTAMPTZ", "date", group="Stop", description="Actual cargo delivery time at this stop.", export=False, supports_allowed=False, is_array_item=True),
        _jf("pod_url", "Stop POD URL", "TEXT", "text", group="Stop", description="Proof-of-Delivery attachment URL.", export=False, supports_allowed=False, is_array_item=True),
        _jf("notes", "Stop Notes", "TEXT", "text", group="Stop", description="Notes for this waypoint.", export=False, is_array_item=True),
    ],
    "metadata": [
        _jf("captain_request_id", "Captain Request ID", "UUID", "text", group="System", description="Linked YatraaGo / Captain marketplace request UUID.", export=False, supports_allowed=False, system=True),
        _jf("captain_request_number", "Captain Request #", "TEXT", "text", group="System", description="Human-readable reference of the linked Captain request.", export=False, supports_allowed=False, system=True),
        _jf("captain_status", "Captain Status", "TEXT", "text", group="System", description="Synced dispatch status from Captain marketplace.", export=False, supports_allowed=False, system=True),
        _jf("captain_name", "Captain Name", "TEXT", "text", group="System", description="Name of the assigned marketplace captain.", export=False, supports_allowed=False, system=True),
        _jf("captain_phone", "Captain Phone", "TEXT", "text", group="System", description="Phone of the assigned marketplace captain.", export=False, supports_allowed=False, system=True),
    ],
    "audit_timestamps": [
        _jf("event", "Audit Event Name", "TEXT", "text", group="System", description="Lifecycle action (e.g., CREATED, CONFIRMED, CANCELLED).", export=False, supports_allowed=False, is_array_item=True, system=True),
        _jf("at", "Audit Event Timestamp", "TIMESTAMPTZ", "date", group="System", description="UTC timestamp of the audit event.", export=False, supports_allowed=False, is_array_item=True, system=True),
        _jf("user_id", "Audit Actor User ID", "UUID", "text", group="System", description="Actor user UUID.", export=False, supports_allowed=False, is_array_item=True, system=True),
    ],
    "weekdays": [
        _jf("weekday_index", "Scheduled Weekday (0-6)", "INTEGER", "number", group="Roster", description="Day-of-week indices (0=Mon..6=Sun) for recurring rosters.", export=False, is_array_item=True),
    ],
}


def _jsonb_path(parent_key: str, sub_key: str, *, is_array_item: bool) -> str:
    if sub_key == "weekday_index":
        return "weekdays[]"
    if parent_key in ("stops", "audit_timestamps") and is_array_item:
        return f"{parent_key}[].{sub_key}"
    return f"{parent_key}.{sub_key}"


def get_service_configurable_jsonb_paths() -> frozenset[str]:
    """Return every non-system JSONB subfield path under service-configurable booking columns."""
    meta_by_key = {m["key"]: m for m in _DB_COLUMN_METADATA}
    paths: set[str] = set()
    for parent_key, meta in meta_by_key.items():
        if not meta.get("service_key"):
            continue
        sub_lists = (
            (_PASSENGER_ROUTE_INFO_SUBFIELDS, _CARGO_ROUTE_INFO_SUBFIELDS)
            if parent_key == "route_info"
            else (_JSONB_SUBFIELD_SPECS.get(parent_key, []),)
        )
        for subs in sub_lists:
            for sub in subs:
                if not sub.get("system"):
                    paths.add(_jsonb_path(parent_key, sub["key"], is_array_item=bool(sub.get("is_array_item"))))
    return frozenset(paths)


def _normalize_category(category: Optional[str]) -> MasterSheetCategory:
    return "CARGO" if str(category or "").upper() == "CARGO" else "PASSENGER"


def _route_info_subfields_for_category(category: MasterSheetCategory) -> List[Dict[str, Any]]:
    return _CARGO_ROUTE_INFO_SUBFIELDS if category == "CARGO" else _PASSENGER_ROUTE_INFO_SUBFIELDS


def master_sheet_partner_id(organisation_id: uuid.UUID, category: Optional[str] = "PASSENGER") -> uuid.UUID:
    norm = _normalize_category(category)
    seed = "master-sheet-cargo" if norm == "CARGO" else "master-sheet-passenger"
    return uuid.uuid5(organisation_id, seed)


def _legacy_master_sheet_partner_id(organisation_id: uuid.UUID) -> uuid.UUID:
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
    if field.rate_card_role in ("VALUE_STORING", "CALCULATE_VALUE"):
        return False
    if (field.field_mode or ("REQUIRED" if field.required else "OPTIONAL")) == "CALCULATED":
        return False
    return True


def _parse_role(raw: Any) -> RateCardRole:
    return raw if raw in ("NONE", "DECIDING_FACTOR", "VALUE_STORING", "CALCULATE_VALUE") else "NONE"


def _parse_formula(raw: Any) -> Optional[CalculationFormula]:
    if not isinstance(raw, dict):
        return None
    try:
        return CalculationFormula.model_validate(raw)
    except Exception:
        return None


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


def _db_column_specs(category: Optional[str] = None) -> List[Dict[str, Any]]:
    norm = _normalize_category(category) if category is not None else None
    excluded_keys = (
        _CARGO_ONLY_DB_KEYS
        if norm == "PASSENGER"
        else (_PASSENGER_ONLY_DB_KEYS if norm == "CARGO" else frozenset())
    )
    meta_by_key = {item["key"]: item for item in _DB_COLUMN_METADATA}
    ordered_keys = [item["key"] for item in _DB_COLUMN_METADATA]
    column_aliases = {"customer_id": "party_id"}
    aliased_db_cols = set(column_aliases.values())
    remaining_keys = [
        col.key for col in Booking.__table__.columns
        if col.key not in meta_by_key and col.key not in aliased_db_cols
    ]
    specs: List[Dict[str, Any]] = []
    for key in [*ordered_keys, *remaining_keys]:
        if key in excluded_keys:
            continue
        col = Booking.__table__.columns.get(column_aliases.get(key, key))
        if col is None:
            continue
        meta = meta_by_key.get(key, {})
        db_type, field_type, supports_allowed = _describe_db_column(col)
        json_fields = (
            _route_info_subfields_for_category(norm or "PASSENGER")
            if key == "route_info"
            else _JSONB_SUBFIELD_SPECS.get(key, [])
        )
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
            "json_fields": json_fields,
        })
    return specs


async def _get_master_sheet_row(
    db: AsyncSession,
    organisation_id: uuid.UUID,
    category: Optional[str] = "PASSENGER",
) -> BookingFieldSchema | None:
    partner_id = master_sheet_partner_id(organisation_id, category)
    row = (
        await db.execute(
            select(BookingFieldSchema).where(
                BookingFieldSchema.organisation_id == organisation_id,
                BookingFieldSchema.schema_scope == "ORG_SELF",
                BookingFieldSchema.partner_id == partner_id,
            )
        )
    ).scalars().first()
    if row is not None:
        return row
    legacy_id = _legacy_master_sheet_partner_id(organisation_id)
    return (
        await db.execute(
            select(BookingFieldSchema).where(
                BookingFieldSchema.organisation_id == organisation_id,
                BookingFieldSchema.schema_scope == "ORG_SELF",
                BookingFieldSchema.partner_id == legacy_id,
            )
        )
    ).scalars().first()


async def get_master_sheet(
    db: AsyncSession,
    organisation_id: uuid.UUID,
    category: str = "PASSENGER",
) -> MasterSheetResponse:
    norm = _normalize_category(category)
    row = await _get_master_sheet_row(db, organisation_id, norm)
    saved_db_cols: Dict[str, Dict[str, Any]] = {}
    saved_col_order: List[str] = []
    saved_custom: List[CustomFieldDefinition] = []
    saved_merged: List[MasterSheetMergedColumn] = []
    if row is not None:
        raw_std = row.standard_fields if isinstance(row.standard_fields, dict) else {}
        saved_db_cols = raw_std.get("columns", {}) if isinstance(raw_std.get("columns"), dict) else {}
        if isinstance(raw_std.get("column_order"), list):
            saved_col_order = [str(k) for k in raw_std["column_order"] if isinstance(k, str)]
        for item in row.custom_fields or []:
            saved_custom.append(CustomFieldDefinition.model_validate(item))
        raw_merged = raw_std.get("merged_columns")
        if isinstance(raw_merged, list):
            for item in raw_merged:
                if isinstance(item, dict):
                    try:
                        saved_merged.append(MasterSheetMergedColumn.model_validate(item))
                    except ValidationError:
                        continue

    order_index = {key: pos for pos, key in enumerate(saved_col_order)}
    ordered_specs = [
        spec
        for _, spec in sorted(
            enumerate(_db_column_specs(norm)),
            key=lambda pair: (order_index.get(pair[1]["key"], 10_000 + pair[0])),
        )
    ]

    columns: List[MasterSheetColumnResponse] = []
    for spec in ordered_specs:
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
                    group=(
                        "Ratecard Value Storing"
                        if cf.rate_card_role == "VALUE_STORING" or (cf.field_mode or "") == "CALCULATED"
                        else (
                            "Calculated Value"
                            if cf.rate_card_role == "CALCULATE_VALUE"
                            else (
                                "Ratecard Deciding Factor"
                                if cf.rate_card_role == "DECIDING_FACTOR"
                                else "Custom Booking Field"
                            )
                        )
                    ),
                    description="Custom column configured in Additional Master Sheet Columns below.",
                    use_in_export=bool(cf.use_in_export),
                    supports_allowed_rules=_custom_supports_allowed_rules(cf),
                    allowed=cf.allowed if _custom_supports_allowed_rules(cf) else [],
                    not_allowed=cf.not_allowed if _custom_supports_allowed_rules(cf) else [],
                    is_array_item=False,
                    system_managed=False,
                    rate_card_role=cf.rate_card_role,
                    calculation_formula=cf.calculation_formula,
                )
                for cf in saved_custom
            ]
        else:
            jf_items = []
            for sub in spec.get("json_fields", []):
                sub_saved = saved_jf.get(sub["key"]) if isinstance(saved_jf.get(sub["key"]), dict) else {}
                sub_supports = bool(sub["supports_allowed"])
                sub_sys = bool(sub["system"])
                sub_role: RateCardRole = "NONE" if sub_sys else _parse_role(sub_saved.get("rate_card_role"))
                sub_formula = _parse_formula(sub_saved.get("calculation_formula")) if sub_role == "CALCULATE_VALUE" else None
                jf_items.append(
                    MasterSheetJsonFieldResponse(
                        key=sub["key"],
                        path=_jsonb_path(spec["key"], sub["key"], is_array_item=bool(sub["is_array_item"])),
                        label=str(sub_saved.get("label") or sub["label"]),
                        data_type=sub["data_type"],
                        field_type=sub["field_type"],
                        group=sub.get("group"),
                        description=sub.get("description") or None,
                        use_in_export=bool(sub_saved.get("use_in_export", sub["export"])),
                        supports_allowed_rules=sub_supports,
                        allowed=_clean_values(sub_saved.get("allowed", [])) if sub_supports else [],
                        not_allowed=_clean_values(sub_saved.get("not_allowed", [])) if sub_supports else [],
                        is_array_item=bool(sub["is_array_item"]),
                        system_managed=sub_sys,
                        service_configurable=bool(spec["service_configurable"] and not sub_sys),
                        rate_card_role=sub_role,
                        calculation_formula=sub_formula,
                    )
                )
        col_role: RateCardRole = "NONE" if spec["system_managed"] else _parse_role(saved.get("rate_card_role"))
        col_formula = _parse_formula(saved.get("calculation_formula")) if col_role == "CALCULATE_VALUE" else None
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
                rate_card_role=col_role,
                calculation_formula=col_formula,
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
                rate_card_role=cf.rate_card_role,
                calculation_formula=cf.calculation_formula,
                service_configurable=True,
                service_field_key=cf.key,
                system_managed=False,
            )
        )

    return MasterSheetResponse(
        table_name="bookings",
        service_category=norm,
        columns=columns,
        merged_columns=saved_merged,
    )


async def upsert_master_sheet(
    db: AsyncSession,
    organisation_id: uuid.UUID,
    payload: MasterSheetUpsert,
) -> MasterSheetResponse:
    from app.modules.operations.bookings.services_catalog import OrganisationService

    norm = _normalize_category(payload.service_category)
    specs = {spec["key"]: spec for spec in _db_column_specs(norm)}
    db_config_map: Dict[str, Dict[str, Any]] = {}
    formula_exprs: Dict[str, str] = {}
    for col_upd in payload.database_columns:
        spec = specs.get(col_upd.key)
        if spec is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Unknown booking database column '{col_upd.key}'",
            )
        allowed = _clean_values(col_upd.allowed)
        not_allowed = _clean_values(col_upd.not_allowed)
        if not spec["supports_allowed_rules"] and (allowed or not_allowed):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Allowed/Not Allowed rules are not supported for database column '{col_upd.key}' ({spec['db_type']})",
            )
        overlap = {v.lower() for v in allowed} & {v.lower() for v in not_allowed}
        if overlap:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"'{col_upd.key}' has overlapping allowed and not_allowed values",
            )
        col_role: RateCardRole = "NONE" if spec["system_managed"] else col_upd.rate_card_role
        if col_role == "VALUE_STORING":
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Ratecard Value Storing is only supported on numeric Additional Master Sheet columns (not '{col_upd.key}').",
            )
        col_formula_dump: Optional[Dict[str, Any]] = None
        if col_role == "CALCULATE_VALUE":
            if spec["db_type"] == "JSONB":
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Configure Calculate Value on individual sub-fields inside '{col_upd.key}' rather than the JSONB container.",
                )
            if col_upd.calculation_formula is None or not col_upd.calculation_formula.expression.strip():
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Calculated field '{col_upd.key}' requires a calculation formula.",
                )
            col_formula_dump = col_upd.calculation_formula.model_dump()
            formula_exprs[col_upd.key] = col_upd.calculation_formula.expression

        jf_specs = {sub["key"]: sub for sub in spec.get("json_fields", [])}
        jf_map: Dict[str, Dict[str, Any]] = {}
        for jf_upd in col_upd.json_fields:
            sub_spec = jf_specs.get(jf_upd.key)
            if sub_spec is None:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Unknown JSONB field '{jf_upd.key}' for column '{col_upd.key}'",
                )
            jf_allowed = _clean_values(jf_upd.allowed)
            jf_not_allowed = _clean_values(jf_upd.not_allowed)
            if not sub_spec["supports_allowed"] and (jf_allowed or jf_not_allowed):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Allowed/Not Allowed rules are not supported for JSONB field '{col_upd.key}.{jf_upd.key}' ({sub_spec['data_type']})",
                )
            jf_overlap = {v.lower() for v in jf_allowed} & {v.lower() for v in jf_not_allowed}
            if jf_overlap:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"'{col_upd.key}.{jf_upd.key}' has overlapping allowed and not_allowed values",
                )
            sub_role: RateCardRole = "NONE" if sub_spec.get("system") else jf_upd.rate_card_role
            if sub_role == "VALUE_STORING":
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Ratecard Value Storing is only supported on numeric Additional Master Sheet columns (not '{col_upd.key}.{jf_upd.key}').",
                )
            sub_formula_dump: Optional[Dict[str, Any]] = None
            sub_path = _jsonb_path(col_upd.key, jf_upd.key, is_array_item=bool(sub_spec.get("is_array_item")))
            if sub_role == "CALCULATE_VALUE":
                if sub_spec.get("is_array_item"):
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail=f"Array item sub-field '{sub_path}' cannot store a single top-level formula.",
                    )
                if jf_upd.calculation_formula is None or not jf_upd.calculation_formula.expression.strip():
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail=f"Calculated sub-field '{sub_path}' requires a calculation formula.",
                    )
                sub_formula_dump = jf_upd.calculation_formula.model_dump()
                formula_exprs[sub_path] = jf_upd.calculation_formula.expression
            jf_map[jf_upd.key] = {
                "label": (jf_upd.label or sub_spec["label"]).strip(),
                "use_in_export": bool(jf_upd.use_in_export),
                "allowed": jf_allowed,
                "not_allowed": jf_not_allowed,
                "rate_card_role": sub_role,
                **({"calculation_formula": sub_formula_dump} if sub_formula_dump else {}),
            }
        db_config_map[col_upd.key] = {
            "label": (col_upd.label or spec["label"]).strip(),
            "use_in_export": bool(col_upd.use_in_export),
            "allowed": allowed,
            "not_allowed": not_allowed,
            "rate_card_role": col_role,
            **({"calculation_formula": col_formula_dump} if col_formula_dump else {}),
            **({"json_fields": jf_map} if jf_map else {}),
        }

    custom_by_key: Dict[str, Dict[str, Any]] = {}
    clean_custom: List[Dict[str, Any]] = []
    for cf in payload.custom_columns:
        if cf.key in specs:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Key '{cf.key}' already exists on the bookings table",
            )
        if cf.key in custom_by_key:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Duplicate Master Sheet column key '{cf.key}'",
            )
        supports_allowed = _custom_supports_allowed_rules(cf)
        if not supports_allowed and (cf.allowed or cf.not_allowed):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Allowed/Not Allowed values are not supported for '{cf.label}' ({cf.type})",
            )
        if cf.rate_card_role == "CALCULATE_VALUE" and cf.calculation_formula is not None:
            formula_exprs[cf.key] = cf.calculation_formula.expression
        dumped = cf.model_dump(exclude={"locked"})
        if not supports_allowed:
            dumped["allowed"] = []
            dumped["not_allowed"] = []
        custom_by_key[cf.key] = dumped
        clean_custom.append(dumped)

    if formula_exprs:
        try:
            topological_sort_formulas(formula_exprs)
        except FormulaError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc

    valid_merge_paths: set[str] = set()
    for spec in specs.values():
        if spec["key"] != "custom_fields" and not spec.get("json_fields"):
            valid_merge_paths.add(spec["key"])
        for sub in spec.get("json_fields", []):
            valid_merge_paths.add(_jsonb_path(spec["key"], sub["key"], is_array_item=bool(sub["is_array_item"])))
    for ck in custom_by_key:
        valid_merge_paths.add(f"custom_fields.{ck}")

    seen_merged_keys: set[str] = set()
    clean_merged: List[Dict[str, Any]] = []
    for m in payload.merged_columns:
        if m.key in seen_merged_keys:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Duplicate merged column key '{m.key}'",
            )
        if m.first_path == m.second_path:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Merged column '{m.label}' must combine two different columns",
            )
        if m.first_path not in valid_merge_paths or m.second_path not in valid_merge_paths:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Merged column '{m.label}' references an unknown column path",
            )
        seen_merged_keys.add(m.key)
        clean_merged.append(m.model_dump())

    partner_id = master_sheet_partner_id(organisation_id, norm)
    row = (
        await db.execute(
            select(BookingFieldSchema).where(
                BookingFieldSchema.organisation_id == organisation_id,
                BookingFieldSchema.schema_scope == "ORG_SELF",
                BookingFieldSchema.partner_id == partner_id,
            )
        )
    ).scalars().first()
    std_payload = {
        "columns": db_config_map,
        "column_order": [col_upd.key for col_upd in payload.database_columns],
        "service_category": norm,
        **({"merged_columns": clean_merged} if clean_merged else {}),
    }
    if row is None:
        row = BookingFieldSchema(
            organisation_id=organisation_id,
            schema_scope="ORG_SELF",
            partner_id=partner_id,
            schema_name=MASTER_SHEET_SCHEMA_NAMES_BY_CATEGORY[norm],
            preset_type=MASTER_SHEET_PRESET_BY_CATEGORY[norm],
            standard_fields=std_payload,
            custom_fields=clean_custom,
            is_active=True,
        )
        db.add(row)
    else:
        row.standard_fields = std_payload
        row.custom_fields = clean_custom
        row.is_active = True

    # Sync custom fields strictly to services belonging to this Master Sheet category.
    services = (
        await db.execute(
            select(OrganisationService).where(
                OrganisationService.organisation_id == organisation_id,
                OrganisationService.service_category == norm,
            )
        )
    ).scalars().all()
    for svc in services:
        synced_fields: List[Dict[str, Any]] = []
        for existing in svc.custom_fields or []:
            key = existing.get("key")
            if key in custom_by_key:
                master_def = custom_by_key[key]
                master_role = _parse_role(master_def.get("rate_card_role"))
                if master_role == "CALCULATE_VALUE":
                    mode = "OPTIONAL"
                    effective_role = "CALCULATE_VALUE"
                elif master_role == "VALUE_STORING":
                    mode = "CALCULATED"
                    effective_role = "VALUE_STORING"
                else:
                    mode = existing.get("field_mode") or master_def.get("field_mode") or "OPTIONAL"
                    if mode == "CALCULATED":
                        mode = "OPTIONAL"
                    effective_role = "DECIDING_FACTOR" if master_role == "DECIDING_FACTOR" else "NONE"
                synced_fields.append({
                    **master_def,
                    "field_mode": mode,
                    "required": mode == "REQUIRED",
                    "rate_card_role": effective_role,
                })
        svc.custom_fields = synced_fields

    await db.commit()
    return await get_master_sheet(db, organisation_id, category=norm)


async def get_master_sheet_custom_columns(
    db: AsyncSession,
    organisation_id: uuid.UUID,
    category: str = "PASSENGER",
) -> Dict[str, CustomFieldDefinition]:
    norm = _normalize_category(category)
    row = await _get_master_sheet_row(db, organisation_id, norm)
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
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Value '{text}' is not allowed for '{label}'.",
        )
    allowed = [str(v).strip() for v in (rule.get("allowed") or []) if str(v).strip()]
    if allowed and not any(item.lower() == low for item in allowed):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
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


def validate_master_db_column_rules_from_row(
    row: BookingFieldSchema | None,
    values: Dict[str, Any],
) -> None:
    """Enforce software-level allowed / not_allowed rules using a pre-loaded Master Sheet row."""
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


async def validate_master_db_column_rules(
    db: AsyncSession,
    organisation_id: uuid.UUID,
    values: Dict[str, Any],
    *,
    category: str = "PASSENGER",
) -> None:
    """Enforce software-level allowed / not_allowed rules on booking DB and JSONB subfield columns."""
    norm = _normalize_category(category)
    row = await _get_master_sheet_row(db, organisation_id, norm)
    validate_master_db_column_rules_from_row(row, values)


async def get_master_sheet_rate_card_config(
    db: AsyncSession,
    organisation_id: uuid.UUID,
    category: str = "PASSENGER",
) -> tuple[List[RateCardFactorField], List[CustomFieldDefinition], List[CustomFieldDefinition]]:
    """Return (deciding_factor_fields, value_storing_fields, calculated_fields) configured on Master Sheet."""
    ms = await get_master_sheet(db, organisation_id, category=category)
    deciding: List[RateCardFactorField] = []
    value_storing: List[CustomFieldDefinition] = []
    calculated: List[CustomFieldDefinition] = []
    for col in ms.columns:
        if col.source == "DATABASE":
            if not col.system_managed and col.rate_card_role == "DECIDING_FACTOR":
                deciding.append(
                    RateCardFactorField(
                        key=col.key,
                        label=col.label,
                        type=col.field_type,
                        source="DATABASE",
                        allowed=col.allowed,
                        not_allowed=col.not_allowed,
                        rate_card_role="DECIDING_FACTOR",
                    )
                )
            for jf in col.json_fields:
                if col.key == "custom_fields" or jf.system_managed:
                    continue
                if jf.rate_card_role == "DECIDING_FACTOR":
                    deciding.append(
                        RateCardFactorField(
                            key=jf.path,
                            label=jf.label,
                            type=jf.field_type,
                            source="JSONB",
                            allowed=jf.allowed,
                            not_allowed=jf.not_allowed,
                            rate_card_role="DECIDING_FACTOR",
                        )
                    )
        else:
            cf = CustomFieldDefinition(
                key=col.key,
                label=col.label,
                type=col.field_type,
                required=col.field_mode == "REQUIRED",
                field_mode=col.field_mode,
                rate_card_role=col.rate_card_role,
                calculation_formula=col.calculation_formula,
                use_in_export=col.use_in_export,
                allowed=col.allowed,
                not_allowed=col.not_allowed,
            )
            if col.rate_card_role == "DECIDING_FACTOR":
                deciding.append(
                    RateCardFactorField(
                        key=cf.key,
                        label=cf.label,
                        type=cf.type,
                        source="CUSTOM",
                        allowed=cf.allowed,
                        not_allowed=cf.not_allowed,
                        rate_card_role="DECIDING_FACTOR",
                    )
                )
            elif col.rate_card_role == "VALUE_STORING":
                value_storing.append(cf)
            elif col.rate_card_role == "CALCULATE_VALUE" and col.calculation_formula is not None:
                calculated.append(cf)
    return deciding, value_storing, calculated


def apply_master_sheet_calculations_from_sheet(
    ms: MasterSheetResponse,
    booking_data: Dict[str, Any],
) -> Dict[str, Any]:
    """Evaluate all CALCULATE_VALUE formulas using a pre-loaded MasterSheetResponse."""
    formula_specs: List[tuple[str, str, int, str]] = []
    jsonb_targets: Dict[str, tuple[str, str]] = {}

    for col in ms.columns:
        if (
            col.source in ("CUSTOM", "DATABASE")
            and col.rate_card_role == "CALCULATE_VALUE"
            and col.calculation_formula is not None
        ):
            formula_specs.append((
                col.key,
                col.calculation_formula.expression,
                col.calculation_formula.decimal_places,
                col.field_type,
            ))
        if col.source == "DATABASE" and col.key != "custom_fields":
            for jf in col.json_fields:
                if (
                    not jf.system_managed
                    and not jf.is_array_item
                    and jf.rate_card_role == "CALCULATE_VALUE"
                    and jf.calculation_formula is not None
                ):
                    formula_specs.append((
                        jf.path,
                        jf.calculation_formula.expression,
                        jf.calculation_formula.decimal_places,
                        jf.field_type,
                    ))
                    jsonb_targets[jf.path] = (col.key, jf.key)

    current_custom = dict(booking_data.get("custom_fields") or {})
    if not formula_specs:
        return current_custom

    computed = evaluate_formula_map(formula_specs, booking_data)
    for target_key, computed_val in computed.items():
        if target_key in jsonb_targets:
            parent_col, sub_key = jsonb_targets[target_key]
            parent_dict = booking_data.get(parent_col)
            if isinstance(parent_dict, dict):
                parent_dict[sub_key] = computed_val
        else:
            current_custom[target_key] = computed_val
    booking_data["custom_fields"] = current_custom
    return current_custom


async def apply_master_sheet_calculations(
    db: AsyncSession,
    organisation_id: uuid.UUID,
    category: str,
    booking_data: Dict[str, Any],
) -> Dict[str, Any]:
    """Evaluate all CALCULATE_VALUE Master Sheet formulas against booking data and return updated custom_fields."""
    ms = await get_master_sheet(db, organisation_id, category=category)
    return apply_master_sheet_calculations_from_sheet(ms, booking_data)
