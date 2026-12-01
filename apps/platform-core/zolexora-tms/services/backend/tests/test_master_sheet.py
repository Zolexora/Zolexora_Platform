import pytest
from fastapi import HTTPException
from types import SimpleNamespace

from app.modules.operations.booking_field_schemas.master_sheet import (
    _db_column_specs,
    _iter_json_path_values,
    upsert_master_sheet,
)
from app.modules.operations.booking_field_schemas.schemas import (
    CustomFieldDefinition,
    MasterSheetDbColumnUpdate,
    MasterSheetJsonFieldUpdate,
    MasterSheetUpsert,
)
from app.modules.operations.bookings.schemas import BookingCreate
from app.modules.operations.bookings.service import validate_booking_standard_fields


def test_master_sheet_reads_bookings_table_columns_and_db_type_locks():
    specs = {spec["key"]: spec for spec in _db_column_specs()}

    # bookings DB columns are exposed with real DB types
    assert specs["booking_number"]["db_type"] == "VARCHAR(64)"
    assert specs["pickup_datetime"]["db_type"] == "TIMESTAMPTZ"
    assert specs["escort_required"]["db_type"] == "BOOLEAN"
    assert specs["route_info"]["db_type"] == "JSONB"
    assert specs["operational_instructions"]["db_type"] == "TEXT"

    # Allowed/Not Allowed rules only apply at software level where DB column type supports them
    assert specs["operational_instructions"]["supports_allowed_rules"] is True
    assert specs["eway_bill_number"]["supports_allowed_rules"] is True
    assert specs["pickup_datetime"]["supports_allowed_rules"] is False
    assert specs["escort_required"]["supports_allowed_rules"] is False
    assert specs["route_info"]["supports_allowed_rules"] is False
    assert specs["id"]["supports_allowed_rules"] is False


@pytest.mark.asyncio
async def test_master_sheet_rejects_allowed_rules_for_locked_db_type():
    payload = MasterSheetUpsert(
        database_columns=[
            MasterSheetDbColumnUpdate(
                key="escort_required",
                use_in_export=True,
                allowed=["true"],
            )
        ],
        custom_columns=[],
    )
    with pytest.raises(HTTPException, match="not supported for database column 'escort_required'"):
        await upsert_master_sheet(db=None, organisation_id=__import__("uuid").uuid4(), payload=payload)


def test_booking_allows_hidden_route_and_pickup_datetime_when_service_omits_them():
    booking = BookingCreate.model_validate({
        "customer_id": "00000000-0000-0000-0000-000000000001",
        "booking_type": "CUSTOM_MINIMAL",
        "service_type": "PASSENGER",
        "custom_fields": {"cost_center": "OPS"},
    })
    assert booking.pickup_datetime is None
    assert booking.route_info == {}

    hidden_schema = SimpleNamespace(standard_fields={
        "pickup_datetime": "HIDDEN",
        "route_info": "HIDDEN",
    })
    validate_booking_standard_fields(hidden_schema, {
        "pickup_datetime": booking.pickup_datetime,
        "route_info": booking.route_info,
    })

    required_schema = SimpleNamespace(standard_fields={
        "pickup_datetime": "REQUIRED",
        "route_info": "REQUIRED",
    })
    with pytest.raises(HTTPException, match="Pickup date"):
        validate_booking_standard_fields(required_schema, {
            "pickup_datetime": None,
            "route_info": {},
        })
    with pytest.raises(HTTPException, match="Pickup & drop route"):
        validate_booking_standard_fields(required_schema, {
            "pickup_datetime": "2026-12-01T10:00:00Z",
            "route_info": {},
        })


def test_master_sheet_expands_jsonb_columns_into_detailed_subfields():
    specs = {spec["key"]: spec for spec in _db_column_specs()}

    route_keys = {sub["key"] for sub in specs["route_info"]["json_fields"]}
    assert {"pickup_address", "drop_address", "passengers[].name", "cargo_items[].material"} <= route_keys

    vehicle_keys = {sub["key"]: sub for sub in specs["vehicle_requirements"]["json_fields"]}
    assert {"vehicle_type", "min_capacity", "body_type", "ac_required"} <= set(vehicle_keys)
    assert vehicle_keys["vehicle_type"]["supports_allowed"] is True
    assert vehicle_keys["ac_required"]["supports_allowed"] is False

    driver_keys = {sub["key"] for sub in specs["driver_requirements"]["json_fields"]}
    assert {"license_class", "language", "uniform_required", "badge_required"} <= driver_keys

    stop_keys = {sub["key"] for sub in specs["stops"]["json_fields"]}
    assert {"seq", "stop_type", "address", "status"} <= stop_keys

    assert _iter_json_path_values({"passengers": [{"name": "Asha"}, {"name": "Raj"}]}, "passengers[].name") == ["Asha", "Raj"]
    assert _iter_json_path_values({"vehicle_type": "SEDAN"}, "vehicle_type") == ["SEDAN"]


@pytest.mark.asyncio
async def test_master_sheet_rejects_allowed_rules_on_locked_jsonb_subfield():
    payload = MasterSheetUpsert(
        database_columns=[
            MasterSheetDbColumnUpdate(
                key="vehicle_requirements",
                use_in_export=True,
                json_fields=[
                    MasterSheetJsonFieldUpdate(
                        key="ac_required",
                        use_in_export=True,
                        allowed=["true"],
                    )
                ],
            )
        ],
        custom_columns=[],
    )
    with pytest.raises(HTTPException, match="vehicle_requirements.ac_required"):
        await upsert_master_sheet(db=None, organisation_id=__import__("uuid").uuid4(), payload=payload)
