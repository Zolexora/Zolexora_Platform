import uuid
import datetime
from typing import List, Optional
from decimal import Decimal
from pydantic import BaseModel, ConfigDict, Field


class PaymentAllocationCreate(BaseModel):
    invoice_id: uuid.UUID
    amount_allocated: Decimal = Field(gt=0)


class PaymentCreateRequest(BaseModel):
    customer_id: Optional[uuid.UUID] = None
    provider: str
    provider_transaction_id: Optional[str] = None
    payment_method: Optional[str] = None
    amount: Decimal = Field(gt=0)
    currency: str = "INR"
    payment_date: datetime.date = Field(default_factory=datetime.date.today)
    notes: Optional[str] = None
    allocations: List[PaymentAllocationCreate] = Field(default_factory=list)


class PaymentAllocateRequest(BaseModel):
    allocations: List[PaymentAllocationCreate] = Field(min_length=1)


class PaymentAllocationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    invoice_id: uuid.UUID
    amount_allocated: Decimal


class PaymentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organisation_id: uuid.UUID
    customer_id: Optional[uuid.UUID]
    provider: str
    provider_transaction_id: Optional[str]
    payment_method: Optional[str]
    amount: Decimal
    unallocated_amount: Decimal
    currency: str
    payment_date: datetime.datetime
    status: str
    notes: Optional[str]
    reconciled_at: Optional[datetime.datetime] = None
    allocations: List[PaymentAllocationResponse] = Field(default_factory=list)
