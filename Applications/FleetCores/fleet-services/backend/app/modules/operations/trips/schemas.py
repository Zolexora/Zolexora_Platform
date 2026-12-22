import datetime
from decimal import Decimal
import os
from urllib.parse import urlsplit
import uuid
from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field, field_validator
from app.modules.operations.trips.models import TripStatus


def _validate_safe_url(value: Optional[str], *, field_name: str, max_length: int = 512) -> Optional[str]:
    if value is None:
        return None
    url = value.strip()
    if not url:
        return None
    if len(url) > max_length:
        raise ValueError(f"{field_name} may not exceed {max_length} characters")
    parsed = urlsplit(url)
    host = (parsed.hostname or "").lower()
    env = (os.environ.get("ENVIRONMENT") or os.environ.get("INFISICAL_ENV") or "").strip().lower()
    allow_local_http = env in {"dev", "development", "test"} and host in {"localhost", "127.0.0.1", "::1"}
    if (
        not host
        or parsed.username is not None
        or parsed.password is not None
        or not (parsed.scheme == "https" or (parsed.scheme == "http" and allow_local_http))
    ):
        raise ValueError(f"{field_name} must be a valid https:// URL")
    return url


class TripTollEntry(BaseModel):
    toll_name: str = Field(..., min_length=1, max_length=120)
    amount: Decimal = Field(..., ge=Decimal("0.0"))
    crossed_at: Optional[datetime.datetime] = None
    receipt_url: Optional[str] = None
    notes: Optional[str] = Field(None, max_length=300)

    @field_validator("toll_name")
    @classmethod
    def strip_toll_name(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("toll_name cannot be empty")
        return trimmed

    @field_validator("receipt_url")
    @classmethod
    def validate_toll_receipt_url(cls, value: Optional[str]) -> Optional[str]:
        return _validate_safe_url(value, field_name="receipt_url")


class TripStartRequest(BaseModel):
    start_odometer: Decimal = Field(..., ge=Decimal("0.0"))
    start_location: Dict[str, Any] = Field(default_factory=dict)


class TripCompleteRequest(BaseModel):
    end_odometer: Decimal = Field(..., ge=Decimal("0.0"))
    end_location: Dict[str, Any] = Field(default_factory=dict)
    toll_amount: Decimal = Field(default=Decimal("0.0"), ge=Decimal("0.0"))
    tolls: List[TripTollEntry] = Field(default_factory=list, max_length=100)
    fuel_amount: Decimal = Field(default=Decimal("0.0"), ge=Decimal("0.0"))
    parking_amount: Decimal = Field(default=Decimal("0.0"), ge=Decimal("0.0"))
    waiting_minutes: int = Field(default=0, ge=0)
    pod_attachment_url: Optional[str] = None
    pod_notes: Optional[str] = None
    notes: Optional[str] = None
    completion_data: Dict[str, Any] = Field(default_factory=dict, max_length=50)

    @field_validator("pod_attachment_url")
    @classmethod
    def validate_pod_url(cls, value: Optional[str]) -> Optional[str]:
        return _validate_safe_url(value, field_name="pod_attachment_url")

    @field_validator("completion_data")
    @classmethod
    def validate_completion_data_size(cls, values: Dict[str, Any]) -> Dict[str, Any]:
        if any(len(str(key)) > 64 for key in values):
            raise ValueError("Trip completion field keys may not exceed 64 characters")
        return values


class TripMilestoneRequest(BaseModel):
    event_type: str = Field(..., min_length=2, max_length=64)
    latitude: Optional[float] = Field(None, ge=-90.0, le=90.0)
    longitude: Optional[float] = Field(None, ge=-180.0, le=180.0)
    notes: Optional[str] = None
    timestamp: Optional[datetime.datetime] = None


class TripReceiptAddRequest(BaseModel):
    receipt_type: Literal["fuel", "toll", "parking", "maintenance", "other"] = Field(
        ..., description="Receipt category: fuel, toll, parking, maintenance, or other"
    )
    amount: Decimal = Field(..., ge=Decimal("0.0"))
    receipt_url: str = Field(..., min_length=5)
    notes: Optional[str] = None

    @field_validator("receipt_url")
    @classmethod
    def validate_receipt_url(cls, value: str) -> str:
        validated = _validate_safe_url(value, field_name="receipt_url")
        if not validated:
            raise ValueError("receipt_url must be a valid https:// URL")
        return validated


class TripEventResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    trip_id: uuid.UUID
    event_type: str
    timestamp: datetime.datetime
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    notes: Optional[str] = None


class TripResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    trip_number: str
    organisation_id: uuid.UUID
    duty_id: uuid.UUID
    driver_id: uuid.UUID
    vehicle_id: uuid.UUID
    start_odometer: Decimal
    end_odometer: Optional[Decimal] = None
    total_distance_km: Optional[Decimal] = None
    start_timestamp: Optional[datetime.datetime] = None
    end_timestamp: Optional[datetime.datetime] = None
    start_location: Dict[str, Any] = Field(default_factory=dict)
    end_location: Dict[str, Any] = Field(default_factory=dict)
    toll_amount: Decimal
    tolls: List[Dict[str, Any]] = Field(default_factory=list)
    fuel_amount: Decimal
    parking_amount: Decimal
    waiting_minutes: int
    status: TripStatus
    pod_attachment_url: Optional[str] = None
    pod_notes: Optional[str] = None
    pod_uploaded_at: Optional[datetime.datetime] = None
    operational_receipts: List[Dict[str, Any]] = Field(default_factory=list)
    completion_data: Dict[str, Any] = Field(default_factory=dict)
    completion_fields: List[Dict[str, Any]] = Field(default_factory=list)
    notes: Optional[str] = None
    created_at: datetime.datetime
    updated_at: datetime.datetime

    @field_validator("tolls", mode="before")
    @classmethod
    def default_tolls(cls, value: Any) -> List[Dict[str, Any]]:
        return value or []

    @field_validator("completion_data", mode="before")
    @classmethod
    def default_completion_data(cls, value: Any) -> Dict[str, Any]:
        return value or {}

    @field_validator("completion_fields", mode="before")
    @classmethod
    def default_completion_fields(cls, value: Any) -> List[Dict[str, Any]]:
        return value or []
