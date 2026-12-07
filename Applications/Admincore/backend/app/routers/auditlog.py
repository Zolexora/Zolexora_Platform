from fastapi import APIRouter, Query

from ..schemas.auditlog import AdminAuditResponse
from ..services.auditlog import AUDIT_EVENT_LIMIT, list_admin_activity

router = APIRouter(prefix="/api/audit", tags=["Audit"])


@router.get("/events", response_model=AdminAuditResponse)
async def get_admin_activity(
    page: int = Query(1, ge=1, le=AUDIT_EVENT_LIMIT),
    limit: int = Query(50, ge=1, le=100),
) -> AdminAuditResponse:
    return await list_admin_activity(page, limit)
