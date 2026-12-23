import datetime
import uuid
import enum
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, ConfigDict, Field

class DutyStatus(str, enum.Enum):
    UNASSIGNED = "UNASSIGNED"
    ASSIGNED = "ASSIGNED"
    # Deprecated: kept for PostgreSQL enum compatibility; not used in active workflows.
    DRIVER_ACCEPTANCE_PENDING = "DRIVER_ACCEPTANCE_PENDING"
    ACCEPTED = "ACCEPTED"
    DISPATCHED = "DISPATCHED"
    STARTED = "STARTED"
    ARRIVED_PICKUP = "ARRIVED_PICKUP"
    IN_TRANSIT = "IN_TRANSIT"
    ARRIVED_DROP = "ARRIVED_DROP"
    DUTY_COMPLETED = "DUTY_COMPLETED"
    CANCELLED = "CANCELLED"

class DutyAssignmentStatus(str, enum.Enum):
    PENDING = "PENDING"
    ACCEPTED = "ACCEPTED"
    REJECTED = "REJECTED"
    CANCELLED = "CANCELLED"

class DutyBase(BaseModel):
    booking_id: uuid.UUID
    scheduled_start_time: datetime.datetime
    scheduled_end_time: datetime.datetime
    notes: Optional[str] = None

class DutyCreate(DutyBase):
    driver_id: Optional[uuid.UUID] = None
    driver_zolexora_id: Optional[str] = Field(None, max_length=64)
    vehicle_id: uuid.UUID
    supervisor_id: Optional[uuid.UUID] = None
    supervisor_name: Optional[str] = Field(None, max_length=160)
    supervisor_phone: Optional[str] = Field(None, max_length=32)

class DutyAssignRequest(BaseModel):
    driver_id: Optional[uuid.UUID] = None
    driver_zolexora_id: Optional[str] = Field(None, max_length=64)
    vehicle_id: uuid.UUID
    supervisor_id: Optional[uuid.UUID] = None
    supervisor_name: Optional[str] = Field(None, max_length=160)
    supervisor_phone: Optional[str] = Field(None, max_length=32)

class DutyReassignRequest(BaseModel):
    driver_id: Optional[uuid.UUID] = None
    vehicle_id: Optional[uuid.UUID] = None
    supervisor_id: Optional[uuid.UUID] = None
    supervisor_name: Optional[str] = None
    supervisor_phone: Optional[str] = None
    reason: str = Field(..., min_length=3)

class DriverActionRequest(BaseModel):
    reason: Optional[str] = None


class DutyBulkDispatchRequest(BaseModel):
    duty_ids: List[uuid.UUID] = Field(..., min_length=1, max_length=1000)


class DutyBulkDispatchResponse(BaseModel):
    dispatched_count: int = 0
    skipped_count: int = 0
    duty_ids: List[uuid.UUID] = Field(default_factory=list)
    skipped_reasons: List[str] = Field(default_factory=list)


class DutyBulkCompleteResponse(BaseModel):
    completed_count: int = 0
    skipped_count: int = 0
    duty_ids: List[uuid.UUID] = Field(default_factory=list)
    skipped_reasons: List[str] = Field(default_factory=list)

class DutyAssignmentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    duty_id: uuid.UUID
    driver_id: uuid.UUID
    vehicle_id: uuid.UUID
    assigned_by_user_id: uuid.UUID
    status: DutyAssignmentStatus
    assigned_at: datetime.datetime
    accepted_at: Optional[datetime.datetime] = None
    rejected_at: Optional[datetime.datetime] = None
    rejection_reason: Optional[str] = None

