import uuid
from typing import Optional
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import (
    get_tenant_context,
    OrgContext,
    require_org_permission,
    require_org_any_permission,
)
from app.core.tenant import TenantContext
from app.db.session import get_db
from app.core.storage import MAX_UPLOAD_BYTES
from app.modules.fleet.vehicles.schemas import (
    VehicleBulkCreateRequest,
    VehicleBulkResult,
    VehicleBulkUpdateRequest,
    VehicleCreate,
    VehicleResponse,
    VehicleUpdate,
    VehicleBodyType,
    VehicleOperationalStatus,
    VehicleOwnershipType,
)
from app.modules.fleet.vehicles import service
from app.modules.operations.access_scope import caller_has_any_permission

router = APIRouter(prefix="/api/v1/vehicles", tags=["Vehicles"])


@router.post("/bulk", response_model=VehicleBulkResult, status_code=status.HTTP_200_OK)
async def bulk_create_vehicles_route(
    req: VehicleBulkCreateRequest,
    ctx: OrgContext = Depends(require_org_permission("fleet.vehicles.create")),
):
    return await service.bulk_create_vehicles(
        org_id=ctx.organisation_id,
        actor_id=ctx.user_id,
        items=req.vehicles,
        db=ctx.db,
        caller_ctx=ctx,
    )


@router.post("/bulk-update", response_model=VehicleBulkResult, status_code=status.HTTP_200_OK)
async def bulk_update_vehicles_route(
    req: VehicleBulkUpdateRequest,
    ctx: OrgContext = Depends(require_org_permission("fleet.vehicles.edit")),
):
    if req.create_missing and not (
        ctx.is_commander or ctx.role_code == "owner" or caller_has_any_permission(ctx, "fleet.vehicles.create")
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Insufficient permissions: 'fleet.vehicles.create' required to create missing vehicles",
        )
    return await service.bulk_update_vehicles(
        org_id=ctx.organisation_id,
        actor_id=ctx.user_id,
        items=req.vehicles,
        db=ctx.db,
        create_missing=req.create_missing,
        caller_ctx=ctx,
    )


@router.post("", response_model=VehicleResponse, status_code=status.HTTP_201_CREATED)
async def create_vehicle(
    req: VehicleCreate,
    ctx: OrgContext = Depends(require_org_permission("fleet.vehicles.create")),
):
    return await service.create_vehicle(
        org_id=ctx.organisation_id,
        actor_id=ctx.user_id,
        req=req,
        db=ctx.db,
        caller_ctx=ctx,
    )


@router.get("", response_model=list[VehicleResponse])
async def list_vehicles(
    status: Optional[VehicleOperationalStatus] = None,
    vehicle_type: Optional[VehicleBodyType] = None,
    ownership_type: Optional[VehicleOwnershipType] = None,
    operating_unit_id: Optional[uuid.UUID] = None,
    search: Optional[str] = Query(None, min_length=1, max_length=100),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=1000),
    ctx: OrgContext = Depends(require_org_any_permission("fleet.vehicles.view", "operations.dispatch.view", "operations.dispatch.assign", "operations.bookings.create", "operations.bookings.edit", "operations.duties.create", "operations.duties.edit", "operations.vehicle_driver_assignments.view", "operations.vehicle_driver_assignments.assign", "compliance.view")),
):
    return await service.list_vehicles(
        org_id=ctx.organisation_id,
        db=ctx.db,
        status_filter=status,
        vehicle_type=vehicle_type,
        ownership_type=ownership_type,
        operating_unit_id=operating_unit_id,
        search=search,
        skip=skip,
        limit=limit,
        caller_ctx=ctx,
    )


@router.get("/{vehicle_id}", response_model=VehicleResponse)
async def get_vehicle(
    vehicle_id: uuid.UUID,
    ctx: OrgContext = Depends(require_org_any_permission("fleet.vehicles.view", "operations.dispatch.view", "operations.dispatch.assign", "operations.bookings.create", "operations.bookings.edit", "operations.duties.create", "operations.duties.edit", "operations.vehicle_driver_assignments.view", "operations.vehicle_driver_assignments.assign", "compliance.view")),
):
    return await service.get_vehicle(
        org_id=ctx.organisation_id,
        vehicle_id=vehicle_id,
        db=ctx.db,
        caller_ctx=ctx,
    )


@router.patch("/{vehicle_id}", response_model=VehicleResponse)
async def update_vehicle(
    vehicle_id: uuid.UUID,
    req: VehicleUpdate,
    ctx: OrgContext = Depends(require_org_any_permission("fleet.vehicles.edit", "compliance.verify")),
):
    return await service.update_vehicle(
        org_id=ctx.organisation_id,
        vehicle_id=vehicle_id,
        actor_id=ctx.user_id,
        req=req,
        db=ctx.db,
        caller_ctx=ctx,
    )


@router.delete("/{vehicle_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_vehicle(
    vehicle_id: uuid.UUID,
    ctx: OrgContext = Depends(require_org_permission("fleet.vehicles.edit")),
):
    await service.delete_vehicle(
        org_id=ctx.organisation_id,
        vehicle_id=vehicle_id,
        actor_id=ctx.user_id,
        db=ctx.db,
        caller_ctx=ctx,
    )


@router.post("/{vehicle_id}/documents")
async def upload_document(
    vehicle_id: uuid.UUID,
    doc_type: str = Form(..., description="e.g. rc, insurance, fitness, permit, puc"),
    file: UploadFile = File(...),
    ctx: OrgContext = Depends(require_org_any_permission("fleet.vehicles.edit", "compliance.verify")),
    tenant_ctx: TenantContext = Depends(get_tenant_context),
):
    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Document exceeds the 10 MB limit")
    url = await service.upload_vehicle_doc(
        org_id=ctx.organisation_id,
        vehicle_id=vehicle_id,
        doc_type=doc_type,
        file_name=file.filename or "document.pdf",
        file_bytes=content,
        content_type=file.content_type or "application/pdf",
        db=ctx.db,
        tenant_ctx=tenant_ctx,
        caller_ctx=ctx,
    )
    return {"doc_type": doc_type, "document_url": url}
