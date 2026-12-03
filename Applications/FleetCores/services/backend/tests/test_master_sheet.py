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
    MasterSheetMergedColumn,
    MasterSheetUpsert,
)
from app.modules.operations.bookings.schemas import BookingCreate
from app.modules.operations.bookings.service import validate_booking_standard_fields


def test_master_sheet_reads_bookings_table_columns_and_db_type_locks():
    specs = {spec["key"]: spec for spec in _db_column_specs()}

    # bookings DB columns are exposed with real DB types
    assert specs["booking_number"]["db_type"] == "VARCHAR(64)"
    assert specs["duty_start_time"]["db_type"] == "TIMESTAMPTZ"
    assert specs["escort_required"]["db_type"] == "BOOLEAN"
    assert specs["route_info"]["db_type"] == "JSONB"
    assert specs["operational_instructions"]["db_type"] == "TEXT"

    # Allowed/Not Allowed rules only apply at software level where DB column type supports them
    assert specs["operational_instructions"]["supports_allowed_rules"] is True
    assert specs["eway_bill_number"]["supports_allowed_rules"] is True
    assert specs["duty_start_time"]["supports_allowed_rules"] is False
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


def test_booking_allows_hidden_route_and_duty_start_time_when_service_omits_them():
    booking = BookingCreate.model_validate({
        "customer_id": "00000000-0000-0000-0000-000000000001",
        "booking_type": "CUSTOM_MINIMAL",
        "service_type": "PASSENGER",
        "custom_fields": {"cost_center": "OPS"},
    })
    assert booking.duty_start_time is None
    assert booking.route_info == {}

    hidden_schema = SimpleNamespace(standard_fields={
        "duty_start_time": "HIDDEN",
        "route_info": "HIDDEN",
    })
    validate_booking_standard_fields(hidden_schema, {
        "duty_start_time": booking.duty_start_time,
        "route_info": booking.route_info,
    })

    required_schema = SimpleNamespace(standard_fields={
        "duty_start_time": "REQUIRED",
        "route_info": "REQUIRED",
    })
    with pytest.raises(HTTPException, match="Duty start time"):
        validate_booking_standard_fields(required_schema, {
            "duty_start_time": None,
            "route_info": {},
        })
    with pytest.raises(HTTPException, match="Pickup & drop route"):
        validate_booking_standard_fields(required_schema, {
            "duty_start_time": "2026-12-01T10:00:00Z",
            "route_info": {},
        })


def test_master_sheet_expands_jsonb_columns_into_detailed_subfields():
    pax_specs = {spec["key"]: spec for spec in _db_column_specs("PASSENGER")}
    cargo_specs = {spec["key"]: spec for spec in _db_column_specs("CARGO")}

    assert pax_specs["duty_start_time"]["label"] == "Duty Start Time"
    assert pax_specs["duty_end_time"]["label"] == "Duty End Time"

    # Category separation: Cargo columns excluded from Passenger tab and vice-versa
    assert "eway_bill_number" not in pax_specs
    assert "escort_required" in pax_specs
    assert "escort_required" not in cargo_specs
    assert "eway_bill_number" in cargo_specs

    pax_route_keys = {sub["key"] for sub in pax_specs["route_info"]["json_fields"]}
    assert {
        "route_code",
        "start_odometer",
        "end_odometer",
        "count",
        "passengers[].name",
        "passengers[].gender",
        "passengers[].pickup_address",
        "passengers[].pickup_lat",
        "passengers[].pickup_lng",
        "passengers[].drop_address",
        "passengers[].drop_lat",
        "passengers[].drop_lng",
        "passengers[].actual_pickup_time",
        "passengers[].actual_drop_time",
        "passengers[].start_odometer",
        "passengers[].end_odometer",
    } <= pax_route_keys
    assert not ({"pickup_address", "drop_address", "name", "phone", "passengers[].same_as_first"} & pax_route_keys)

    cargo_route_keys = {sub["key"] for sub in cargo_specs["route_info"]["json_fields"]}
    assert {
        "route_code",
        "start_odometer",
        "end_odometer",
        "material",
        "weight_kg",
        "cargo_items[].material",
        "cargo_items[].weight_kg",
        "cargo_items[].pickup_address",
        "cargo_items[].pickup_lat",
        "cargo_items[].drop_address",
        "cargo_items[].drop_lat",
        "cargo_items[].actual_pickup_time",
        "cargo_items[].actual_drop_time",
        "cargo_items[].start_odometer",
        "cargo_items[].end_odometer",
    } <= cargo_route_keys
    assert not ({"pickup_address", "drop_address", "name", "phone"} & cargo_route_keys)

    vehicle_keys = {sub["key"]: sub for sub in pax_specs["vehicle_requirements"]["json_fields"]}
    assert {"vehicle_type", "min_capacity", "body_type", "ac_required", "vehicle_registration_number", "vehicle_owner"} <= set(vehicle_keys)
    assert vehicle_keys["vehicle_type"]["supports_allowed"] is True
    assert vehicle_keys["ac_required"]["supports_allowed"] is False

    driver_keys = {sub["key"] for sub in pax_specs["driver_requirements"]["json_fields"]}
    assert {"license_class", "language", "uniform_required", "badge_required"} <= driver_keys

    stop_keys = {sub["key"] for sub in pax_specs["stops"]["json_fields"]}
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


@pytest.mark.asyncio
async def test_master_sheet_validates_merged_columns():
    same_col_payload = MasterSheetUpsert(
        database_columns=[],
        custom_columns=[],
        merged_columns=[
            MasterSheetMergedColumn(
                key="merged_bad",
                label="Bad Merge",
                first_path="route_info.passengers[].pickup_address",
                separator=" -> ",
                second_path="route_info.passengers[].pickup_address",
            )
        ],
    )
    with pytest.raises(HTTPException, match="two different columns"):
        await upsert_master_sheet(db=None, organisation_id=__import__("uuid").uuid4(), payload=same_col_payload)

    unknown_path_payload = MasterSheetUpsert(
        database_columns=[],
        custom_columns=[],
        merged_columns=[
            MasterSheetMergedColumn(
                key="merged_unknown",
                label="Unknown Merge",
                first_path="route_info.passengers[].pickup_address",
                separator=" - ",
                second_path="route_info.does_not_exist",
            )
        ],
    )
    with pytest.raises(HTTPException, match="unknown column path"):
        await upsert_master_sheet(db=None, organisation_id=__import__("uuid").uuid4(), payload=unknown_path_payload)
