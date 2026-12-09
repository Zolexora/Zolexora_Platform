import uuid
import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from types import SimpleNamespace

from app.modules.operations.booking_field_schemas.master_sheet import get_service_configurable_jsonb_paths
from app.modules.operations.bookings.service import validate_booking_standard_fields
from app.modules.operations.bookings.services_catalog import ServiceCatalogCreate, _validate_standard_fields


def test_service_code_is_not_a_client_input_field():
    payload = ServiceCatalogCreate.model_validate({
        "name": "Airport Transfer",
        "operating_unit_id": str(uuid.uuid4()),
        "code": "MANUAL_CODE",
    })
    assert not hasattr(payload, "code")


def test_service_creation_requires_operating_unit_id():
    with pytest.raises(ValidationError):
        ServiceCatalogCreate.model_validate({"name": "Airport Transfer"})


def test_service_required_and_hidden_fields_are_enforced():
    schema = SimpleNamespace(standard_fields={
        "duty_end_time": "REQUIRED",
        "operational_instructions": "HIDDEN",
    })
    with pytest.raises(HTTPException, match="Duty end time"):
        validate_booking_standard_fields(schema, {"duty_end_time": None})
    with pytest.raises(HTTPException, match="not enabled"):
        validate_booking_standard_fields(schema, {
            "duty_end_time": "2026-12-01T10:00:00Z",
            "operational_instructions": "Do not send",
        })

    validate_booking_standard_fields(schema, {"duty_end_time": "2026-12-01T10:00:00Z"})


def test_legacy_unknown_standard_field_keys_do_not_block_bookings():
    schema = SimpleNamespace(standard_fields={
        "passenger_name": "REQUIRED",
        "special_instructions": "OPTIONAL",
    })
    validate_booking_standard_fields(schema, {"duty_end_time": None})


def test_configurable_jsonb_paths_include_editable_and_exclude_system_paths():
    paths = get_service_configurable_jsonb_paths()
    assert "route_info.route_code" in paths
    assert "route_info.passengers[].employee_id" in paths
    assert "vehicle_requirements.vehicle_type" in paths
    assert "driver_requirements.license_class" in paths
    assert "stops[].address" in paths

    assert "route_info.count" not in paths
    assert "metadata.captain_status" not in paths
    assert "weekdays[]" not in paths


def test_validate_standard_fields_accepts_jsonb_subfields_and_rejects_unknown():
    validated = _validate_standard_fields({
        "route_info": "REQUIRED",
        "route_info.route_code": "OPTIONAL",
        "route_info.passengers[].employee_id": "REQUIRED",
        "vehicle_requirements": "OPTIONAL",
        "vehicle_requirements.vehicle_type": "REQUIRED",
        "stops[].address": "REQUIRED",
    })
    assert validated["vehicle_requirements.vehicle_type"] == "REQUIRED"

    with pytest.raises(HTTPException) as exc:
        _validate_standard_fields({"vehicle_requirements.not_a_real_subfield": "REQUIRED"})
    assert exc.value.status_code == 422


def test_jsonb_subfield_required_and_hidden_rules_are_enforced():
    req_schema = SimpleNamespace(standard_fields={
        "vehicle_requirements": "OPTIONAL",
        "vehicle_requirements.vehicle_type": "REQUIRED",
        "route_info": "OPTIONAL",
        "route_info.passengers[].employee_id": "REQUIRED",
        "intermediate_stops": "OPTIONAL",
        "stops[].address": "REQUIRED",
    })

    with pytest.raises(HTTPException) as exc:
        validate_booking_standard_fields(req_schema, {
            "vehicle_requirements": {},
            "route_info": {"passengers": [{"name": "Asha"}]},
            "stops": [{"address": "Gate 1"}],
        })
    assert exc.value.status_code == 422

    with pytest.raises(HTTPException) as exc:
        validate_booking_standard_fields(req_schema, {
            "vehicle_requirements": {"vehicle_type": "SUV"},
            "route_info": {"passengers": [{"name": "Asha"}]},
            "stops": [{"address": "Gate 1"}],
        })
    assert exc.value.status_code == 422

    with pytest.raises(HTTPException) as exc:
        validate_booking_standard_fields(req_schema, {
            "vehicle_requirements": {"vehicle_type": "SUV"},
            "route_info": {"passengers": [{"name": "Asha", "employee_id": "E-1"}]},
            "stops": [{"contact_name": "Front Desk"}],
        })
    assert exc.value.status_code == 422

    validate_booking_standard_fields(req_schema, {
        "vehicle_requirements": {"vehicle_type": "SUV"},
        "route_info": {"passengers": [{"name": "Asha", "employee_id": "E-1"}]},
        "stops": [{"address": "Gate 1"}],
    })

    hidden_sub_schema = SimpleNamespace(standard_fields={
        "vehicle_requirements": "OPTIONAL",
        "vehicle_requirements.vehicle_type": "HIDDEN",
    })
    with pytest.raises(HTTPException) as exc:
        validate_booking_standard_fields(hidden_sub_schema, {
            "vehicle_requirements": {"vehicle_type": "SUV"},
        })
    assert exc.value.status_code == 422

    hidden_parent_schema = SimpleNamespace(standard_fields={
        "vehicle_requirements": "HIDDEN",
        "vehicle_requirements.vehicle_type": "REQUIRED",
    })
    validate_booking_standard_fields(hidden_parent_schema, {})


def test_rate_card_version_is_system_managed_and_not_service_configurable():
    from app.modules.operations.booking_field_schemas.master_sheet import _db_column_specs
    from app.modules.operations.booking_field_schemas.service import _merge_standard_fields
    from app.modules.operations.bookings.services_catalog import SERVICE_CONFIGURABLE_BOOKING_FIELDS

    specs = {spec["key"]: spec for spec in _db_column_specs("PASSENGER")}
    rc_spec = specs["rate_card_version_id"]
    assert rc_spec["system_managed"] is True
    assert rc_spec["service_configurable"] is False
    assert "rate_card_version" not in SERVICE_CONFIGURABLE_BOOKING_FIELDS

    # Legacy service saves carrying rate_card_version are stripped cleanly rather than failing or hiding it
    assert _validate_standard_fields({"rate_card_version": "HIDDEN", "duty_start_time": "REQUIRED"}) == {
        "duty_start_time": "REQUIRED"
    }
    assert _merge_standard_fields({"rate_card_version": "HIDDEN"}, {"duty_start_time": "REQUIRED"}) == {
        "duty_start_time": "REQUIRED"
    }
