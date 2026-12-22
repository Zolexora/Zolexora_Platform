import datetime
import re
import uuid
from dataclasses import dataclass
from typing import Any, Optional

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.audit import record_audit
from app.core.time_engine import (
    DEFAULT_DUTY_DURATION,
    TimeWindow,
    assert_no_duty_conflicts,
    assert_no_pairing_overlaps,
    normalize_utc,
    parse_datetime,
    resolve_window,
    sql_interval_overlaps,
)
from app.core.websocket import ws_manager
from app.modules.fleet.drivers.models import Driver
from app.modules.fleet.vehicles.models import Vehicle
from app.modules.operations.access_scope import (
    ensure_vehicle_access,
    resolve_operational_scope,
    vehicle_scope_clause,
)
from app.modules.operations.duties.models import Duty
from app.modules.operations.duties.schemas import DutyStatus
from app.modules.operations.vehicle_driver_assignments.models import VehicleDriverAssignment
from app.modules.operations.vehicle_driver_assignments.schemas import (
    VehicleDriverAssignCreate,
    VehicleDriverAssignUpdate,
    VehicleDriverAssignmentResponse,
    VehicleDriverBulkError,
    VehicleDriverBulkItem,
    VehicleDriverBulkResult,
    VehicleDriverEndRequest,
)

def _normalize_ts(ts: Optional[datetime.datetime]) -> Optional[datetime.datetime]:
    return normalize_utc(ts)


def _parse_optional_bulk_ts(val: Any, label: str) -> Optional[datetime.datetime]:
    """Parses optional ISO or DD-MM-YYYY / DD/MM/YYYY datetime strings into UTC."""
    return parse_datetime(val, label=label)


def _norm_reg(val: Optional[str]) -> str:
    return re.sub(r"[\s-]+", "", (val or "").strip()).upper()


def _digits_only(val: Optional[str]) -> str:
    return re.sub(r"\D+", "", val or "")


_MAX_TIME = datetime.datetime.max.replace(tzinfo=datetime.timezone.utc)


@dataclass(slots=True)
class _IntervalNode:
    row: VehicleDriverAssignment
    start: datetime.datetime
    end: datetime.datetime
    key: tuple[datetime.datetime, int]
    priority: int
    max_end: datetime.datetime
    left: Optional["_IntervalNode"] = None
    right: Optional["_IntervalNode"] = None


class _AssignmentIntervalIndex:
    """Treap interval index: expected O(log n) insert and overlap lookup."""

    def __init__(self) -> None:
        self.root: Optional[_IntervalNode] = None

    @staticmethod
    def _refresh(node: _IntervalNode) -> None:
        node.max_end = max(
            node.end,
            node.left.max_end if node.left else node.end,
            node.right.max_end if node.right else node.end,
        )

    @classmethod
    def _rotate_right(cls, node: _IntervalNode) -> _IntervalNode:
        root = node.left
        assert root is not None
        node.left = root.right
        root.right = node
        cls._refresh(node)
        cls._refresh(root)
        return root

    @classmethod
    def _rotate_left(cls, node: _IntervalNode) -> _IntervalNode:
        root = node.right
        assert root is not None
        node.right = root.left
        root.left = node
        cls._refresh(node)
        cls._refresh(root)
        return root

    @classmethod
    def _insert(cls, root: Optional[_IntervalNode], node: _IntervalNode) -> _IntervalNode:
        if root is None:
            return node
        if node.key < root.key:
            root.left = cls._insert(root.left, node)
            if root.left.priority < root.priority:
                root = cls._rotate_right(root)
        else:
            root.right = cls._insert(root.right, node)
            if root.right.priority < root.priority:
                root = cls._rotate_left(root)
        cls._refresh(root)
        return root

    def add(self, row: VehicleDriverAssignment) -> None:
        start = normalize_utc(row.assigned_at)
        if start is None:
            return
        end = normalize_utc(row.unassigned_at) or _MAX_TIME
        row_id = getattr(row, "id", None)
        tie_breaker = row_id.int if isinstance(row_id, uuid.UUID) else id(row)
        node = _IntervalNode(row, start, end, (start, tie_breaker), uuid.uuid4().int, end)
        self.root = self._insert(self.root, node)

    @classmethod
    def _set_end(
        cls,
        root: Optional[_IntervalNode],
        key: tuple[datetime.datetime, int],
        end: datetime.datetime,
    ) -> Optional[_IntervalNode]:
        if root is None:
            return None
        if key < root.key:
            root.left = cls._set_end(root.left, key, end)
        elif key > root.key:
            root.right = cls._set_end(root.right, key, end)
        else:
            root.end = end
        cls._refresh(root)
        return root

    def close(self, row: VehicleDriverAssignment, end: datetime.datetime) -> None:
        start = normalize_utc(row.assigned_at)
        row_id = getattr(row, "id", None)
        if start is None:
            return
        tie_breaker = row_id.int if isinstance(row_id, uuid.UUID) else id(row)
        self.root = self._set_end(self.root, (start, tie_breaker), normalize_utc(end) or end)

    def find_overlap(
        self,
        start: datetime.datetime,
        end: Optional[datetime.datetime],
        excluded_ids: set[uuid.UUID],
    ) -> Optional[VehicleDriverAssignment]:
        start = normalize_utc(start) or start
        end = normalize_utc(end) or _MAX_TIME

        def search(node: Optional[_IntervalNode]) -> Optional[VehicleDriverAssignment]:
            if node is None or node.max_end <= start:
                return None
            found = search(node.left)
            if found is not None:
                return found
            if node.start < end and node.end > start:
                row_id = getattr(node.row, "id", None)
                if row_id not in excluded_ids:
                    return node.row
            if node.start >= end:
                return None
            return search(node.right)

        return search(self.root)


