import datetime
import uuid
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field


class VehicleDriverAssignCreate(BaseModel):
    vehicle_id: uuid.UUID
    driver_id: uuid.UUID
    assigned_at: Optional[datetime.datetime] = None
    unassigned_at: Optional[datetime.datetime] = None
    notes: Optional[str] = Field(None, max_length=500)


class VehicleDriverAssignUpdate(BaseModel):
    vehicle_id: Optional[uuid.UUID] = None
    driver_id: Optional[uuid.UUID] = None
    assigned_at: Optional[datetime.datetime] = None
    unassigned_at: Optional[datetime.datetime] = None
    notes: Optional[str] = Field(None, max_length=500)


class VehicleDriverEndRequest(BaseModel):
    unassigned_at: Optional[datetime.datetime] = None
    notes: Optional[str] = Field(None, max_length=500)


class VehicleDriverBulkItem(BaseModel):
    vehicle_id: Optional[uuid.UUID] = None
    vehicle_registration: Optional[str] = Field(None, max_length=32)
    driver_id: Optional[uuid.UUID] = None
    driver_zolexora_id: Optional[str] = Field(None, max_length=64)
    driver_phone: Optional[str] = Field(None, max_length=32)
    driver_code: Optional[str] = Field(None, max_length=32)
    driver_email: Optional[str] = Field(None, max_length=160)
    driver_identifier: Optional[str] = Field(None, max_length=160)
    assigned_at: Optional[datetime.datetime | str] = None
    unassigned_at: Optional[datetime.datetime | str] = None
    notes: Optional[str] = Field(None, max_length=500)


class VehicleDriverBulkRequest(BaseModel):
    assignments: list[VehicleDriverBulkItem] = Field(..., min_length=1, max_length=5000)


class VehicleDriverBulkError(BaseModel):
    row: int
    vehicle_registration: Optional[str] = None
    driver: Optional[str] = None
    error: str


class VehicleDriverBulkResult(BaseModel):
    total: int
    succeeded: int
    failed: int
    errors: list[VehicleDriverBulkError] = Field(default_factory=list)


class VehicleDriverAssignmentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organisation_id: uuid.UUID
    vehicle_id: uuid.UUID
    driver_id: uuid.UUID
    assigned_at: datetime.datetime
    unassigned_at: Optional[datetime.datetime] = None
    assigned_by_user_id: Optional[uuid.UUID] = None
    notes: Optional[str] = None
    is_active: bool = True
    vehicle_registration: Optional[str] = None
    vehicle_type: Optional[str] = None
    driver_name: Optional[str] = None
    driver_phone: Optional[str] = None
    driver_zolexora_id: Optional[str] = None
    created_at: datetime.datetime
    updated_at: datetime.datetime
