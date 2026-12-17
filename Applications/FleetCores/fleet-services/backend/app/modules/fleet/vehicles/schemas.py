import datetime
from decimal import Decimal
import uuid
from typing import Literal, Optional
from pydantic import BaseModel, ConfigDict, Field, model_validator
from app.modules.fleet.vehicles.enums import (
    VehicleBodyType,
    VehicleOwnershipType,
    FuelType,
    VehicleOperationalStatus,
)


class VehicleBase(BaseModel):
    vendor_id: uuid.UUID
    operating_unit_id: Optional[uuid.UUID] = None
    registration_number: str = Field(..., min_length=4, max_length=32)
    vehicle_type: VehicleBodyType = Field(default=VehicleBodyType.SEDAN)
    custom_vehicle_type: Optional[str] = Field(None, max_length=64)
    ownership_type: VehicleOwnershipType = Field(default=VehicleOwnershipType.OWNED)
    make: Optional[str] = Field(None, max_length=64)
    model: Optional[str] = Field(None, max_length=64)
    year: Optional[int] = Field(None, ge=1970, le=2050)
    fuel_type: FuelType = Field(default=FuelType.DIESEL)
    payload_capacity_kg: Optional[Decimal] = Field(None, ge=Decimal("0.0"))
    volume_cft: Optional[Decimal] = Field(None, ge=Decimal("0.0"))
    odometer_km: Decimal = Field(default=Decimal("0.0"), ge=Decimal("0.0"))
    fastag_id: Optional[str] = Field(None, max_length=64)
    gps_device_id: Optional[str] = Field(None, max_length=64)
    rc_number: Optional[str] = Field(None, max_length=64)
    rc_expiry: Optional[datetime.date] = None
    fitness_expiry: Optional[datetime.date] = None
    permit_expiry: Optional[datetime.date] = None
    insurance_expiry: Optional[datetime.date] = None
    puc_expiry: Optional[datetime.date] = None
    documents: dict = Field(default_factory=dict)


class VehicleCreate(VehicleBase):
    vendor_code: Optional[str] = Field(None, max_length=32)
    vendor_zolexora_id: Optional[str] = Field(None, max_length=64)


class VehicleBulkCreateItem(BaseModel):
    """Single vehicle row for bulk import (CSV-friendly, all optional except reg_number)."""
    registration_number: str = Field(..., min_length=4, max_length=32)
    vehicle_type: Optional[str] = "SEDAN"
    custom_vehicle_type: Optional[str] = None
    operating_unit_id: Optional[uuid.UUID] = None
    operating_unit_code: Optional[str] = None
    sub_operating_unit_code: Optional[str] = None
    vendor_code: Optional[str] = None
    vendor_zolexora_id: Optional[str] = None
    ownership_type: Optional[str] = None
    make: Optional[str] = None
    model: Optional[str] = None
    year: Optional[int] = None
    fuel_type: Optional[str] = "DIESEL"
    payload_capacity_kg: Optional[Decimal] = None
    odometer_km: Optional[Decimal] = Decimal("0.0")
    fastag_id: Optional[str] = None
    gps_device_id: Optional[str] = None

    @model_validator(mode="after")
    def require_vendor(self):
        if not (self.vendor_code and self.vendor_code.strip()) and not (
            self.vendor_zolexora_id and self.vendor_zolexora_id.strip()
        ):
            raise ValueError("Vendor code or Vendor Zolexora ID is required")
        return self


class VehicleBulkEditItem(BaseModel):
    """Single vehicle row for bulk CSV update matched by registration_number."""
    registration_number: str = Field(..., min_length=4, max_length=32)
    vehicle_type: Optional[str] = None
    custom_vehicle_type: Optional[str] = None
    operating_unit_id: Optional[uuid.UUID] = None
    operating_unit_code: Optional[str] = None
    sub_operating_unit_code: Optional[str] = None
    vendor_code: Optional[str] = None
    vendor_zolexora_id: Optional[str] = None
    ownership_type: Optional[str] = None
    make: Optional[str] = None
    model: Optional[str] = None
    year: Optional[int] = None
    fuel_type: Optional[str] = None
    payload_capacity_kg: Optional[Decimal] = None
    volume_cft: Optional[Decimal] = None
    odometer_km: Optional[Decimal] = None
    fastag_id: Optional[str] = None
    gps_device_id: Optional[str] = None
    rc_number: Optional[str] = None
    status: Optional[str] = None


