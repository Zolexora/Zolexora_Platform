from datetime import datetime, timezone
from fastapi import APIRouter, Depends
from ..auth import INFISICAL_ENV
from ..schemas.health import SystemHealthResponse, DatabaseHealthReport
from ..services.telemetry import database_health
from ..rbac import TELEMETRY_READ, require_permission

router = APIRouter(prefix="/api/health", tags=["Health"])


@router.get("", response_model=SystemHealthResponse)
def get_system_health_status() -> SystemHealthResponse:
    """Liveness probe (no auth)."""
    return SystemHealthResponse(
        status="ok",
        service="admincore-backend",
        version="1.0.0",
        environment=INFISICAL_ENV,
        timestamp=datetime.now(timezone.utc).isoformat(),
    )


@router.get("/databases", response_model=DatabaseHealthReport, dependencies=[Depends(require_permission(TELEMETRY_READ))])
async def get_database_health() -> DatabaseHealthReport:
    """Probes every Supabase and MongoDB connection."""
    return await database_health()
