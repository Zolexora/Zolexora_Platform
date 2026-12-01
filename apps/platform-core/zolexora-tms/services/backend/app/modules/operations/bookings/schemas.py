import datetime
import uuid
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, ConfigDict, Field, model_validator
from app.modules.operations.bookings.enums import BookingStatus, BookingServiceType


class BookingStop(BaseModel):
    seq: int = Field(..., ge=1)
    stop_type: str = Field(default="PICKUP", description="PICKUP | DROP")
    address: str = Field(..., min_length=3)
    lat: Optional[float] = None
    lng: Optional[float] = None
    contact_name: Optional[str] = None
    contact_phone: Optional[str] = None
    employee_id: Optional[str] = None
    boarding_pin: Optional[str] = Field(None, max_length=8)
    status: str = Field(default="PENDING", description="PENDING | ARRIVED | BOARDED | DROPPED | NO_SHOW | DELIVERED")
    arrived_at: Optional[datetime.datetime] = None
    boarded_at: Optional[datetime.datetime] = None
    dropped_at: Optional[datetime.datetime] = None
    delivered_at: Optional[datetime.datetime] = None
    pod_url: Optional[str] = None
    notes: Optional[str] = None


class BookingAuditEntry(BaseModel):
    event: str
    at: datetime.datetime
    user_id: Optional[uuid.UUID] = None


class BookingBase(BaseModel):
    customer_id: uuid.UUID
    rate_card_version_id: Optional[uuid.UUID] = None
    schema_name: Optional[str] = Field(None, max_length=120)
    custom_fields: Dict[str, Any] = Field(default_factory=dict)
    booking_type: str = Field(default="SPOT", min_length=1, max_length=64)
    service_type: BookingServiceType = Field(default=BookingServiceType.PASSENGER)
    pickup_datetime: datetime.datetime
    drop_datetime: Optional[datetime.datetime] = None
    # route_info holds pickup/drop addresses + coords + passenger list or cargo items
    route_info: Dict[str, Any] = Field(default_factory=dict)
    vehicle_requirements: Dict[str, Any] = Field(default_factory=dict)
    driver_requirements: Dict[str, Any] = Field(default_factory=dict)
    operational_instructions: Optional[str] = None
    eway_bill_number: Optional[str] = Field(None, max_length=32)
    eway_bill_valid_until: Optional[datetime.datetime] = None
    stops: List[BookingStop] = Field(default_factory=list)
    boarding_pin: Optional[str] = Field(None, max_length=8)
    escort_required: Optional[bool] = None
    escort_guard_name: Optional[str] = Field(None, max_length=128)
    source: str = Field(default="MANUAL")

    @model_validator(mode="after")
    def _validate_route_info(self) -> "BookingBase":
        ri = dict(self.route_info or {})
        passengers = ri.get("passengers")
        first_passenger = passengers[0] if isinstance(passengers, list) and passengers and isinstance(passengers[0], dict) else {}
        # Passenger bookings may now carry an individual route for every rider.
        # The first passenger's route remains the operational booking route.
        if not ri.get("pickup_address"):
            ri["pickup_address"] = first_passenger.get("pickup_address")
        if not ri.get("drop_address"):
            ri["drop_address"] = first_passenger.get("drop_address")
        pickup = str(ri.get("pickup_address") or "").strip()
        drop = str(ri.get("drop_address") or "").strip()
        if len(pickup) < 3:
            raise ValueError("route_info.pickup_address must be at least 3 characters")
        if len(drop) < 3:
            raise ValueError("route_info.drop_address must be at least 3 characters")
        ri["pickup_address"] = pickup
        ri["drop_address"] = drop
        self.route_info = ri
        return self


class BookingCreate(BookingBase):
    status: BookingStatus = Field(default=BookingStatus.DRAFT)


class BookingUpdate(BaseModel):
    pickup_datetime: Optional[datetime.datetime] = None
    drop_datetime: Optional[datetime.datetime] = None
    route_info: Optional[Dict[str, Any]] = None
    vehicle_requirements: Optional[Dict[str, Any]] = None
    driver_requirements: Optional[Dict[str, Any]] = None
    operational_instructions: Optional[str] = None
    eway_bill_number: Optional[str] = Field(None, max_length=32)
    eway_bill_valid_until: Optional[datetime.datetime] = None
    stops: Optional[List[BookingStop]] = None
    status: Optional[BookingStatus] = None
    escort_required: Optional[bool] = None
    escort_guard_name: Optional[str] = Field(None, max_length=128)


class BookingResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    booking_number: str
    service_provider_id: uuid.UUID
    customer_id: uuid.UUID
    rate_card_version_id: Optional[uuid.UUID] = None
    schema_name: Optional[str] = None
    custom_fields: Dict[str, Any] = Field(default_factory=dict)
    booking_type: str
    service_type: BookingServiceType
    pickup_datetime: Optional[datetime.datetime] = None
    drop_datetime: Optional[datetime.datetime] = None
    route_info: Dict[str, Any] = Field(default_factory=dict)
    vehicle_requirements: Dict[str, Any] = Field(default_factory=dict)
    driver_requirements: Dict[str, Any] = Field(default_factory=dict)
    operational_instructions: Optional[str] = None
    eway_bill_number: Optional[str] = None
    eway_bill_valid_until: Optional[datetime.datetime] = None
    stops: List[BookingStop] = Field(default_factory=list)
    boarding_pin: Optional[str] = None
    escort_required: bool = False
    escort_guard_name: Optional[str] = None
    source: str
    status: BookingStatus
    metadata_: Dict[str, Any] = Field(default_factory=dict, alias="metadata_")
    safe_drop_confirmed_at: Optional[datetime.datetime] = None
    audit_timestamps: List[Dict[str, Any]] = Field(default_factory=list)
    # roster template fields
    is_template: bool = False
    active: bool = True
    route_code: Optional[str] = None
    route_name: Optional[str] = None
    shift_label: Optional[str] = None
    shift_time: Optional[str] = None
    duration_minutes: Optional[int] = None
    weekdays: Optional[List[int]] = None
    default_driver_id: Optional[uuid.UUID] = None
    default_vehicle_id: Optional[uuid.UUID] = None
    parent_booking_id: Optional[uuid.UUID] = None


class EwayBillUpdateRequest(BaseModel):
    eway_bill_number: str = Field(..., min_length=12, max_length=32, description="12-digit GST NIC e-Way Bill number")
    eway_bill_valid_until: datetime.datetime


class EwayBillCheckResponse(BaseModel):
    checked_count: int
    expiring_soon_count: int
    expired_count: int
    alerts: list[Dict[str, Any]] = Field(default_factory=list)


class BookingBulkItemError(BaseModel):
    row: int
    reference: Optional[str] = None
    error: str


class BookingBulkCreateRequest(BaseModel):
    bookings: list[Dict[str, Any]] = Field(..., min_length=1, max_length=5000)


class BookingBulkCreateResponse(BaseModel):
    created_count: int
    failed_count: int
    created: list[BookingResponse]
    errors: list[BookingBulkItemError]
