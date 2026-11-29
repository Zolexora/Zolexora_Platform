import uuid

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.modules.operations.booking_field_schemas.schemas import (
    BookingFieldSchemaUpsert,
    CustomFieldDefinition,
    ResolvedBookingFieldSchemaResponse,
)
from app.modules.operations.booking_field_schemas.service import (
    _merge_standard_fields,
    validate_booking_custom_fields,
)


def test_custom_field_rejects_overlap_case_insensitive():
    with pytest.raises(ValidationError, match="both allowed and not_allowed"):
        CustomFieldDefinition(
            key="cost_center",
            label="Cost Center",
            type="select",
            required=True,
            allowed=["IT", "OPS"],
            not_allowed=["it"],
        )


def test_upsert_requires_partner_id_for_partner_scopes():
    with pytest.raises(ValidationError, match="partner_id is required"):
        BookingFieldSchemaUpsert(
            schema_scope="PARTNER_CLIENT",
            schema_name="XYZ_CARGO_MAIN",
        )

    # ORG_SELF does not require partner_id in payload (auto-bound to organisation_id)
    ok = BookingFieldSchemaUpsert(
        schema_scope="ORG_SELF",
        schema_name="INFY_ETS_MASTER",
    )
    assert ok.partner_id is None


def test_merge_standard_fields_stricter_rule_wins():
    merged = _merge_standard_fields(
        {"passenger_name": "REQUIRED", "shift_label": "OPTIONAL", "eway_bill_number": "HIDDEN"},
        {"passenger_name": "HIDDEN", "shift_label": "REQUIRED", "eway_bill_number": "OPTIONAL"},
    )
    assert merged == {
        "passenger_name": "REQUIRED",
        "shift_label": "REQUIRED",
        "eway_bill_number": "OPTIONAL",
    }


def test_validate_booking_custom_fields_enforces_rules():
    resolved = ResolvedBookingFieldSchemaResponse(
        schema_name="INFY_ETS_MASTER + DP_INFY_EXTRAS",
        custom_fields=[
            CustomFieldDefinition(
                key="emp_id",
                label="Employee ID",
                required=True,
                not_allowed=["GUEST"],
                locked=True,
            ),
            CustomFieldDefinition(
                key="cost_center",
                label="Cost Center",
                type="select",
                required=True,
                allowed=["IT", "OPS", "HR"],
                locked=True,
            ),
        ],
    )

    with pytest.raises(HTTPException) as exc_req:
        validate_booking_custom_fields(resolved, {"cost_center": "IT"})
    assert exc_req.value.status_code == 422

    with pytest.raises(HTTPException) as exc_not_allowed:
        validate_booking_custom_fields(resolved, {"emp_id": "guest", "cost_center": "IT"})
    assert exc_not_allowed.value.status_code == 422

    with pytest.raises(HTTPException) as exc_allowed:
        validate_booking_custom_fields(resolved, {"emp_id": "INF-101", "cost_center": "SALES"})
    assert exc_allowed.value.status_code == 422

    ok = validate_booking_custom_fields(resolved, {"emp_id": "INF-101", "cost_center": "it"})
    assert ok == {"emp_id": "INF-101", "cost_center": "it"}
