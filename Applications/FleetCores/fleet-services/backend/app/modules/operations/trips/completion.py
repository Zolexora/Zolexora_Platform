import datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from fastapi import HTTPException, status
from app.modules.operations.booking_field_schemas.schemas import TripCompletionFieldDefinition


def validate_trip_completion_data(fields: list[Any], values: dict[str, Any]) -> dict[str, Any]:
    """Validate service-defined closeout fields and return JSON-safe normalized values."""
    if not isinstance(values, dict):
        raise HTTPException(status_code=422, detail="Trip completion data must be an object.")
    definitions = {
        field.key: field
        for field in (
            item if isinstance(item, TripCompletionFieldDefinition)
            else TripCompletionFieldDefinition.model_validate(item)
            for item in fields
        )
    }
    unknown = set(values) - definitions.keys()
    if unknown:
        raise HTTPException(
            status_code=422,
            detail=f"Unknown trip completion field(s): {', '.join(sorted(unknown))}.",
        )

    normalized: dict[str, Any] = {}
    for key, field in definitions.items():
        value = values.get(key)
        if value is None or (isinstance(value, str) and not value.strip()):
            raise HTTPException(status_code=422, detail=f"{field.label} is required to complete this trip.")

        field_type = field.type
        if field_type in ("text", "select"):
            if not isinstance(value, str) or len(value.strip()) > 2000:
                raise HTTPException(status_code=422, detail=f"{field.label} must be text up to 2,000 characters.")
            value = value.strip()
            if field_type == "select" and value.lower() not in {option.lower() for option in field.allowed}:
                raise HTTPException(status_code=422, detail=f"Choose a valid option for {field.label}.")
        elif field_type == "number":
            if isinstance(value, bool):
                raise HTTPException(status_code=422, detail=f"{field.label} must be a number.")
            try:
                number = Decimal(str(value))
            except (InvalidOperation, ValueError):
                raise HTTPException(status_code=422, detail=f"{field.label} must be a number.") from None
            if not number.is_finite():
                raise HTTPException(status_code=422, detail=f"{field.label} must be a finite number.")
            value = float(number)
        elif field_type == "date":
            try:
                value = datetime.date.fromisoformat(str(value)).isoformat()
            except ValueError:
                raise HTTPException(status_code=422, detail=f"{field.label} must be a valid date.") from None
        elif field_type == "time":
            try:
                value = datetime.time.fromisoformat(str(value)).isoformat()
            except ValueError:
                raise HTTPException(status_code=422, detail=f"{field.label} must be a valid time.") from None
        elif field_type == "boolean" and not isinstance(value, bool):
            raise HTTPException(status_code=422, detail=f"{field.label} must be true or false.")

        normalized_text = str(value).strip().lower() if not isinstance(value, bool) else str(value).lower()
        if normalized_text in {item.lower() for item in field.not_allowed}:
            raise HTTPException(status_code=422, detail=f"The submitted value for {field.label} is not allowed.")
        if field.allowed and field_type != "select" and normalized_text not in {item.lower() for item in field.allowed}:
            raise HTTPException(status_code=422, detail=f"Choose an allowed value for {field.label}.")
        normalized[key] = value
    return normalized