class VehicleBulkCreateRequest(BaseModel):
    vehicles: list[VehicleBulkCreateItem] = Field(..., min_length=1, max_length=5000)


class VehicleBulkUpdateRequest(BaseModel):
    vehicles: list[VehicleBulkEditItem] = Field(..., min_length=1, max_length=5000)
    create_missing: bool = False


class VehicleBulkResult(BaseModel):
    total: int
    succeeded: int
    failed: int
    errors: list[dict]  # [{row, registration_number, error}]


class VehicleUpdate(BaseModel):
    vendor_id: Optional[uuid.UUID] = None
    operating_unit_id: Optional[uuid.UUID] = None
    vendor_code: Optional[str] = Field(None, max_length=32)
    vendor_zolexora_id: Optional[str] = Field(None, max_length=64)
    registration_number: Optional[str] = Field(None, min_length=4, max_length=32)
    vehicle_type: Optional[VehicleBodyType] = None
    custom_vehicle_type: Optional[str] = Field(None, max_length=64)
    ownership_type: Optional[VehicleOwnershipType] = None
    make: Optional[str] = Field(None, max_length=64)
    model: Optional[str] = Field(None, max_length=64)
    year: Optional[int] = Field(None, ge=1970, le=2050)
    fuel_type: Optional[FuelType] = None
    payload_capacity_kg: Optional[Decimal] = Field(None, ge=Decimal("0.0"))
    volume_cft: Optional[Decimal] = Field(None, ge=Decimal("0.0"))
    odometer_km: Optional[Decimal] = Field(None, ge=Decimal("0.0"))
    fastag_id: Optional[str] = Field(None, max_length=64)
    gps_device_id: Optional[str] = Field(None, max_length=64)
    rc_number: Optional[str] = Field(None, max_length=64)
    rc_expiry: Optional[datetime.date] = None
    fitness_expiry: Optional[datetime.date] = None
    permit_expiry: Optional[datetime.date] = None
    insurance_expiry: Optional[datetime.date] = None
    puc_expiry: Optional[datetime.date] = None
    status: Optional[VehicleOperationalStatus] = None
    documents: Optional[dict] = None

    @model_validator(mode="after")
    def reject_clearing_vendor(self):
        if "vendor_id" in self.model_fields_set and self.vendor_id is None:
            raise ValueError("Vendor is required and cannot be cleared")
        return self


class VehicleResponse(VehicleBase):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organisation_id: uuid.UUID
    vendor_code: Optional[str] = None
    vendor_zolexora_id: Optional[str] = None
    vendor_name: Optional[str] = None
    vendor_pan: Optional[str] = None
    operating_unit_name: Optional[str] = None
    operating_unit_code: Optional[str] = None
    operating_unit_label: Optional[str] = None
    in_scope: bool = True
    status: VehicleOperationalStatus
    created_at: datetime.datetime
    updated_at: datetime.datetime


class VehicleTransferRequestCreate(BaseModel):
    vehicle_id: uuid.UUID
    to_operating_unit_id: uuid.UUID
    reason: Optional[str] = Field(None, max_length=500)


class VehicleTransferReviewRequest(BaseModel):
    action: Literal["APPROVE", "REJECT"]
    review_note: Optional[str] = Field(None, max_length=500)


class VehicleTransferRequestResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organisation_id: uuid.UUID
    vehicle_id: uuid.UUID
    vehicle_registration: Optional[str] = None
    vehicle_type: Optional[str] = None
    from_operating_unit_id: Optional[uuid.UUID] = None
    from_operating_unit_name: Optional[str] = None
    from_operating_unit_code: Optional[str] = None
    from_operating_unit_label: Optional[str] = None
    to_operating_unit_id: uuid.UUID
    to_operating_unit_name: Optional[str] = None
    to_operating_unit_code: Optional[str] = None
    to_operating_unit_label: Optional[str] = None
    status: str
    requested_by_user_id: Optional[uuid.UUID] = None
    requested_by_name: Optional[str] = None
    reason: Optional[str] = None
    reviewed_by_user_id: Optional[uuid.UUID] = None
    reviewed_by_name: Optional[str] = None
    review_note: Optional[str] = None
    reviewed_at: Optional[datetime.datetime] = None
    can_approve: bool = False
    can_cancel: bool = False
    created_at: datetime.datetime
    updated_at: datetime.datetime
