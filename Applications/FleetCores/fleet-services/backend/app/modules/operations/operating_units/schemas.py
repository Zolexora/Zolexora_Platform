import uuid
from typing import Optional
from pydantic import BaseModel, ConfigDict
from datetime import datetime
from app.modules.operations.operating_units.models import OperatingUnitStatus

class OperatingUnitBase(BaseModel):
    code: str
    name: str
    status: Optional[OperatingUnitStatus] = OperatingUnitStatus.ACTIVE
    parent_operating_unit_id: Optional[uuid.UUID] = None

class OperatingUnitCreate(OperatingUnitBase):
    pass

class OperatingUnitUpdate(BaseModel):
    code: Optional[str] = None
    name: Optional[str] = None
    status: Optional[OperatingUnitStatus] = None
    parent_operating_unit_id: Optional[uuid.UUID] = None

class OperatingUnitResponse(OperatingUnitBase):
    id: uuid.UUID
    organisation_id: uuid.UUID
    created_at: datetime
    updated_at: datetime
    
    model_config = ConfigDict(from_attributes=True)

class OperatingUnitLocationBase(BaseModel):
    code: str
    name: str
    address_line1: Optional[str] = None
    address_line2: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    country: Optional[str] = None
    postal_code: Optional[str] = None
    latitude: Optional[str] = None
    longitude: Optional[str] = None
    status: Optional[OperatingUnitStatus] = OperatingUnitStatus.ACTIVE

class OperatingUnitLocationCreate(OperatingUnitLocationBase):
    pass

class OperatingUnitLocationUpdate(OperatingUnitLocationBase):
    code: Optional[str] = None
    name: Optional[str] = None

class OperatingUnitLocationResponse(OperatingUnitLocationBase):
    id: uuid.UUID
    operating_unit_id: uuid.UUID
    organisation_id: uuid.UUID
    created_at: datetime
    updated_at: datetime
    
    model_config = ConfigDict(from_attributes=True)


class OperatingUnitMemberAdd(BaseModel):
    member_id: uuid.UUID
    user_id: Optional[uuid.UUID] = None
    zolexora_id: Optional[str] = None
    member_name: Optional[str] = None
    member_email: Optional[str] = None


class OperatingUnitMemberResponse(BaseModel):
    id: uuid.UUID
    organisation_id: uuid.UUID
    operating_unit_id: uuid.UUID
    member_id: uuid.UUID
    user_id: Optional[uuid.UUID] = None
    zolexora_id: Optional[str] = None
    member_name: Optional[str] = None
    member_email: Optional[str] = None
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)
