import uuid
from typing import List, Optional
from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession
from app.db.session import get_db
from app.auth.dependencies import OrgContext, get_org_context, get_tenant_context, require_any_permission
from app.core.tenant import TenantContext
from app.modules.operations.operating_units.schemas import (
    OperatingUnitCreate, OperatingUnitUpdate, OperatingUnitResponse,
    OperatingUnitLocationCreate, OperatingUnitLocationUpdate, OperatingUnitLocationResponse,
    OperatingUnitMemberAdd, OperatingUnitMemberResponse,
)
from app.modules.operations.operating_units.service import OperatingUnitService

router = APIRouter(prefix="/api/v1/operations/operating-units", tags=["Operating Units"])

def get_ou_service(
    db: AsyncSession = Depends(get_db),
    tenant: TenantContext = Depends(get_tenant_context)
) -> OperatingUnitService:
    return OperatingUnitService(db, tenant)

@router.get(
    "",
    response_model=List[OperatingUnitResponse],
    dependencies=[
        Depends(
            require_any_permission(
                "crm.operating_units.view",
                "org:profile:edit",
                "org:security:manage",
                "operations.services.view",
                "operations.services.create",
                "operations.services.edit",
                "operations.bookings.view",
                "operations.bookings.create",
                "operations.bookings.edit",
                "operations.duties.view",
                "operations.duties.create",
                "operations.duties.edit",
                "operations.dispatch.view",
                "fleet.vehicles.view",
                "fleet.vehicles.view_all",
                "fleet.vehicles.create",
                "fleet.vehicles.edit",
                "fleet.vehicles.transfer_request",
                "fleet.vehicles.transfer_approve",
            )
        )
    ],
)
async def list_operating_units(
    parent_operating_unit_id: Optional[uuid.UUID] = Query(default=None),
    service: OperatingUnitService = Depends(get_ou_service),
    ctx: OrgContext = Depends(get_org_context),
):
    from app.modules.operations.access_scope import resolve_operational_scope

    units = await service.list_operating_units(parent_operating_unit_id=parent_operating_unit_id)
    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        return [ou for ou in units if scope.allows_operating_unit(ou.id)]
    return units

@router.post("", response_model=OperatingUnitResponse, status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_any_permission("crm.operating_units.create", "crm.operating_units.edit", "org:profile:edit"))])
async def create_operating_unit(
    data: OperatingUnitCreate,
    service: OperatingUnitService = Depends(get_ou_service),
    ctx: OrgContext = Depends(get_org_context),
):
    from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope

    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, data.parent_operating_unit_id)
    return await service.create_operating_unit(data)

@router.get(
    "/members",
    response_model=List[OperatingUnitMemberResponse],
    dependencies=[
        Depends(
            require_any_permission(
                "crm.operating_units.view",
                "org:profile:edit",
                "org:security:manage",
            )
        )
    ],
)
async def list_all_ou_members(
    operating_unit_id: Optional[uuid.UUID] = Query(default=None),
    service: OperatingUnitService = Depends(get_ou_service),
    ctx: OrgContext = Depends(get_org_context),
):
    from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope

    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted and operating_unit_id is not None:
        await ensure_operating_unit_access(scope, operating_unit_id)
    members = await service.list_members(operating_unit_id=operating_unit_id)
    if scope.is_ou_restricted:
        return [m for m in members if scope.allows_operating_unit(m.operating_unit_id)]
    return members

@router.get("/{ou_id}", response_model=OperatingUnitResponse, dependencies=[Depends(require_any_permission("crm.operating_units.view", "org:profile:edit", "org:security:manage"))])
async def get_operating_unit(
    ou_id: uuid.UUID,
    service: OperatingUnitService = Depends(get_ou_service),
    ctx: OrgContext = Depends(get_org_context),
):
    from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope

    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, ou_id)
    return await service.get_operating_unit(ou_id)

@router.patch("/{ou_id}", response_model=OperatingUnitResponse, dependencies=[Depends(require_any_permission("crm.operating_units.edit", "org:profile:edit"))])
async def update_operating_unit(
    ou_id: uuid.UUID,
    data: OperatingUnitUpdate,
    service: OperatingUnitService = Depends(get_ou_service),
    ctx: OrgContext = Depends(get_org_context),
):
    from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope

    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, ou_id)
        if data.parent_operating_unit_id is not None:
            await ensure_operating_unit_access(scope, data.parent_operating_unit_id)
    return await service.update_operating_unit(ou_id, data)

@router.get("/{ou_id}/locations", response_model=List[OperatingUnitLocationResponse], dependencies=[Depends(require_any_permission("crm.operating_units.view", "org:profile:edit", "org:security:manage"))])
async def list_ou_locations(
    ou_id: uuid.UUID,
    service: OperatingUnitService = Depends(get_ou_service),
    ctx: OrgContext = Depends(get_org_context),
):
    from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope

    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, ou_id)
    return await service.list_locations(ou_id)

@router.post("/{ou_id}/locations", response_model=OperatingUnitLocationResponse, status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_any_permission("crm.operating_units.create", "crm.operating_units.edit", "org:profile:edit"))])
async def create_ou_location(
    ou_id: uuid.UUID,
    data: OperatingUnitLocationCreate,
    service: OperatingUnitService = Depends(get_ou_service),
    ctx: OrgContext = Depends(get_org_context),
):
    from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope

    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, ou_id)
    return await service.create_location(ou_id, data)

@router.patch("/{ou_id}/locations/{location_id}", response_model=OperatingUnitLocationResponse, dependencies=[Depends(require_any_permission("crm.operating_units.edit", "org:profile:edit"))])
async def update_ou_location(
    ou_id: uuid.UUID,
    location_id: uuid.UUID,
    data: OperatingUnitLocationUpdate,
    service: OperatingUnitService = Depends(get_ou_service),
    ctx: OrgContext = Depends(get_org_context),
):
    from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope

    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, ou_id)
    return await service.update_location(ou_id, location_id, data)

@router.get(
    "/{ou_id}/members",
    response_model=List[OperatingUnitMemberResponse],
    dependencies=[
        Depends(
            require_any_permission(
                "crm.operating_units.view",
                "org:profile:edit",
                "org:security:manage",
            )
        )
    ],
)
async def list_ou_members(
    ou_id: uuid.UUID,
    service: OperatingUnitService = Depends(get_ou_service),
    ctx: OrgContext = Depends(get_org_context),
):
    from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope

    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, ou_id)
    return await service.list_members(operating_unit_id=ou_id)

@router.post(
    "/{ou_id}/members",
    response_model=OperatingUnitMemberResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[
        Depends(
            require_any_permission(
                "crm.operating_units.create",
                "crm.operating_units.edit",
                "org:profile:edit",
                "org:security:manage",
            )
        )
    ],
)
async def add_ou_member(
    ou_id: uuid.UUID,
    data: OperatingUnitMemberAdd,
    service: OperatingUnitService = Depends(get_ou_service),
    ctx: OrgContext = Depends(get_org_context),
):
    from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope

    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, ou_id)
    return await service.add_member(ou_id, data)

@router.delete(
    "/{ou_id}/members/{member_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[
        Depends(
            require_any_permission(
                "crm.operating_units.edit",
                "org:profile:edit",
                "org:security:manage",
            )
        )
    ],
)
async def remove_ou_member(
    ou_id: uuid.UUID,
    member_id: uuid.UUID,
    service: OperatingUnitService = Depends(get_ou_service),
    ctx: OrgContext = Depends(get_org_context),
):
    from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope

    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, ou_id)
    await service.remove_member(ou_id, member_id)
