import uuid
import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from types import SimpleNamespace

from app.modules.operations.bookings.service import validate_booking_standard_fields
from app.modules.operations.bookings.services_catalog import ServiceCatalogCreate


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
