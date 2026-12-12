import logging

from fastapi import APIRouter, Depends, Request, status
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db

router = APIRouter(tags=["Health"])
logger = logging.getLogger(__name__)


@router.get("/health", status_code=status.HTTP_200_OK)
async def health_check():
    return {
        "status": "ok",
        "service": "zolexora-fleetcores-api",
        "version": "0.1.0",
    }


@router.get("/ready", status_code=status.HTTP_200_OK)
async def readiness_check(request: Request, db: AsyncSession = Depends(get_db)):
    db_status = "ok"
    try:
        await db.execute(text("SELECT 1"))
    except Exception:
        logger.exception(
            "Database readiness check failed",
            extra={"request_id": getattr(request.state, "request_id", "unknown")},
        )
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "status": "degraded",
                "service": "zolexora-fleetcores-api",
                "database": "unhealthy",
            },
        )

    bootstrap_failures = list(getattr(request.app.state, "bootstrap_failures", ()))
    if bootstrap_failures:
        logger.error(
            "Bootstrap readiness check failed: %s",
            ", ".join(bootstrap_failures),
            extra={"request_id": getattr(request.state, "request_id", "unknown")},
        )
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "status": "degraded",
                "service": "zolexora-fleetcores-api",
                "database": db_status,
                "bootstrap": "unhealthy",
            },
        )

    return {
        "status": "ready",
        "service": "zolexora-fleetcores-api",
        "database": db_status,
    }
