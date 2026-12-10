import uuid
from typing import Optional

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import CurrentUserContext, require_any_permission
from app.db.session import get_db
from app.modules.operations.vehicle_driver_assignments import service
from app.modules.operations.vehicle_driver_assignments.schemas import (
    VehicleDriverAssignCreate,
    VehicleDriverAssignUpdate,
    VehicleDriverAssignmentResponse,
    VehicleDriverEndRequest,
)

router = APIRouter(
    prefix="/api/v1/operations/vehicle-driver-assignments",
    tags=["Vehicle-Driver Assignments"],
)


@router.get("", response_model=list[VehicleDriverAssignmentResponse])
async def list_vehicle_driver_assignments(
    active_only: Optional[bool] = None,
    vehicle_id: Optional[uuid.UUID] = None,
    driver_id: Optional[uuid.UUID] = None,
    limit: int = Query(200, ge=1, le=1000),
    ctx: CurrentUserContext = Depends(
        require_any_permission(
            "operations.vehicle_driver_assignments.view",
            "operations.dispatch.view",
            "operations.duties.view",
            "fleet.vehicles.view",
            "fleet.drivers.view",
        )
    ),
    db: AsyncSession = Depends(get_db),
):
    return await service.list_assignments(
        db,
        ctx.organisation_id,
        active_only=active_only,
        vehicle_id=vehicle_id,
        driver_id=driver_id,
        limit=limit,
    )


@router.post(
    "",
    response_model=VehicleDriverAssignmentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_vehicle_driver_assignment(
    req: VehicleDriverAssignCreate,
    ctx: CurrentUserContext = Depends(
        require_any_permission(
            "operations.vehicle_driver_assignments.assign",
            "operations.dispatch.assign",
            "operations.duties.assign",
            "operations.duties.edit",
            "fleet.vehicles.edit",
            "fleet.drivers.edit",
        )
    ),
    db: AsyncSession = Depends(get_db),
):
    return await service.create_assignment(db, ctx.organisation_id, ctx.user_id, req)


@router.patch("/{assignment_id}", response_model=VehicleDriverAssignmentResponse)
async def update_vehicle_driver_assignment(
    assignment_id: uuid.UUID,
    req: VehicleDriverAssignUpdate,
    ctx: CurrentUserContext = Depends(
        require_any_permission(
            "operations.vehicle_driver_assignments.assign",
            "operations.dispatch.assign",
            "operations.duties.assign",
            "operations.duties.edit",
            "fleet.vehicles.edit",
            "fleet.drivers.edit",
        )
    ),
    db: AsyncSession = Depends(get_db),
):
    return await service.update_assignment(db, ctx.organisation_id, assignment_id, req)


@router.post("/{assignment_id}/end", response_model=VehicleDriverAssignmentResponse)
async def end_vehicle_driver_assignment(
    assignment_id: uuid.UUID,
    req: VehicleDriverEndRequest = VehicleDriverEndRequest(),
    ctx: CurrentUserContext = Depends(
        require_any_permission(
            "operations.vehicle_driver_assignments.assign",
            "operations.dispatch.assign",
            "operations.duties.assign",
            "operations.duties.edit",
            "fleet.vehicles.edit",
            "fleet.drivers.edit",
        )
    ),
    db: AsyncSession = Depends(get_db),
):
    return await service.end_assignment(db, ctx.organisation_id, assignment_id, req)


@router.delete("/{assignment_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_vehicle_driver_assignment(
    assignment_id: uuid.UUID,
    ctx: CurrentUserContext = Depends(
        require_any_permission(
            "operations.vehicle_driver_assignments.assign",
            "operations.dispatch.assign",
            "operations.duties.assign",
            "operations.duties.edit",
            "fleet.vehicles.edit",
            "fleet.drivers.edit",
        )
    ),
    db: AsyncSession = Depends(get_db),
):
    await service.delete_assignment(db, ctx.organisation_id, assignment_id)
