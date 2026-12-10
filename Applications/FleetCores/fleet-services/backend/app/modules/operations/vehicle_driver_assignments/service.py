import datetime
import uuid
from typing import Optional

from fastapi import HTTPException, status
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.fleet.drivers.models import Driver
from app.modules.fleet.vehicles.models import Vehicle
from app.modules.operations.access_scope import (
    ensure_vehicle_access,
    resolve_operational_scope,
    vehicle_scope_clause,
)
from app.modules.operations.vehicle_driver_assignments.models import VehicleDriverAssignment
from app.modules.operations.vehicle_driver_assignments.schemas import (
    VehicleDriverAssignCreate,
    VehicleDriverAssignUpdate,
    VehicleDriverAssignmentResponse,
    VehicleDriverEndRequest,
)


def _normalize_ts(ts: Optional[datetime.datetime]) -> Optional[datetime.datetime]:
    if ts is None:
        return None
    if ts.tzinfo is None:
        return ts.replace(tzinfo=datetime.timezone.utc)
    return ts


async def _ensure_vehicle(db: AsyncSession, org_id: uuid.UUID, vehicle_id: uuid.UUID) -> Vehicle:
    vehicle = (
        await db.execute(
            select(Vehicle).where(Vehicle.id == vehicle_id, Vehicle.organisation_id == org_id)
        )
    ).scalars().first()
    if not vehicle:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vehicle not found")
    return vehicle


async def _ensure_driver(db: AsyncSession, org_id: uuid.UUID, driver_id: uuid.UUID) -> Driver:
    driver = (
        await db.execute(
            select(Driver).where(Driver.id == driver_id, Driver.organisation_id == org_id)
        )
    ).scalars().first()
    if not driver:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Driver not found")
    return driver


async def _enrich_assignments(
    db: AsyncSession,
    org_id: uuid.UUID,
    rows: list[VehicleDriverAssignment],
) -> list[VehicleDriverAssignmentResponse]:
    if not rows:
        return []
    vehicle_ids = {r.vehicle_id for r in rows}
    driver_ids = {r.driver_id for r in rows}

    vehicles = {
        v.id: v
        for v in (
            await db.execute(
                select(Vehicle).where(Vehicle.organisation_id == org_id, Vehicle.id.in_(vehicle_ids))
            )
        )
        .scalars()
        .all()
    }
    drivers = {
        d.id: d
        for d in (
            await db.execute(
                select(Driver).where(Driver.organisation_id == org_id, Driver.id.in_(driver_ids))
            )
        )
        .scalars()
        .all()
    }

    enriched: list[VehicleDriverAssignmentResponse] = []
    for row in rows:
        v = vehicles.get(row.vehicle_id)
        d = drivers.get(row.driver_id)
        v_type = None
        if v:
            v_type = v.custom_vehicle_type or (
                v.vehicle_type.value if hasattr(v.vehicle_type, "value") else str(v.vehicle_type)
            )
        enriched.append(
            VehicleDriverAssignmentResponse(
                id=row.id,
                organisation_id=row.organisation_id,
                vehicle_id=row.vehicle_id,
                driver_id=row.driver_id,
                assigned_at=row.assigned_at,
                unassigned_at=row.unassigned_at,
                assigned_by_user_id=row.assigned_by_user_id,
                notes=row.notes,
                is_active=row.unassigned_at is None,
                vehicle_registration=v.registration_number if v else None,
                vehicle_type=v_type,
                driver_name=d.full_name if d else None,
                driver_phone=d.phone if d else None,
                driver_zolexora_id=d.zolexora_id if d else None,
                created_at=row.created_at,
                updated_at=row.updated_at,
            )
        )
    return enriched


async def list_assignments(
    db: AsyncSession,
    org_id: uuid.UUID,
    *,
    active_only: Optional[bool] = None,
    vehicle_id: Optional[uuid.UUID] = None,
    driver_id: Optional[uuid.UUID] = None,
    limit: int = 200,
    caller_ctx: Optional[object] = None,
) -> list[VehicleDriverAssignmentResponse]:
    stmt = select(VehicleDriverAssignment).where(VehicleDriverAssignment.organisation_id == org_id)
    if caller_ctx is not None:
        scope = await resolve_operational_scope(caller_ctx, db)
        v_clause = vehicle_scope_clause(scope, org_id)
        if v_clause is not None:
            scoped_vehicles = select(Vehicle.id).where(Vehicle.organisation_id == org_id, v_clause)
            if scope.driver_id is not None:
                stmt = stmt.where(
                    or_(
                        VehicleDriverAssignment.vehicle_id.in_(scoped_vehicles),
                        VehicleDriverAssignment.driver_id == scope.driver_id,
                    )
                )
            else:
                stmt = stmt.where(VehicleDriverAssignment.vehicle_id.in_(scoped_vehicles))
    if active_only is True:
        stmt = stmt.where(VehicleDriverAssignment.unassigned_at.is_(None))
    elif active_only is False:
        stmt = stmt.where(VehicleDriverAssignment.unassigned_at.is_not(None))
    if vehicle_id is not None:
        stmt = stmt.where(VehicleDriverAssignment.vehicle_id == vehicle_id)
    if driver_id is not None:
        stmt = stmt.where(VehicleDriverAssignment.driver_id == driver_id)
    stmt = stmt.order_by(
        VehicleDriverAssignment.unassigned_at.is_not(None),
        VehicleDriverAssignment.assigned_at.desc(),
    ).limit(limit)
    rows = list((await db.execute(stmt)).scalars().all())
    return await _enrich_assignments(db, org_id, rows)