def _assert_no_indexed_pairing_overlap(
    by_vehicle: dict[uuid.UUID, _AssignmentIntervalIndex],
    by_driver: dict[uuid.UUID, _AssignmentIntervalIndex],
    vehicle_id: uuid.UUID,
    driver_id: uuid.UUID,
    window: TimeWindow,
    excluded_ids: set[uuid.UUID],
) -> None:
    existing = by_vehicle.get(vehicle_id, _AssignmentIntervalIndex()).find_overlap(
        window.start, window.end, excluded_ids
    )
    if existing is not None:
        existing_window = TimeWindow(
            start=normalize_utc(existing.assigned_at),
            end=normalize_utc(existing.unassigned_at),
        )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Vehicle pairing time conflict: requested ({window.format_ist()}) overlaps "
                f"existing assignment ({existing_window.format_ist()})."
            ),
        )
    existing = by_driver.get(driver_id, _AssignmentIntervalIndex()).find_overlap(
        window.start, window.end, excluded_ids
    )
    if existing is not None:
        existing_window = TimeWindow(
            start=normalize_utc(existing.assigned_at),
            end=normalize_utc(existing.unassigned_at),
        )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Driver pairing time conflict: requested ({window.format_ist()}) overlaps "
                f"existing assignment ({existing_window.format_ist()})."
            ),
        )


def _add_pairing_to_indexes(
    row: VehicleDriverAssignment,
    by_vehicle: dict[uuid.UUID, _AssignmentIntervalIndex],
    by_driver: dict[uuid.UUID, _AssignmentIntervalIndex],
) -> None:
    by_vehicle.setdefault(row.vehicle_id, _AssignmentIntervalIndex()).add(row)
    by_driver.setdefault(row.driver_id, _AssignmentIntervalIndex()).add(row)


def _close_pairing_in_indexes(
    row: VehicleDriverAssignment,
    end: datetime.datetime,
    by_vehicle: dict[uuid.UUID, _AssignmentIntervalIndex],
    by_driver: dict[uuid.UUID, _AssignmentIntervalIndex],
) -> None:
    by_vehicle[row.vehicle_id].close(row, end)
    by_driver[row.driver_id].close(row, end)