class DutyBookingSummary(BaseModel):
    id: uuid.UUID
    customer_id: Optional[uuid.UUID] = None
    operating_unit_id: Optional[uuid.UUID] = None
    operating_unit_name: Optional[str] = None
    booking_number: str
    booking_type: Optional[str] = None
    service_type: Optional[str] = None
    customer_name: Optional[str] = None
    customer_zolexora_id: Optional[str] = None
    customer_phone: Optional[str] = None
    passenger_name: Optional[str] = None
    passenger_phone: Optional[str] = None
    passenger_count: Optional[int] = None
    shift_label: Optional[str] = None
    pickup_address: Optional[str] = None
    pickup_lat: Optional[float] = None
    pickup_lng: Optional[float] = None
    drop_address: Optional[str] = None
    drop_lat: Optional[float] = None
    drop_lng: Optional[float] = None
    duty_start_time: Optional[datetime.datetime] = None
    duty_end_time: Optional[datetime.datetime] = None
    route_info: Dict[str, Any] = Field(default_factory=dict)
    vehicle_requirements: Dict[str, Any] = Field(default_factory=dict)
    driver_requirements: Dict[str, Any] = Field(default_factory=dict)
    cargo_description: Optional[str] = None
    cargo_weight_kg: Optional[float] = None
    special_instructions: Optional[str] = None
    eway_bill_number: Optional[str] = None
    eway_bill_valid_until: Optional[datetime.datetime] = None
    stops: List[Dict[str, Any]] = Field(default_factory=list)
    boarding_pin: Optional[str] = None
    escort_required: bool = False
    escort_guard_name: Optional[str] = None
    safe_drop_confirmed_at: Optional[datetime.datetime] = None
    schema_name: Optional[str] = None
    custom_fields: Optional[Dict[str, Any]] = None


class DutyUpdateRequest(BaseModel):
    scheduled_start_time: Optional[datetime.datetime] = None
    scheduled_end_time: Optional[datetime.datetime] = None
    notes: Optional[str] = None
    supervisor_name: Optional[str] = Field(None, max_length=160)
    supervisor_phone: Optional[str] = Field(None, max_length=32)
    duty_start_time: Optional[datetime.datetime] = None
    duty_end_time: Optional[datetime.datetime] = None
    route_info: Optional[Dict[str, Any]] = None
    vehicle_requirements: Optional[Dict[str, Any]] = None
    driver_requirements: Optional[Dict[str, Any]] = None
    stops: Optional[List[Dict[str, Any]]] = None
    operational_instructions: Optional[str] = None
    eway_bill_number: Optional[str] = Field(None, max_length=32)
    eway_bill_valid_until: Optional[datetime.datetime] = None
    escort_required: Optional[bool] = None
    escort_guard_name: Optional[str] = Field(None, max_length=128)
    boarding_pin: Optional[str] = Field(None, max_length=8)
    custom_fields: Optional[Dict[str, Any]] = None


class DutyBulkUpdateItem(BaseModel):
    duty_id: uuid.UUID
    updates: DutyUpdateRequest


class DutyBulkUpdateRequest(BaseModel):
    items: List[DutyBulkUpdateItem] = Field(..., min_length=1, max_length=500)


class DutyBulkUpdateResponse(BaseModel):
    updated_count: int = 0
    skipped_count: int = 0
    duty_ids: List[uuid.UUID] = Field(default_factory=list)
    skipped_reasons: List[str] = Field(default_factory=list)


class DutyStopUpdateRequest(BaseModel):
    status: str = Field(..., pattern="^(ARRIVED|BOARDED|DROPPED|NO_SHOW|DELIVERED)$")
    pin: Optional[str] = Field(None, max_length=8)
    pod_url: Optional[str] = None
    notes: Optional[str] = None
    latitude: Optional[float] = Field(None, ge=-90.0, le=90.0)
    longitude: Optional[float] = Field(None, ge=-180.0, le=180.0)


class EscortVerifyRequest(BaseModel):
    escort_guard_name: str = Field(..., min_length=2, max_length=128)


class SafeDropConfirmRequest(BaseModel):
    pin: Optional[str] = Field(None, max_length=8)
    notes: Optional[str] = None
    latitude: Optional[float] = Field(None, ge=-90.0, le=90.0)
    longitude: Optional[float] = Field(None, ge=-180.0, le=180.0)


class PassengerNotifyRequest(BaseModel):
    public_origin: Optional[str] = Field(None, max_length=256)


class PassengerRecipientPayload(BaseModel):
    seq: Optional[int] = None
    name: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    boarding_pin: Optional[str] = None
    message: str
    wa_url: Optional[str] = None


