import uuid
from typing import Optional
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import (
    get_current_active_organisation,
    CurrentUserContext,
    require_any_permission,
)
from app.db.session import get_db
from app.core.storage import MAX_UPLOAD_BYTES
from app.modules.fleet.drivers.models import Driver, DriverStatus, DriverType
from app.modules.fleet.drivers.schemas import (
    DriverAuditHistoryEntry,
    DriverBulkCreateRequest,
    DriverBulkCreateResponse,
    DriverCreate,
    DriverResponse,
    DriverUpdate,
)
from app.modules.fleet.drivers import service
from app.modules.operations.access_scope import (
    driver_scope_clause,
    ensure_driver_access,
    resolve_operational_scope,
)

router = APIRouter(prefix="/api/v1/drivers", tags=["Drivers"])


async def find_driver_for_caller(
    db: AsyncSession,
    org_id: uuid.UUID,
    email: Optional[str],
    phone_number: Optional[str],
    zolexora_id: Optional[str] = None,
) -> Optional[Driver]:
    """Resolves the Driver record linked to a signed-in caller's Zolexora ID, email, or verified phone."""
    if zolexora_id:
        driver = (
            await db.execute(
                select(Driver)
                .where(
                    Driver.organisation_id == org_id,
                    func.lower(Driver.zolexora_id) == zolexora_id.strip().lower(),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if driver:
            return driver
    if email:
        driver = (
            await db.execute(
                select(Driver)
                .where(
                    Driver.organisation_id == org_id,
                    func.lower(Driver.email) == email.lower(),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if driver:
            return driver
    if phone_number:
        return (
            await db.execute(
                select(Driver)
                .where(
                    Driver.organisation_id == org_id,
                    Driver.phone == phone_number,
                )
                .limit(1)
            )
        ).scalar_one_or_none()
    return None


@router.post("", response_model=DriverResponse, status_code=status.HTTP_201_CREATED)
async def create_driver(
    req: DriverCreate,
    ctx: CurrentUserContext = Depends(require_any_permission("fleet.drivers.create", "identity.users.manage")),
    db: AsyncSession = Depends(get_db),
):
    return await service.create_driver(
        org_id=ctx.organisation_id,
        actor_id=ctx.user_id,
        req=req,
        db=db,
    )


@router.post("/bulk", response_model=DriverBulkCreateResponse, status_code=status.HTTP_201_CREATED)
async def bulk_create_drivers(
    req: DriverBulkCreateRequest,
    ctx: CurrentUserContext = Depends(require_any_permission("fleet.drivers.create", "identity.users.manage")),
    db: AsyncSession = Depends(get_db),
):
    return await service.bulk_create_drivers(
        org_id=ctx.organisation_id,
        actor_id=ctx.user_id,
        items=req.drivers,
        db=db,
    )


@router.get("", response_model=list[DriverResponse])
async def list_drivers(
    status: Optional[DriverStatus] = None,
    driver_type: Optional[DriverType] = None,
    search: Optional[str] = Query(None, min_length=1, max_length=100),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
    ctx: CurrentUserContext = Depends(require_any_permission("fleet.drivers.view", "operations.dispatch.view", "operations.dispatch.assign", "operations.bookings.create", "operations.bookings.edit", "operations.duties.create", "operations.duties.edit", "identity.users.manage", "compliance.view")),
    db: AsyncSession = Depends(get_db),
):
    scope = await resolve_operational_scope(ctx, db)
    scope_clause = driver_scope_clause(scope, ctx.organisation_id)
    return await service.list_drivers(
        org_id=ctx.organisation_id,
        db=db,
        status_filter=status,
        driver_type=driver_type,
        search=search,
        skip=skip,
        limit=limit,
        scope_clause=scope_clause,
    )


@router.get("/me", response_model=DriverResponse)
async def get_my_driver(
    ctx: CurrentUserContext = Depends(get_current_active_organisation),
    db: AsyncSession = Depends(get_db),
):
    """The driver record of the signed-in employee (matched on Zolexora ID, email, or verified phone)."""
    if not ctx.email and not ctx.phone_number and not ctx.zolexora_id:
        raise HTTPException(status_code=404, detail="Your account has no Zolexora ID, email, or phone to match a driver record")
    driver = await find_driver_for_caller(
        db,
        ctx.organisation_id,
        ctx.email,
        ctx.phone_number,
        ctx.zolexora_id,
    )
    if not driver:
        raise HTTPException(status_code=404, detail="No driver record in this organisation matches your account")
    return driver


@router.get("/{driver_id}/history", response_model=list[DriverAuditHistoryEntry])
async def get_driver_history(
    driver_id: uuid.UUID,
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=200),
    ctx: CurrentUserContext = Depends(require_any_permission("fleet.drivers.view", "identity.users.manage", "compliance.view")),
    db: AsyncSession = Depends(get_db),
):
    await service.get_driver(org_id=ctx.organisation_id, driver_id=driver_id, db=db)
    await ensure_driver_access(ctx, db, driver_id)
    return await service.list_driver_audit_history(
        org_id=ctx.organisation_id,
        driver_id=driver_id,
        db=db,
        skip=skip,
        limit=limit,
    )


@router.get("/{driver_id}", response_model=DriverResponse)
async def get_driver(
    driver_id: uuid.UUID,
    ctx: CurrentUserContext = Depends(require_any_permission("fleet.drivers.view", "operations.dispatch.view", "operations.dispatch.assign", "operations.bookings.create", "operations.bookings.edit", "operations.duties.create", "operations.duties.edit", "identity.users.manage", "compliance.view")),
    db: AsyncSession = Depends(get_db),
):
    res = await service.get_driver(
        org_id=ctx.organisation_id,
        driver_id=driver_id,
        db=db,
    )
    await ensure_driver_access(ctx, db, driver_id)
    return res


@router.patch("/{driver_id}", response_model=DriverResponse)
async def update_driver(
    driver_id: uuid.UUID,
    req: DriverUpdate,
    ctx: CurrentUserContext = Depends(require_any_permission("fleet.drivers.edit", "compliance.verify", "identity.users.manage")),
    db: AsyncSession = Depends(get_db),
):
    await ensure_driver_access(ctx, db, driver_id)
    return await service.update_driver(
        org_id=ctx.organisation_id,
        driver_id=driver_id,
        actor_id=ctx.user_id,
        req=req,
        db=db,
    )


@router.delete("/{driver_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_driver(
    driver_id: uuid.UUID,
    ctx: CurrentUserContext = Depends(require_any_permission("fleet.drivers.edit", "identity.users.manage")),
    db: AsyncSession = Depends(get_db),
):
    await ensure_driver_access(ctx, db, driver_id)
    await service.delete_driver(
        org_id=ctx.organisation_id,
        driver_id=driver_id,
        actor_id=ctx.user_id,
        db=db,
    )


@router.post("/{driver_id}/avatar")
async def upload_avatar(
    driver_id: uuid.UUID,
    file: UploadFile = File(...),
    ctx: CurrentUserContext = Depends(require_any_permission("fleet.drivers.edit", "compliance.verify", "identity.users.manage")),
    db: AsyncSession = Depends(get_db),
):
    await ensure_driver_access(ctx, db, driver_id)
    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Avatar exceeds the 10 MB limit")
    url = await service.upload_driver_avatar(
        org_id=ctx.organisation_id,
        driver_id=driver_id,
        actor_id=ctx.user_id,
        file_bytes=content,
        db=db,
    )
    return {"avatar_url": url}


@router.post("/{driver_id}/documents")
async def upload_document(
    driver_id: uuid.UUID,
    doc_type: str = Form(..., description="e.g. license, aadhaar, police_verification"),
    file: UploadFile = File(...),
    ctx: CurrentUserContext = Depends(require_any_permission("fleet.drivers.edit", "compliance.verify", "identity.users.manage")),
    db: AsyncSession = Depends(get_db),
):
    await ensure_driver_access(ctx, db, driver_id)
    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Document exceeds the 10 MB limit")
    url = await service.upload_driver_doc(
        org_id=ctx.organisation_id,
        driver_id=driver_id,
        actor_id=ctx.user_id,
        doc_type=doc_type,
        file_name=file.filename or "document.pdf",
        file_bytes=content,
        content_type=file.content_type or "application/pdf",
        db=db,
    )
    return {"doc_type": doc_type, "document_url": url}
