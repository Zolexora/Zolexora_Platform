import asyncio
import logging
from fastapi import APIRouter, Depends, HTTPException, Response
from ..auth import require_platform_admin
from .. import clients
from ..connections import get_connection
from ..schemas.storage import PresignedUrlRequest, PresignedUrlResponse
from ..rbac import STORAGE_READ, STORAGE_WRITE, assert_permission

router = APIRouter(prefix="/api/storage", tags=["Storage"])
logger = logging.getLogger("admincore.storage")


@router.post("/presigned-url", response_model=PresignedUrlResponse)
async def get_presigned_url(
    request: PresignedUrlRequest,
    response: Response,
    admin: dict = Depends(require_platform_admin),
) -> PresignedUrlResponse:
    """Pre-signed URL for a file in an R2 connection's bucket."""
    assert_permission(admin, STORAGE_WRITE if request.operation == "put_object" else STORAGE_READ)
    response.headers["Cache-Control"] = "private, no-store"
    conn = await get_connection(request.connection_id)
    if conn is None or conn.provider != "r2":
        raise HTTPException(404, "R2 connection not found")
    if conn.status != "ACTIVE":
        raise HTTPException(409, "Connection is draining")
    if conn.error:
        raise HTTPException(409, conn.error)
    bucket = conn.config["bucket"]
    try:
        url = await asyncio.to_thread(
            clients.r2_client(conn).generate_presigned_url,
            ClientMethod=request.operation,
            Params={"Bucket": bucket, "Key": request.file_key},
            ExpiresIn=request.expiry_seconds,
        )
    except Exception as exc:
        logger.warning("R2 URL signing failed connection_id=%s error_type=%s", conn.id, type(exc).__name__)
        raise HTTPException(502, "R2 could not sign the URL")
    return PresignedUrlResponse(url=url, bucket=bucket, file_key=request.file_key, expires_in_seconds=request.expiry_seconds)
