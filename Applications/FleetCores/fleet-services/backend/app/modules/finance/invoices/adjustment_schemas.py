from pydantic import BaseModel, Field, field_validator
import uuid
import datetime
from decimal import Decimal
from typing import List, Optional
from app.modules.finance.invoices.models import NoteType, NoteStatus

class AdjustmentNoteLineSchema(BaseModel):
    description: str = Field(min_length=1)
    amount: Decimal = Field(gt=0)

class AdjustmentNoteTaxLineSchema(BaseModel):
    tax_name: str = Field(min_length=1)
    tax_amount: Decimal = Field(ge=0)

class AdjustmentNoteCreateRequest(BaseModel):
    customer_id: uuid.UUID
    invoice_id: uuid.UUID
    note_type: NoteType
    note_date: datetime.date
    reason: str = Field(min_length=1)
    lines: List[AdjustmentNoteLineSchema] = Field(min_length=1)
    tax_lines: List[AdjustmentNoteTaxLineSchema] = []

class AdjustmentNoteResponse(BaseModel):
    id: uuid.UUID
    organisation_id: uuid.UUID
    customer_id: uuid.UUID
    invoice_id: uuid.UUID
    note_type: NoteType
    note_number: str
    note_date: datetime.date
    reason: str
    subtotal: Decimal
    tax_amount: Decimal
    grand_total: Decimal
    currency: str
    status: NoteStatus
    pdf_url: Optional[str]
    created_at: datetime.datetime

    @field_validator("note_date", mode="before")
    @classmethod
    def _coerce_note_date(cls, value):
        if isinstance(value, datetime.datetime):
            return value.date()
        return value
