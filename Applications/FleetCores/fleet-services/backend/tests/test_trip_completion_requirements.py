import pytest
from fastapi import HTTPException

from app.modules.operations.bookings.services_catalog import ServiceCatalogCreate
from app.modules.operations.trips.completion import validate_trip_completion_data


def test_completion_fields_are_separate_service_configuration():
    service = ServiceCatalogCreate.model_validate({
        "name": "Airport Transfer",
        "operating_unit_id": "00000000-0000-0000-0000-000000000001",
        "completion_fields": [
            {"key": "guest_signature", "label": "Guest signature", "type": "boolean"}
        ],
    })

    assert service.completion_fields[0].key == "guest_signature"


def test_service_rejects_duplicate_completion_field_keys():
    with pytest.raises(ValueError, match="keys must be unique"):
        ServiceCatalogCreate.model_validate({
            "name": "Airport Transfer",
            "operating_unit_id": "00000000-0000-0000-0000-000000000001",
            "completion_fields": [
                {"key": "pod_number", "label": "POD number"},
                {"key": "pod_number", "label": "Second POD number"},
            ],
        })


def test_trip_completion_requires_every_configured_value():
    with pytest.raises(HTTPException) as exc:
        validate_trip_completion_data(
            [{"key": "pod_number", "label": "POD number", "type": "text"}],
            {},
        )

    assert exc.value.status_code == 422
    assert "POD number is required" in exc.value.detail


def test_trip_completion_validates_options_and_unknown_keys():
    fields = [{"key": "delivery_condition", "label": "Delivery condition", "type": "select", "allowed": ["Good", "Damaged"]}]
    with pytest.raises(HTTPException) as invalid_choice:
        validate_trip_completion_data(fields, {"delivery_condition": "Unknown"})
    assert "valid option" in invalid_choice.value.detail

    with pytest.raises(HTTPException) as unknown:
        validate_trip_completion_data(fields, {"extra": "value", "delivery_condition": "Good"})
    assert "Unknown trip completion field" in unknown.value.detail


def test_trip_completion_normalizes_configured_values():
    result = validate_trip_completion_data(
        [
            {"key": "odometer_photo_count", "label": "Photo count", "type": "number"},
            {"key": "delivered_at", "label": "Delivered at", "type": "date"},
            {"key": "recipient_present", "label": "Recipient present", "type": "boolean"},
        ],
        {"odometer_photo_count": "2", "delivered_at": "2026-12-16", "recipient_present": False},
    )

    assert result == {
        "odometer_photo_count": 2.0,
        "delivered_at": "2026-12-16",
        "recipient_present": False,
    }
