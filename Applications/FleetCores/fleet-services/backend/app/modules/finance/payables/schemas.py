import uuid
import datetime
from typing import List, Optional
from decimal import Decimal
from pydantic import BaseModel, ConfigDict, Field


class PayableLineCreate(BaseModel):
    description: str = Field(min_length=1)
    amount: Decimal = Field(gt=0)
    is_deduction: bool = False


class PayableCreateRequest(BaseModel):
    vendor_id: Optional[uuid.UUID] = None
    driver_id: Optional[uuid.UUID] = None
    duty_id: Optional[uuid.UUID] = None
    reference_number: str = Field(min_length=1, max_length=64)
    currency: str = Field(default="INR", min_length=3, max_length=3)
    notes: Optional[str] = None
    lines: List[PayableLineCreate] = Field(min_length=1)


class PayableLineResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    description: str
    amount: Decimal
    is_deduction: bool


class PayableResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organisation_id: uuid.UUID
    vendor_id: Optional[uuid.UUID]
    vendor_name: Optional[str] = None
    driver_id: Optional[uuid.UUID]
    driver_name: Optional[str] = None
    duty_id: Optional[uuid.UUID]
    duty_number: Optional[str] = None
    financial_snapshot_id: Optional[uuid.UUID] = None
    reference_number: str
    subtotal: Decimal
    deductions: Decimal
    advances: Decimal
    grand_total: Decimal
    settled_amount: Decimal = Decimal("0.00")
    currency: str
    status: str
    notes: Optional[str]
    created_at: datetime.datetime
    lines: List[PayableLineResponse] = Field(default_factory=list)


class SettlementCreateRequest(BaseModel):
    amount: Decimal = Field(gt=0)
    settlement_date: datetime.date = Field(default_factory=datetime.date.today)
    payment_reference: Optional[str] = None
    notes: Optional[str] = None


class PayableCancelRequest(BaseModel):
    reason: Optional[str] = Field(None, max_length=512)


class SettlementResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    payable_id: uuid.UUID
    amount: Decimal
    settlement_date: datetime.datetime
    payment_reference: Optional[str]
    notes: Optional[str]
    created_at: datetime.datetime


class SettlementHistoryResponse(SettlementResponse):
    payable_reference: str
    payee_name: Optional[str] = None
    vendor_id: Optional[uuid.UUID] = None
    driver_id: Optional[uuid.UUID] = None
    currency: str = "INR"


class VendorSettlementStatementCreateRequest(BaseModel):
    vendor_id: Optional[uuid.UUID] = None
    driver_id: Optional[uuid.UUID] = None
    period_start: Optional[datetime.date] = None
    period_end: Optional[datetime.date] = None
    statement_date: datetime.date = Field(default_factory=datetime.date.today)


class VendorSettlementStatementResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organisation_id: uuid.UUID
    statement_number: str
    statement_date: datetime.datetime
    gross_payable: Decimal
    total_deductions: Decimal
    total_advances: Decimal
    net_payable: Decimal
    currency: str
    vendor_id: Optional[uuid.UUID] = None
    vendor_name: Optional[str] = None
    driver_id: Optional[uuid.UUID] = None
    driver_name: Optional[str] = None
    period_start: Optional[datetime.datetime] = None
    period_end: Optional[datetime.datetime] = None
    pdf_url: Optional[str] = None
    created_at: datetime.datetime