class PassengerNotifyResponse(BaseModel):
    duty_id: str
    duty_number: str
    stage: str
    share_token: Optional[str] = None
    tracking_url: Optional[str] = None
    boarding_pin: Optional[str] = None
    message_text: str
    recipients: List[PassengerRecipientPayload] = Field(default_factory=list)


class DutyVehicleSummary(BaseModel):
    id: uuid.UUID
    registration_number: str
    make: Optional[str] = None
    model: Optional[str] = None
    fuel_type: Optional[str] = None
    odometer_km: Optional[float] = None
    vendor_id: Optional[uuid.UUID] = None
    vendor_zolexora_id: Optional[str] = None


class DutyDriverSummary(BaseModel):
    id: uuid.UUID
    full_name: str
    phone: str
    vendor_id: Optional[uuid.UUID] = None
    zolexora_id: Optional[str] = None


class DutyTripSummary(BaseModel):
    id: uuid.UUID
    trip_number: str
    status: str
    start_odometer: float
    end_odometer: Optional[float] = None
    total_distance_km: Optional[float] = None
    start_timestamp: Optional[datetime.datetime] = None
    end_timestamp: Optional[datetime.datetime] = None
    share_token: Optional[str] = None
    completion_data: Dict[str, Any] = Field(default_factory=dict)
    completion_fields: List[Dict[str, Any]] = Field(default_factory=list)
    toll_amount: float = 0.0
    fuel_amount: float = 0.0
    parking_amount: float = 0.0
    waiting_minutes: int = 0
    pod_attachment_url: Optional[str] = None
    pod_notes: Optional[str] = None
    operational_receipts: List[Dict[str, Any]] = Field(default_factory=list)


class DutyResponse(DutyBase):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    duty_number: str
    organisation_id: uuid.UUID
    driver_id: Optional[uuid.UUID] = None
    driver_zolexora_id: Optional[str] = None
    vehicle_id: Optional[uuid.UUID] = None
    supervisor_id: Optional[uuid.UUID] = None
    supervisor_name: Optional[str] = None
    supervisor_phone: Optional[str] = None
    start_time: Optional[datetime.datetime] = None
    end_time: Optional[datetime.datetime] = None
    actual_start_time: Optional[datetime.datetime] = None
    actual_end_time: Optional[datetime.datetime] = None
    dispatched_at: Optional[datetime.datetime] = None
    dispatched_by_user_id: Optional[uuid.UUID] = None
    start_km: Optional[float] = None
    end_km: Optional[float] = None
    status: DutyStatus
    booking: Optional[DutyBookingSummary] = None
    vehicle: Optional[DutyVehicleSummary] = None
    driver: Optional[DutyDriverSummary] = None
    trip: Optional[DutyTripSummary] = None
    created_at: datetime.datetime
    updated_at: datetime.datetime


class SlaSafetyAuditRow(BaseModel):
    duty_id: uuid.UUID
    duty_number: str
    booking_number: Optional[str] = None
    booking_type: Optional[str] = None
    customer_name: Optional[str] = None
    driver_name: Optional[str] = None
    vehicle_registration: Optional[str] = None
    scheduled_start_time: datetime.datetime
    actual_start_time: Optional[datetime.datetime] = None
    actual_end_time: Optional[datetime.datetime] = None
    delay_minutes: Optional[int] = None
    on_time: Optional[bool] = None
    escort_required: bool = False
    escort_guard_name: Optional[str] = None
    safe_drop_confirmed_at: Optional[datetime.datetime] = None
    boarded_count: int = 0
    dropped_count: int = 0
    no_show_count: int = 0
    status: str


class SlaSafetyReportResponse(BaseModel):
    total_duties: int
    completed_duties: int
    started_duties: int
    on_time_start_count: int
    on_time_start_pct: float
    escort_required_count: int
    escort_verified_count: int
    safe_drop_confirmed_count: int
    safety_compliance_pct: float
    total_stops: int
    boarded_stops: int
    dropped_stops: int
    no_show_stops: int
    rows: List[SlaSafetyAuditRow] = Field(default_factory=list)

