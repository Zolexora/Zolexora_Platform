from typing import List

from pydantic import BaseModel


class AdminAuditEvent(BaseModel):
    id: str
    actor_id: str
    action: str
    resource: str
    status_code: int
    occurred_at: str


class AdminAuditResponse(BaseModel):
    events: List[AdminAuditEvent]
    total: int
    page: int
    limit: int
