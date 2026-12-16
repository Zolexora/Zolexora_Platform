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
    operating_unit_id: Optional[uuid.UUID] = None
    rate_card_version_id: Optional[uuid.UUID] = None
    schema_name: Optional[str] = Field(None, max_length=120)
    custom_fields: Dict[str, Any] = Field(default_factory=dict)
    booking_type: str = Field(default="SPOT", min_length=1, max_length=64)
    service_type: BookingServiceType = Field(default=BookingServiceType.PASSENGER)
    duty_start_time: Optional[datetime.datetime] = None
    duty_end_time: Optional[datetime.datetime] = None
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
        if isinstance(passengers, list):
            cleaned_pax = []
            for item in passengers:
                if not isinstance(item, dict):
                    continue
                p = dict(item)
                p.pop("same_as_first", None)
                for key in ("pickup_address", "drop_address"):
                    if p.get(key) is not None:
                        p[key] = str(p[key]).strip()
                cleaned_pax.append(p)
            ri["passengers"] = cleaned_pax
        cargo_items = ri.get("cargo_items")
        if isinstance(cargo_items, list):
            cleaned_cargo = []
            for item in cargo_items:
                if not isinstance(item, dict):
                    continue
                c = dict(item)
                for key in ("pickup_address", "drop_address"):
                    if c.get(key) is not None:
                        c[key] = str(c[key]).strip()
                cleaned_cargo.append(c)
            ri["cargo_items"] = cleaned_cargo
        self.route_info = ri
        return self


class BookingCreate(BookingBase):
    status: BookingStatus = Field(default=BookingStatus.DRAFT)


class BookingUpdate(BaseModel):
    operating_unit_id: Optional[uuid.UUID] = None
    rate_card_version_id: Optional[uuid.UUID] = None
    duty_start_time: Optional[datetime.datetime] = None
    duty_end_time: Optional[datetime.datetime] = None
    route_info: Optional[Dict[str, Any]] = None
    vehicle_requirements: Optional[Dict[str, Any]] = None
    driver_requirements: Optional[Dict[str, Any]] = None
    operational_instructions: Optional[str] = None
    eway_bill_number: Optional[str] = Field(None, max_length=32)
    eway_bill_valid_until: Optional[datetime.datetime] = None
    stops: Optional[List[Dict[str, Any]]] = None
    status: Optional[BookingStatus] = None
    escort_required: Optional[bool] = None
    escort_guard_name: Optional[str] = Field(None, max_length=128)
    boarding_pin: Optional[str] = Field(None, max_length=8)
    custom_fields: Optional[Dict[str, Any]] = None


class BookingBulkUpdateItem(BaseModel):
    booking_id: uuid.UUID
    updates: BookingUpdate


class BookingBulkUpdateRequest(BaseModel):
    items: list[BookingBulkUpdateItem] = Field(..., min_length=1, max_length=500)


class BookingBulkUpdateResponse(BaseModel):
    updated_count: int = 0
    skipped_count: int = 0
    booking_ids: list[uuid.UUID] = Field(default_factory=list)
    skipped_reasons: list[str] = Field(default_factory=list)


class BookingResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    booking_number: str
    service_provider_id: uuid.UUID
    customer_id: uuid.UUID
    operating_unit_id: Optional[uuid.UUID] = None
    rate_card_version_id: Optional[uuid.UUID] = None
    schema_name: Optional[str] = None
    custom_fields: Dict[str, Any] = Field(default_factory=dict)
    booking_type: str
    service_type: BookingServiceType
    duty_start_time: Optional[datetime.datetime] = None
    duty_end_time: Optional[datetime.datetime] = None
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
    bookings: list[Dict[str, Any]] = Field(..., min_length=1, max_length=50000)


class BookingBulkCreateResponse(BaseModel):
    created_count: int
    failed_count: int
    created: list[BookingResponse]
    errors: list[BookingBulkItemError]


class BookingBulkActionRequest(BaseModel):
    booking_ids: list[uuid.UUID] = Field(..., min_length=1, max_length=1000)
    create_duties: bool = False
    vehicle_id: Optional[uuid.UUID] = None
    driver_id: Optional[uuid.UUID] = None


class BookingBulkActionResponse(BaseModel):
    confirmed_count: int = 0
    created_duties_count: int = 0
    skipped_count: int = 0
    booking_ids: list[uuid.UUID] = Field(default_factory=list)
    duty_ids: list[uuid.UUID] = Field(default_factory=list)
    skipped_reasons: list[str] = Field(default_factory=list)


class BookingCreateDutyRequest(BaseModel):
    scheduled_start_time: datetime.datetime
    scheduled_end_time: datetime.datetime
    driver_id: Optional[uuid.UUID] = None
    vehicle_id: Optional[uuid.UUID] = None
    notes: Optional[str] = None