def _validate_and_apply_handover(
    active_conflicts: list[VehicleDriverAssignment],
    vehicle_id: uuid.UUID,
    driver_id: uuid.UUID,
    assigned_at: datetime.datetime,
    unassigned_at: Optional[datetime.datetime],
) -> list[VehicleDriverAssignment]:
    """Validates timestamp order/conflicts and returns existing active rows to close."""
    if unassigned_at is not None and unassigned_at < assigned_at:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unassigned timestamp cannot be earlier than Assigned timestamp.",
        )
    if unassigned_at is not None:
        return []

    seen: set[int] = set()
    to_close: list[VehicleDriverAssignment] = []
    for existing in active_conflicts:
        if id(existing) in seen:
            continue
        seen.add(id(existing))
        if existing.vehicle_id == vehicle_id and existing.driver_id == driver_id:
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
        to_close.append(existing)

    for existing in to_close:
        existing.unassigned_at = assigned_at
    return to_close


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
            v_type = v.vehicle_type.value if hasattr(v.vehicle_type, "value") else str(v.vehicle_type)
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
    """Resolves the assigned driver for a vehicle strictly at `at_time`.

    When `at_time` is provided, never falls back to the currently active pairing —
    a duty scheduled before/after the pairing window must stay UNASSIGNED.
    """
    target_ts = _normalize_ts(at_time)
    if target_ts is not None:
        return (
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


async def _sync_unassigned_duties_for_pairings(
    db: AsyncSession,
    org_id: uuid.UUID,
    pairings: list[VehicleDriverAssignment],
    *,
    actor_id: Optional[uuid.UUID] = None,
) -> list[Duty]:
    """Auto-assigns open UNASSIGNED duties whose scheduled_start_time falls inside a pairing window."""
    if not pairings:
        return []
    vehicle_ids = {p.vehicle_id for p in pairings}
    duties = (
        await db.execute(
            select(Duty).where(
                Duty.organisation_id == org_id,
                Duty.vehicle_id.in_(list(vehicle_ids)),
                Duty.driver_id.is_(None),
                Duty.status == DutyStatus.UNASSIGNED,
            )
        )
    ).scalars().all()
    pairings_by_vehicle: dict[uuid.UUID, list[VehicleDriverAssignment]] = {}
    for p in pairings:
        pairings_by_vehicle.setdefault(p.vehicle_id, []).append(p)

    synced: list[Duty] = []
    for duty in duties:
        duty_start = _normalize_ts(getattr(duty, "scheduled_start_time", None))
        if duty_start is None:
            continue
        matched: Optional[VehicleDriverAssignment] = None
        for p in pairings_by_vehicle.get(duty.vehicle_id, []):
            p_start = _normalize_ts(p.assigned_at)
            p_end = _normalize_ts(p.unassigned_at)
            if p_start is not None and duty_start >= p_start and (p_end is None or duty_start <= p_end):
                matched = p
                break
        if not matched:
            continue
        drv_id = matched.driver_id
        duty_win = resolve_window(
            duty_start,
            getattr(duty, "scheduled_end_time", None),
            default_duration=DEFAULT_DUTY_DURATION,
            label="duty schedule",
        )
        conflict_msg = await assert_no_duty_conflicts(
            db,
            org_id,
            window=duty_win,
            driver_id=drv_id,
            exclude_duty_id=duty.id,
            raise_on_conflict=False,
        )
        if conflict_msg:
            continue
        duty.driver_id = drv_id
        duty.status = DutyStatus.ASSIGNED
        record_audit(
            db,
            org_id,
            actor_id,
            "DUTY_ASSIGNED",
            "duty",
            duty.id,
            {
                "driver_id": str(drv_id),
                "vehicle_id": str(duty.vehicle_id),
                "auto_synced_from_pairing": True,
            },
        )
        synced.append(duty)
    return synced


async def _broadcast_synced_duties(org_id: uuid.UUID, duties: list[Duty]) -> None:
    if not duties:
        return
    if len(duties) == 1:
        await ws_manager.broadcast_to_org(org_id, "duty.assigned", {"duty_id": str(duties[0].id)})
    else:
        await ws_manager.broadcast_to_org(org_id, "duties.bulk_assigned", {"count": len(duties)})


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
    pair_win = resolve_window(
        assigned_at,
        unassigned_at,
        allow_open_end=True,
        allow_zero_length=True,
        label="vehicle-driver pairing",
        status_code=status.HTTP_400_BAD_REQUEST,
    )
    active_conflicts: list[VehicleDriverAssignment] = []
    if unassigned_at is None:
        active_conflicts = list(
            (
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
            )
            .scalars()
            .all()
        )
    # Check non-overlap against historical/other assignments before applying active handover closures.
    await assert_no_pairing_overlaps(
        db,
        org_id,
        vehicle_id=req.vehicle_id,
        driver_id=req.driver_id,
        window=pair_win,
        exclude_assignment_ids=[c.id for c in active_conflicts if getattr(c, "id", None)],
    )
    closed = _validate_and_apply_handover(active_conflicts, req.vehicle_id, req.driver_id, assigned_at, unassigned_at)
    if closed:
        await db.flush()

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
    synced_duties = await _sync_unassigned_duties_for_pairings(
        db,
        org_id,
        [row],
        actor_id=actor_id,
    )
    await db.commit()
    await db.refresh(row)
    await _broadcast_synced_duties(org_id, synced_duties)
    return (await _enrich_assignments(db, org_id, [row]))[0]


async def update_assignment(
    db: AsyncSession,
    org_id: uuid.UUID,
    assignment_id: uuid.UUID,
    req: VehicleDriverAssignUpdate,
    *,
    caller_ctx: Optional[object] = None,
    actor_id: Optional[uuid.UUID] = None,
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

    pair_win = resolve_window(
        new_assigned_at,
        new_unassigned_at,
        allow_open_end=True,
        allow_zero_length=True,
        label="vehicle-driver pairing",
        status_code=status.HTTP_400_BAD_REQUEST,
    )
    await assert_no_pairing_overlaps(
        db,
        org_id,
        vehicle_id=new_vehicle_id,
        driver_id=new_driver_id,
        window=pair_win,
        exclude_assignment_ids=[assignment_id],
    )

    row.vehicle_id = new_vehicle_id
    row.driver_id = new_driver_id
    if new_assigned_at is not None:
        row.assigned_at = new_assigned_at
    row.unassigned_at = new_unassigned_at
    if "notes" in fields_set:
        row.notes = req.notes.strip() if req.notes else None

    synced_duties = await _sync_unassigned_duties_for_pairings(
        db,
        org_id,
        [row],
        actor_id=actor_id,
    )
    await db.commit()
    await db.refresh(row)
    await _broadcast_synced_duties(org_id, synced_duties)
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
    end_win = resolve_window(
        start_ts,
        end_ts,
        allow_open_end=False,
        allow_zero_length=True,
        label="vehicle-driver pairing",
        status_code=status.HTTP_400_BAD_REQUEST,
    )
    await assert_no_pairing_overlaps(
        db,
        org_id,
        vehicle_id=row.vehicle_id,
        driver_id=row.driver_id,
        window=end_win,
        exclude_assignment_ids=[assignment_id],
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


def _resolve_bulk_driver(
    item: VehicleDriverBulkItem,
    by_id: dict[uuid.UUID, Driver],
    by_zid: dict[str, Driver],
    by_code: dict[str, Driver],
    by_email: dict[str, Driver],
    by_phone_exact: dict[str, Driver],
    by_phone_last10: dict[str, list[Driver]],
) -> Optional[Driver]:
    if item.driver_id and item.driver_id in by_id:
        return by_id[item.driver_id]
    if item.driver_zolexora_id:
        found = by_zid.get(item.driver_zolexora_id.strip().lower())
        if found:
            return found
    if item.driver_code:
        found = by_code.get(item.driver_code.strip().lower())
        if found:
            return found
    if item.driver_email:
        found = by_email.get(item.driver_email.strip().lower())
        if found:
            return found

    def _match_phone(raw_phone: Optional[str]) -> Optional[Driver]:
        if not raw_phone or not raw_phone.strip():
            return None
        cleaned = re.sub(r"[\s()-]+", "", raw_phone.strip())
        if cleaned in by_phone_exact:
            return by_phone_exact[cleaned]
        digits = _digits_only(cleaned)
        if digits in by_phone_exact:
            return by_phone_exact[digits]
        if len(digits) >= 10:
            matches = by_phone_last10.get(digits[-10:], [])
            if len(matches) == 1:
                return matches[0]
        return None

    found = _match_phone(item.driver_phone)
    if found:
        return found

    ident = (item.driver_identifier or "").strip()
    if not ident:
        return None
    try:
        uid = uuid.UUID(ident)
        if uid in by_id:
            return by_id[uid]
    except ValueError:
        pass
    low = ident.lower()
    return by_zid.get(low) or by_code.get(low) or by_email.get(low) or _match_phone(ident)


async def bulk_create_assignments(
    db: AsyncSession,
    org_id: uuid.UUID,
    actor_id: Optional[uuid.UUID],
    items: list[VehicleDriverBulkItem],
    *,
    caller_ctx: Optional[object] = None,
) -> VehicleDriverBulkResult:
    """Bulk-assigns vehicles to drivers using the same handover, conflict, and OU rules as single entry."""
    scope = await resolve_operational_scope(caller_ctx, db) if caller_ctx is not None else None
    vehicle_ids = {item.vehicle_id for item in items if item.vehicle_id}
    vehicle_regs = {_norm_reg(item.vehicle_registration) for item in items if item.vehicle_registration}
    vehicle_filters = []
    if vehicle_ids:
        vehicle_filters.append(Vehicle.id.in_(vehicle_ids))
    if vehicle_regs:
        normalized_registration = func.upper(func.regexp_replace(Vehicle.registration_number, r"[\s-]+", "", "g"))
        vehicle_filters.append(normalized_registration.in_(vehicle_regs))
    all_vehicles = list((await db.execute(
        select(Vehicle).where(Vehicle.organisation_id == org_id, or_(*vehicle_filters))
    )).scalars().all()) if vehicle_filters else []

    driver_ids = {item.driver_id for item in items if item.driver_id}
    driver_zids: set[str] = set()
    driver_codes: set[str] = set()
    driver_emails: set[str] = set()
    phone_exact: set[str] = set()
    phone_last10: set[str] = set()
    for item in items:
        identifiers = [item.driver_identifier]
        for identifier in identifiers:
            try:
                if identifier:
                    driver_ids.add(uuid.UUID(identifier.strip()))
            except ValueError:
                pass
        if item.driver_zolexora_id:
            driver_zids.add(item.driver_zolexora_id.strip().lower())
        if item.driver_code:
            driver_codes.add(item.driver_code.strip().lower())
        if item.driver_email:
            driver_emails.add(item.driver_email.strip().lower())
        for raw_phone in (item.driver_phone, item.driver_identifier):
            digits = _digits_only(raw_phone)
            if digits:
                phone_exact.add(digits)
                if len(digits) >= 10:
                    phone_last10.add(digits[-10:])
    driver_filters = []
    if driver_ids:
        driver_filters.append(Driver.id.in_(driver_ids))
    if driver_zids:
        driver_filters.append(func.lower(Driver.zolexora_id).in_(driver_zids))
    if driver_codes:
        driver_filters.append(func.lower(Driver.driver_code).in_(driver_codes))
    if driver_emails:
        driver_filters.append(func.lower(Driver.email).in_(driver_emails))
    normalized_phone = func.regexp_replace(Driver.phone, r"[^0-9]", "", "g")
    if phone_exact:
        driver_filters.append(normalized_phone.in_(phone_exact))
    if phone_last10:
        driver_filters.append(func.right(normalized_phone, 10).in_(phone_last10))
    all_drivers = list((await db.execute(
        select(Driver).where(Driver.organisation_id == org_id, or_(*driver_filters))
    )).scalars().all()) if driver_filters else []

    candidate_vehicle_ids = {vehicle.id for vehicle in all_vehicles}
    candidate_driver_ids = {driver.id for driver in all_drivers}
    assignment_filters = []
    if candidate_vehicle_ids:
        assignment_filters.append(VehicleDriverAssignment.vehicle_id.in_(candidate_vehicle_ids))
    if candidate_driver_ids:
        assignment_filters.append(VehicleDriverAssignment.driver_id.in_(candidate_driver_ids))
    active_rows = list((await db.execute(
        select(VehicleDriverAssignment).where(
            VehicleDriverAssignment.organisation_id == org_id,
            VehicleDriverAssignment.unassigned_at.is_(None),
            or_(*assignment_filters),
        )
    )).scalars().all()) if assignment_filters else []

    veh_by_id = {v.id: v for v in all_vehicles}
    veh_by_reg: dict[str, Vehicle] = {}
    for v in all_vehicles:
        norm = _norm_reg(v.registration_number)
        if norm:
            veh_by_reg[norm] = v

    drv_by_id = {d.id: d for d in all_drivers}
    drv_by_zid: dict[str, Driver] = {}
    drv_by_code: dict[str, Driver] = {}
    drv_by_email: dict[str, Driver] = {}
    drv_by_phone_exact: dict[str, Driver] = {}
    drv_by_phone_last10: dict[str, list[Driver]] = {}
    for d in all_drivers:
        if getattr(d, "zolexora_id", None):
            drv_by_zid[d.zolexora_id.strip().lower()] = d
        if getattr(d, "driver_code", None):
            drv_by_code[d.driver_code.strip().lower()] = d
        if getattr(d, "email", None):
            drv_by_email[d.email.strip().lower()] = d
        if getattr(d, "phone", None):
            cleaned_p = re.sub(r"[\s()-]+", "", d.phone.strip())
            digits_p = _digits_only(cleaned_p)
            drv_by_phone_exact[cleaned_p] = d
            if digits_p:
                drv_by_phone_exact[digits_p] = d
            if len(digits_p) >= 10:
                drv_by_phone_last10.setdefault(digits_p[-10:], []).append(d)

    active_by_vehicle: dict[uuid.UUID, VehicleDriverAssignment] = {r.vehicle_id: r for r in active_rows}
    active_by_driver: dict[uuid.UUID, VehicleDriverAssignment] = {r.driver_id: r for r in active_rows}

    succeeded = 0
    errors: list[VehicleDriverBulkError] = []
    default_now = datetime.datetime.now(datetime.timezone.utc)
    windows: list[TimeWindow] = []
    for item in items:
        try:
            window_start = _parse_optional_bulk_ts(item.assigned_at, "assigned_at") or default_now
            window_end = _parse_optional_bulk_ts(item.unassigned_at, "unassigned_at")
            windows.append(resolve_window(
                window_start,
                window_end,
                allow_open_end=True,
                allow_zero_length=True,
                label="vehicle-driver pairing",
                status_code=status.HTTP_400_BAD_REQUEST,
            ))
        except (HTTPException, TypeError, ValueError):
            continue

    assignments_by_vehicle: dict[uuid.UUID, _AssignmentIntervalIndex] = {}
    assignments_by_driver: dict[uuid.UUID, _AssignmentIntervalIndex] = {}
    persisted_active_ids = {row.id for row in active_rows}
    persisted_assignments_closed = False
    if assignment_filters and windows:
        range_start = min(window.start for window in windows)
        range_end = None if any(window.end is None for window in windows) else max(
            window.end for window in windows if window.end is not None
        )
        overlap_filters = [
            VehicleDriverAssignment.organisation_id == org_id,
            or_(*assignment_filters),
            sql_interval_overlaps(
                VehicleDriverAssignment.assigned_at,
                VehicleDriverAssignment.unassigned_at,
                range_start,
                range_end,
            ),
        ]
        historical_rows = list((await db.execute(
            select(VehicleDriverAssignment).where(*overlap_filters)
        )).scalars().all())
        for row in historical_rows:
            _add_pairing_to_indexes(row, assignments_by_vehicle, assignments_by_driver)

    touched_active_vehicles: dict[uuid.UUID, uuid.UUID] = {}
    batch_rows: list[VehicleDriverAssignment] = []

    for idx, item in enumerate(items, start=1):
        reg_label = (item.vehicle_registration or (str(item.vehicle_id) if item.vehicle_id else None) or "").strip() or None
        drv_label = (
            item.driver_zolexora_id
            or item.driver_phone
            or item.driver_code
            or item.driver_email
            or item.driver_identifier
            or (str(item.driver_id) if item.driver_id else None)
        )
        try:
            vehicle = veh_by_id.get(item.vehicle_id) if item.vehicle_id else None
            if not vehicle and item.vehicle_registration:
                vehicle = veh_by_reg.get(_norm_reg(item.vehicle_registration))
            if not vehicle:
                raise ValueError(
                    f"Vehicle not found ({reg_label})" if reg_label else "Vehicle registration or ID is required."
                )

            if scope is not None and scope.is_ou_restricted:
                if not scope.allows_operating_unit(getattr(vehicle, "operating_unit_id", None)):
                    raise ValueError("You do not have access to this vehicle's operating unit.")

            driver = _resolve_bulk_driver(
                item,
                drv_by_id,
                drv_by_zid,
                drv_by_code,
                drv_by_email,
                drv_by_phone_exact,
                drv_by_phone_last10,
            )
            if not driver:
                raise ValueError(
                    f"Driver not found ({drv_label})"
                    if drv_label
                    else "Driver Zolexora ID, phone, email, code, or ID is required."
                )

            assigned_at = _parse_optional_bulk_ts(item.assigned_at, "assigned_at") or default_now
            unassigned_at = _parse_optional_bulk_ts(item.unassigned_at, "unassigned_at")
            pair_win = resolve_window(
                assigned_at,
                unassigned_at,
                allow_open_end=True,
                allow_zero_length=True,
                label="vehicle-driver pairing",
                status_code=status.HTTP_400_BAD_REQUEST,
            )

            conflicts: list[VehicleDriverAssignment] = []
            if unassigned_at is None:
                if vehicle.id in active_by_vehicle:
                    conflicts.append(active_by_vehicle[vehicle.id])
                if driver.id in active_by_driver:
                    conflicts.append(active_by_driver[driver.id])

            # Validate non-overlap against historical DB rows + earlier CSV rows before closing active handovers.
            preview_closed_ids = [
                c.id for c in conflicts if getattr(c, "id", None) and not (c.vehicle_id == vehicle.id and c.driver_id == driver.id)
            ]
            # Validate ordering before checking closed vs open intervals.
            if unassigned_at is None:
                for c in conflicts:
                    if c.vehicle_id == vehicle.id and c.driver_id == driver.id:
                        raise HTTPException(
                            status_code=status.HTTP_409_CONFLICT,
                            detail="This driver is already actively assigned to this vehicle.",
                        )
                    c_start = _normalize_ts(c.assigned_at)
                    if c_start and assigned_at < c_start:
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail="Handover timestamp cannot be earlier than the current active assignment start time.",
                        )

            _assert_no_indexed_pairing_overlap(
                assignments_by_vehicle,
                assignments_by_driver,
                vehicle.id,
                driver.id,
                pair_win,
                set(preview_closed_ids),
            )

            closed = _validate_and_apply_handover(conflicts, vehicle.id, driver.id, assigned_at, unassigned_at)
            if closed:
                for old in closed:
                    _close_pairing_in_indexes(
                        old, assigned_at, assignments_by_vehicle, assignments_by_driver
                    )
                    if old.id in persisted_active_ids:
                        persisted_assignments_closed = True
                    if active_by_vehicle.get(old.vehicle_id) is old:
                        active_by_vehicle.pop(old.vehicle_id, None)
                    if active_by_driver.get(old.driver_id) is old:
                        active_by_driver.pop(old.driver_id, None)

            row = VehicleDriverAssignment(
                id=uuid.uuid4(),
                organisation_id=org_id,
                vehicle_id=vehicle.id,
                driver_id=driver.id,
                assigned_at=assigned_at,
                unassigned_at=unassigned_at,
                assigned_by_user_id=actor_id,
                notes=item.notes.strip() if item.notes else None,
            )
            batch_rows.append(row)
            _add_pairing_to_indexes(row, assignments_by_vehicle, assignments_by_driver)

            if unassigned_at is None:
                active_by_vehicle[vehicle.id] = row
                active_by_driver[driver.id] = row
                touched_active_vehicles[vehicle.id] = driver.id
            succeeded += 1
        except HTTPException as exc:
            errors.append(
                VehicleDriverBulkError(
                    row=idx,
                    vehicle_registration=reg_label,
                    driver=drv_label,
                    error=str(exc.detail),
                )
            )
        except Exception as exc:
            errors.append(
                VehicleDriverBulkError(
                    row=idx,
                    vehicle_registration=reg_label,
                    driver=drv_label,
                    error=str(exc),
                )
            )

    synced_duties: list[Duty] = []
    if succeeded > 0:
        # Persist handover end times before inserting the replacement active rows,
        # preserving the partial unique indexes without flushing each CSV row.
        if persisted_assignments_closed:
            await db.flush()
        for assignment in batch_rows:
            db.add(assignment)
        synced_duties = await _sync_unassigned_duties_for_pairings(
            db,
            org_id,
            batch_rows,
            actor_id=actor_id,
        )
        await db.commit()
        await _broadcast_synced_duties(org_id, synced_duties)

    return VehicleDriverBulkResult(
        total=len(items),
        succeeded=succeeded,
        failed=len(errors),
        errors=errors,
    )