async def resolve_driver_for_vehicle(
    db: AsyncSession,
    org_id: uuid.UUID,
    vehicle_id: uuid.UUID,
    *,
    at_time: Optional[datetime.datetime] = None,
) -> Optional[VehicleDriverAssignment]:
    """Resolves the assigned driver for a vehicle at `at_time`, falling back to its active pairing."""
    target_ts = _normalize_ts(at_time)
    if target_ts is not None:
        timed = (
            await db.execute(
                select(VehicleDriverAssignment)
                .where(
                    VehicleDriverAssignment.organisation_id == org_id,
                    VehicleDriverAssignment.vehicle_id == vehicle_id,
                    VehicleDriverAssignment.assigned_at <= target_ts,
                    or_(
                        VehicleDriverAssignment.unassigned_at.is_(None),
                        VehicleDriverAssignment.unassigned_at >= target_ts,
                    ),
                )
                .order_by(
                    VehicleDriverAssignment.unassigned_at.is_not(None),
                    VehicleDriverAssignment.assigned_at.desc(),
                )
                .limit(1)
            )
        ).scalars().first()
        if timed:
            return timed

    return (
        await db.execute(
            select(VehicleDriverAssignment)
            .where(
                VehicleDriverAssignment.organisation_id == org_id,
                VehicleDriverAssignment.vehicle_id == vehicle_id,
                VehicleDriverAssignment.unassigned_at.is_(None),
            )
            .order_by(VehicleDriverAssignment.assigned_at.desc())
            .limit(1)
        )
    ).scalars().first()


async def create_assignment(
    db: AsyncSession,
    org_id: uuid.UUID,
    actor_id: Optional[uuid.UUID],
    req: VehicleDriverAssignCreate,
    *,
    caller_ctx: Optional[object] = None,
) -> VehicleDriverAssignmentResponse:
    vehicle = await _ensure_vehicle(db, org_id, req.vehicle_id)
    if caller_ctx is not None:
        await ensure_vehicle_access(caller_ctx, db, vehicle)
    await _ensure_driver(db, org_id, req.driver_id)

    assigned_at = _normalize_ts(req.assigned_at) or datetime.datetime.now(datetime.timezone.utc)
    unassigned_at = _normalize_ts(req.unassigned_at)
    if unassigned_at is not None and unassigned_at < assigned_at:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unassigned timestamp cannot be earlier than Assigned timestamp.",
        )

    if unassigned_at is None:
        active_conflicts = (
            await db.execute(
                select(VehicleDriverAssignment).where(
                    VehicleDriverAssignment.organisation_id == org_id,
                    VehicleDriverAssignment.unassigned_at.is_(None),
                    or_(
                        VehicleDriverAssignment.vehicle_id == req.vehicle_id,
                        VehicleDriverAssignment.driver_id == req.driver_id,
                    ),
                )
            )
        ).scalars().all()
        for existing in active_conflicts:
            if existing.vehicle_id == req.vehicle_id and existing.driver_id == req.driver_id:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="This driver is already actively assigned to this vehicle.",
                )
            existing_start = _normalize_ts(existing.assigned_at)
            if existing_start and assigned_at < existing_start:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Handover timestamp cannot be earlier than the current active assignment start time.",
                )
            existing.unassigned_at = assigned_at

    row = VehicleDriverAssignment(
        organisation_id=org_id,
        vehicle_id=req.vehicle_id,
        driver_id=req.driver_id,
        assigned_at=assigned_at,
        unassigned_at=unassigned_at,
        assigned_by_user_id=actor_id,
        notes=req.notes.strip() if req.notes else None,
    )
    db.add(row)
    await db.flush()
    await db.commit()
    await db.refresh(row)
    return (await _enrich_assignments(db, org_id, [row]))[0]


