import datetime
import uuid

from pydantic import BaseModel, ConfigDict


class TollStatementResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    file_name: str
    content_type: str
    file_url: str
    file_size_bytes: int
    reconciliation_status: str
    uploaded_by_user_id: uuid.UUID
    uploaded_at: datetime.datetime


class TollStatementReconcileResponse(BaseModel):
    statement_id: uuid.UUID
    reconciliation_status: str
    total_rows: int
    matched_rows: int
    synced_rows: int
    unmatched_rows: int
    duplicate_rows: int
    errors: list[str] = []
