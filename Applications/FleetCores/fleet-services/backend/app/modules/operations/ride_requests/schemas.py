import datetime
import uuid
from typing import Any, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field
from app.modules.operations.bookings.enums import BookingStatus
from app.modules.operations.duties.schemas import DutyStatus


RideKind = Literal["YATRAAGO_RIDE", "CORPORATE_CAPTAIN_REQUEST"]
RideStatus = Literal["OPEN", "CLAIMED_BY_CORP", "ACCEPTED_BY_CAPTAIN", "IN_PROGRESS", "COMPLETED", "CANCELLED"]


class RideStop(BaseModel):
    seq: int = Field(..., ge=1)
    stop_type: str = Field(default="PICKUP")
    address: str = Field(..., min_length=3)
    lat: Optional[float] = None
    lng: Optional[float] = None


class YatraagoProfileResponse(BaseModel):
    id: uuid.UUID
    full_name: Optional[str] = None
    email: Optional[str] = None
    phone_number: Optional[str] = None
    zolexora_id: Optional[str] = None
    is_business_session: bool = False
    zolexora_org_id: Optional[str] = None
    org_name: Optional[str] = None


class YatraagoRideCreate(BaseModel):
    pickup_address: str = Field(..., min_length=3)
    drop_address: str = Field(..., min_length=3)
    duty_start_time: Optional[datetime.datetime] = None
    vehicle_category: str = Field(default="SEDAN", min_length=2, max_length=32)
    stops: list[RideStop] = Field(default_factory=list)
    boarding_pin: Optional[str] = Field(None, min_length=4, max_length=8)
    offered_fare: Optional[float] = Field(None, gt=0)
    requester_name: Optional[str] = Field(None, max_length=160)
    requester_phone: Optional[str] = Field(None, max_length=32)
    notes: Optional[str] = None


class CorporateCaptainRequestCreate(BaseModel):
    booking_id: Optional[uuid.UUID] = None
    pickup_address: Optional[str] = Field(None, min_length=3)
    drop_address: Optional[str] = Field(None, min_length=3)
    duty_start_time: Optional[datetime.datetime] = None
    vehicle_category: str = Field(default="SEDAN", min_length=2, max_length=32)
    stops: list[RideStop] = Field(default_factory=list)
    boarding_pin: Optional[str] = Field(None, min_length=4, max_length=8)
    offered_fare: Optional[float] = Field(None, gt=0)
    requester_name: Optional[str] = Field(None, max_length=160)
    requester_phone: Optional[str] = Field(None, max_length=32)
    notes: Optional[str] = None


class CaptainStatusUpdate(BaseModel):
    status: Literal["IN_PROGRESS", "COMPLETED", "CANCELLED"]
    boarding_pin: Optional[str] = Field(None, max_length=8)


class RideRequestResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    request_number: str
    kind: str
    status: str
    requester_user_id: uuid.UUID
    requester_name: Optional[str] = None
    requester_phone: Optional[str] = None
    requester_email: Optional[str] = None
    organisation_id: Optional[uuid.UUID] = None
    source_organisation_name: Optional[str] = None
    booking_id: Optional[uuid.UUID] = None
    booking_number: Optional[str] = None
    booking_status: Optional[BookingStatus] = None
    duty_id: Optional[uuid.UUID] = None
    duty_status: Optional[DutyStatus] = None
    captain_user_id: Optional[uuid.UUID] = None
    captain_name: Optional[str] = None
    captain_phone: Optional[str] = None
    vehicle_category: str
    pickup_address: str
    drop_address: str
    duty_start_time: Optional[datetime.datetime] = None
    stops: list[dict[str, Any]] = Field(default_factory=list)
    boarding_pin: Optional[str] = None
    boarding_pin_required: bool = False
    offered_fare: Optional[float] = None
    notes: Optional[str] = None
    accepted_at: Optional[datetime.datetime] = None
    started_at: Optional[datetime.datetime] = None
    completed_at: Optional[datetime.datetime] = None
    cancelled_at: Optional[datetime.datetime] = None
    created_at: datetime.datetime
    updated_at: datetime.datetime


class ClaimYatraagoResponse(BaseModel):
    ride_request: RideRequestResponse
    booking_id: uuid.UUID
    booking_number: str
    booking_status: str