async def update_assignment(
    db: AsyncSession,
    org_id: uuid.UUID,
    assignment_id: uuid.UUID,
    req: VehicleDriverAssignUpdate,
    *,
    caller_ctx: Optional[object] = None,
) -> VehicleDriverAssignmentResponse:
    row = (
        await db.execute(
            select(VehicleDriverAssignment).where(
                VehicleDriverAssignment.id == assignment_id,
                VehicleDriverAssignment.organisation_id == org_id,
            )
        )
    ).scalars().first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")

    if caller_ctx is not None:
        current_vehicle = await _ensure_vehicle(db, org_id, row.vehicle_id)
        scope = await ensure_vehicle_access(caller_ctx, db, current_vehicle)
    else:
        scope = None

    fields_set = req.model_fields_set
    new_vehicle_id = req.vehicle_id if "vehicle_id" in fields_set and req.vehicle_id else row.vehicle_id
    new_driver_id = req.driver_id if "driver_id" in fields_set and req.driver_id else row.driver_id

    if "vehicle_id" in fields_set and req.vehicle_id:
        next_vehicle = await _ensure_vehicle(db, org_id, req.vehicle_id)
        if caller_ctx is not None:
            await ensure_vehicle_access(caller_ctx, db, next_vehicle, scope=scope)
    if "driver_id" in fields_set and req.driver_id:
        await _ensure_driver(db, org_id, req.driver_id)

    new_assigned_at = (
        _normalize_ts(req.assigned_at)
        if "assigned_at" in fields_set and req.assigned_at is not None
        else _normalize_ts(row.assigned_at)
    )
    new_unassigned_at = (
        _normalize_ts(req.unassigned_at)
        if "unassigned_at" in fields_set
        else _normalize_ts(row.unassigned_at)
    )

    if new_unassigned_at is not None and new_assigned_at is not None and new_unassigned_at < new_assigned_at:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unassigned timestamp cannot be earlier than Assigned timestamp.",
        )

    if new_unassigned_at is None:
        conflict = (
            await db.execute(
                select(VehicleDriverAssignment).where(
                    and_(
                        VehicleDriverAssignment.organisation_id == org_id,
                        VehicleDriverAssignment.id != assignment_id,
                        VehicleDriverAssignment.unassigned_at.is_(None),
                        or_(
                            VehicleDriverAssignment.vehicle_id == new_vehicle_id,
                            VehicleDriverAssignment.driver_id == new_driver_id,
                        ),
                    )
                )
            )
        ).scalars().first()
        if conflict:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Another active assignment already exists for this vehicle or driver. End it first or set an Unassigned At timestamp.",
            )

    row.vehicle_id = new_vehicle_id
    row.driver_id = new_driver_id
    if new_assigned_at is not None:
        row.assigned_at = new_assigned_at
    row.unassigned_at = new_unassigned_at
    if "notes" in fields_set:
        row.notes = req.notes.strip() if req.notes else None

    await db.commit()
    await db.refresh(row)
    return (await _enrich_assignments(db, org_id, [row]))[0]


async def end_assignment(
    db: AsyncSession,
    org_id: uuid.UUID,
    assignment_id: uuid.UUID,
    req: VehicleDriverEndRequest,
    *,
    caller_ctx: Optional[object] = None,
) -> VehicleDriverAssignmentResponse:
    row = (
        await db.execute(
            select(VehicleDriverAssignment).where(
                VehicleDriverAssignment.id == assignment_id,
                VehicleDriverAssignment.organisation_id == org_id,
            )
        )
    ).scalars().first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")
    if caller_ctx is not None:
        current_vehicle = await _ensure_vehicle(db, org_id, row.vehicle_id)
        await ensure_vehicle_access(caller_ctx, db, current_vehicle)

    end_ts = _normalize_ts(req.unassigned_at) or datetime.datetime.now(datetime.timezone.utc)
    start_ts = _normalize_ts(row.assigned_at)
    if start_ts and end_ts < start_ts:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unassigned timestamp cannot be earlier than Assigned timestamp.",
        )
    row.unassigned_at = end_ts
    if req.notes is not None:
        row.notes = req.notes.strip() if req.notes else None

    await db.commit()
    await db.refresh(row)
    return (await _enrich_assignments(db, org_id, [row]))[0]


async def delete_assignment(
    db: AsyncSession,
    org_id: uuid.UUID,
    assignment_id: uuid.UUID,
    *,
    caller_ctx: Optional[object] = None,
) -> None:
    row = (
        await db.execute(
            select(VehicleDriverAssignment).where(
                VehicleDriverAssignment.id == assignment_id,
                VehicleDriverAssignment.organisation_id == org_id,
            )
        )
    ).scalars().first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment not found")
    if caller_ctx is not None:
        current_vehicle = await _ensure_vehicle(db, org_id, row.vehicle_id)
        await ensure_vehicle_access(caller_ctx, db, current_vehicle)
    await db.delete(row)
    await db.commit()
