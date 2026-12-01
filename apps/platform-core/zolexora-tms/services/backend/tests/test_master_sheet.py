import pytest
from fastapi import HTTPException
from types import SimpleNamespace

from app.modules.operations.booking_field_schemas.master_sheet import _db_column_specs
from app.modules.operations.booking_field_schemas.schemas import (
    CustomFieldDefinition,
    MasterSheetDbColumnUpdate,
    MasterSheetUpsert,
)
from app.modules.operations.booking_field_schemas.master_sheet import upsert_master_sheet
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
