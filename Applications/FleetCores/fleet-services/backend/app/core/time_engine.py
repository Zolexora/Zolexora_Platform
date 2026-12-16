"""Centralized timestamp normalization, window math, and non-overlapping conflict guards."""

from __future__ import annotations

import datetime
import uuid
from dataclasses import dataclass
from typing import Any, Iterable, Optional, Sequence

from fastapi import HTTPException, status
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
DEFAULT_DUTY_DURATION = datetime.timedelta(hours=2)

SUPPORTED_DATETIME_FORMATS: tuple[str, ...] = (
    "%d-%m-%Y %H:%M:%S",
    "%d-%m-%Y %H:%M",
    "%d-%m-%Y",
    "%d/%m/%Y %H:%M:%S",
    "%d/%m/%Y %H:%M",
    "%d/%m/%Y",
    "%Y/%m/%d %H:%M:%S",
    "%Y/%m/%d %H:%M",
    "%Y/%m/%d",
)


def normalize_utc(ts: Optional[datetime.datetime]) -> Optional[datetime.datetime]:
    """Converts any naive or offset-aware datetime into timezone-aware UTC."""
    if ts is None:
        return None
    if ts.tzinfo is None:
        return ts.replace(tzinfo=datetime.timezone.utc)
    return ts.astimezone(datetime.timezone.utc)


def parse_datetime(
    val: Any,
    *,
    label: str = "timestamp",
    default_tz: datetime.tzinfo = datetime.timezone.utc,
    required: bool = False,
    preserve_tz: bool = False,
) -> Optional[datetime.datetime]:
    """Parses ISO-8601 or localized DD-MM-YYYY / DD/MM/YYYY inputs into aware datetimes."""
    if val is None:
        if required:
            raise ValueError(f"{label} is required")
        return None
    if isinstance(val, datetime.datetime):
        dt = val if val.tzinfo is not None else val.replace(tzinfo=default_tz)
        return dt if preserve_tz else dt.astimezone(datetime.timezone.utc)

    raw = str(val).strip()
    if not raw:
        if required:
            raise ValueError(f"{label} is required")
        return None

    dt: Optional[datetime.datetime] = None
    try:
        normalized = (
            raw.replace(" ", "T", 1)
            if len(raw) >= 16 and raw[4] == "-" and raw[10] == " "
            else raw
        )
        dt = datetime.datetime.fromisoformat(normalized)
    except ValueError:
        for fmt in SUPPORTED_DATETIME_FORMATS:
            try:
                dt = datetime.datetime.strptime(raw, fmt)
                break
            except ValueError:
                continue

    if dt is None:
        raise ValueError(f"Unsupported {label} datetime format: {raw}")
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=default_tz)
    return dt if preserve_tz else dt.astimezone(datetime.timezone.utc)


def intervals_overlap(
    a_start: datetime.datetime,
    a_end: Optional[datetime.datetime],
    b_start: datetime.datetime,
    b_end: Optional[datetime.datetime],
) -> bool:
    """Returns True when half-open intervals [a_start, a_end) and [b_start, b_end) intersect.

    Touching endpoints (e.g. [08:00, 10:00) and [10:00, 12:00)) never conflict so
    handovers, back-to-back duties, and rate-card rollovers remain valid.
    """
    s1 = normalize_utc(a_start)
    e1 = normalize_utc(a_end)
    s2 = normalize_utc(b_start)
    e2 = normalize_utc(b_end)
    if s1 is None or s2 is None:
        return False
    return (e1 is None or s2 < e1) and (e2 is None or s1 < e2)


def sql_interval_overlaps(col_start: Any, col_end: Any, target_start: datetime.datetime, target_end: Optional[datetime.datetime]):
    """SQLAlchemy filter matching intervals_overlap([col_start, col_end), [target_start, target_end))."""
    s = normalize_utc(target_start)
    e = normalize_utc(target_end)
    end_after_target_start = or_(col_end.is_(None), col_end > s)
    if e is None:
        return end_after_target_start
    return and_(end_after_target_start, col_start < e)


@dataclass(frozen=True)
class TimeWindow:
    """Validated UTC half-open time interval [start, end)."""

    start: datetime.datetime
    end: Optional[datetime.datetime] = None

    def __post_init__(self) -> None:
        s = normalize_utc(self.start)
        e = normalize_utc(self.end)
        if s is None:
            raise ValueError("TimeWindow start is required")
        object.__setattr__(self, "start", s)
        object.__setattr__(self, "end", e)
        if e is not None and e < s:
            raise ValueError("End timestamp cannot be earlier than start timestamp")

    @property
    def duration(self) -> Optional[datetime.timedelta]:
        return (self.end - self.start) if self.end is not None else None

    def overlaps(self, other: "TimeWindow") -> bool:
        return intervals_overlap(self.start, self.end, other.start, other.end)

    def contains(self, ts: datetime.datetime) -> bool:
        t = normalize_utc(ts)
        if t is None:
            return False
        return t >= self.start and (self.end is None or t < self.end)

    def format_ist(self) -> str:
        s_ist = self.start.astimezone(IST).strftime("%d-%b-%Y %H:%M IST")
        if self.end is None:
            return f"{s_ist} -> ongoing"
        e_ist = self.end.astimezone(IST).strftime("%d-%b-%Y %H:%M IST")
        return f"{s_ist} -> {e_ist}"


_MAX_WINDOW_END = datetime.datetime.max.replace(tzinfo=datetime.timezone.utc)
_MIN_WINDOW_END = datetime.datetime.min.replace(tzinfo=datetime.timezone.utc)


@dataclass(slots=True)
class _WindowIndexNode:
    label: str
    window: TimeWindow
    key: tuple[datetime.datetime, int]
    priority: int
    max_end: datetime.datetime
    left: Optional["_WindowIndexNode"] = None
    right: Optional["_WindowIndexNode"] = None


class WindowIntervalIndex:
    """Expected O(log n) insert and overlap lookup for a resource's time windows."""

    def __init__(self) -> None:
        self._root: Optional[_WindowIndexNode] = None
        self._sequence = 0

    @staticmethod
    def _end(window: TimeWindow) -> datetime.datetime:
        return window.end or _MAX_WINDOW_END

    @staticmethod
    def _refresh(node: _WindowIndexNode) -> None:
        node.max_end = max(
            WindowIntervalIndex._end(node.window),
            node.left.max_end if node.left else _MIN_WINDOW_END,
            node.right.max_end if node.right else _MIN_WINDOW_END,
        )

    @classmethod
    def _rotate_right(cls, node: _WindowIndexNode) -> _WindowIndexNode:
        root = node.left
        assert root is not None
        node.left = root.right
        root.right = node
        cls._refresh(node)
        cls._refresh(root)
        return root

    @classmethod
    def _rotate_left(cls, node: _WindowIndexNode) -> _WindowIndexNode:
        root = node.right
        assert root is not None
        node.right = root.left
        root.left = node
        cls._refresh(node)
        cls._refresh(root)
        return root

    @classmethod
    def _insert(cls, root: Optional[_WindowIndexNode], node: _WindowIndexNode) -> _WindowIndexNode:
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

    def add(self, label: str, window: TimeWindow) -> None:
        self._sequence += 1
        end = self._end(window)
        node = _WindowIndexNode(
            label=label,
            window=window,
            key=(window.start, self._sequence),
            priority=uuid.uuid4().int,
            max_end=end,
        )
        self._root = self._insert(self._root, node)

    def find_overlap(self, window: TimeWindow) -> Optional[tuple[str, TimeWindow]]:
        query_end = self._end(window)

        def search(node: Optional[_WindowIndexNode]) -> Optional[tuple[str, TimeWindow]]:
            if node is None or node.max_end <= window.start:
                return None
            found = search(node.left)
            if found is not None:
                return found
            if node.window.start < query_end and self._end(node.window) > window.start:
                return node.label, node.window
            if node.window.start >= query_end:
                return None
            return search(node.right)

        return search(self._root)


def resolve_window(
    start: Optional[datetime.datetime],
    end: Optional[datetime.datetime],
    *,
    default_duration: datetime.timedelta = DEFAULT_DUTY_DURATION,
    fallback_start: Optional[datetime.datetime] = None,
    allow_open_end: bool = False,
    allow_zero_length: bool = False,
    fill_default_end_if_missing: bool = True,
    label: str = "time window",
    status_code: int = status.HTTP_422_UNPROCESSABLE_CONTENT,
) -> TimeWindow:
    """Validates and normalizes a [start, end) window, raising HTTPException on invalid ranges."""
    s = normalize_utc(start) or normalize_utc(fallback_start)
    if s is None:
        raise HTTPException(
            status_code=status_code,
            detail=f"A valid start timestamp is required for {label}.",
        )
    e = normalize_utc(end)
    if e is None:
        if allow_open_end:
            return TimeWindow(start=s, end=None)
        if fill_default_end_if_missing:
            return TimeWindow(start=s, end=s + default_duration)
        raise HTTPException(
            status_code=status_code,
            detail=f"An end timestamp is required for {label}.",
        )

    if e < s:
        raise HTTPException(
            status_code=status_code,
            detail=f"End timestamp cannot be earlier than start timestamp for {label}.",
        )
    if not allow_zero_length and e == s:
        raise HTTPException(
            status_code=status_code,
            detail=f"End timestamp must be strictly after start timestamp for {label}.",
        )
    return TimeWindow(start=s, end=e)


def _conflict_detail(
    resource_label: str,
    candidate: TimeWindow,
    existing_label: str,
    existing_window: TimeWindow,
) -> str:
    return (
        f"Time overlap conflict for {resource_label}: requested window "
        f"({candidate.format_ist()}) overlaps with {existing_label} "
        f"({existing_window.format_ist()})."
    )


def assert_no_batch_overlaps(
    entries: Sequence[tuple[str, str, uuid.UUID, TimeWindow]],
) -> None:
    """Validates an in-memory batch of (entry_label, resource_label, resource_id, window) entries.

    Uses sweep-line ordering per (resource_label, resource_id) in O(N log N).
    """
    grouped: dict[tuple[str, uuid.UUID], list[tuple[str, TimeWindow]]] = {}
    for entry_label, res_label, res_id, win in entries:
        grouped.setdefault((res_label, res_id), []).append((entry_label, win))

    for (res_label, _res_id), items in grouped.items():
        if len(items) < 2:
            continue
        ordered = sorted(items, key=lambda pair: (pair[1].start, pair[1].end or datetime.datetime.max.replace(tzinfo=datetime.timezone.utc)))
        prev_label, prev_win = ordered[0]
        for cur_label, cur_win in ordered[1:]:
            if prev_win.overlaps(cur_win):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Overlapping {res_label} schedule between {prev_label} "
                        f"({prev_win.format_ist()}) and {cur_label} ({cur_win.format_ist()})."
                    ),
                )
            if cur_win.end is None or (prev_win.end is not None and cur_win.end > prev_win.end):
                prev_label, prev_win = cur_label, cur_win


async def assert_no_duty_conflicts(
    db: AsyncSession,
    org_id: uuid.UUID,
    *,
    window: TimeWindow,
    vehicle_id: Optional[uuid.UUID] = None,
    driver_id: Optional[uuid.UUID] = None,
    exclude_duty_id: Optional[uuid.UUID] = None,
    exclude_booking_id: Optional[uuid.UUID] = None,
    exclude_booking_ids: Iterable[uuid.UUID] = (),
    planned_duties: Iterable[tuple[str, Optional[uuid.UUID], Optional[uuid.UUID], TimeWindow]] = (),
    raise_on_conflict: bool = True,
) -> Optional[str]:
    """Ensures neither `vehicle_id` nor `driver_id` has an overlapping active Duty in DB or batch."""
    if not vehicle_id and not driver_id:
        return None

    from app.modules.operations.duties.models import Duty
    from app.modules.operations.duties.schemas import DutyStatus

    for planned_label, p_veh_id, p_drv_id, p_win in planned_duties:
        if vehicle_id and p_veh_id == vehicle_id and window.overlaps(p_win):
            msg = _conflict_detail("vehicle", window, planned_label, p_win)
            if raise_on_conflict:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=msg)
            return msg
        if driver_id and p_drv_id == driver_id and window.overlaps(p_win):
            msg = _conflict_detail("driver", window, planned_label, p_win)
            if raise_on_conflict:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=msg)
            return msg

    resource_filters = []
    if vehicle_id is not None:
        resource_filters.append(Duty.vehicle_id == vehicle_id)
    if driver_id is not None:
        resource_filters.append(Duty.driver_id == driver_id)

    stmt = select(Duty).where(
        Duty.organisation_id == org_id,
        Duty.status.not_in([DutyStatus.CANCELLED, DutyStatus.DUTY_COMPLETED]),
        or_(*resource_filters),
        sql_interval_overlaps(Duty.scheduled_start_time, Duty.scheduled_end_time, window.start, window.end),
    )
    if exclude_duty_id is not None:
        stmt = stmt.where(Duty.id != exclude_duty_id)
    excluded_bids = {bid for bid in exclude_booking_ids if bid is not None}
    if exclude_booking_id is not None:
        excluded_bids.add(exclude_booking_id)
    if excluded_bids:
        stmt = stmt.where(Duty.booking_id.not_in(list(excluded_bids)))

    conflicts = list((await db.execute(stmt)).scalars().all())
    for existing in conflicts:
        existing_win = TimeWindow(start=existing.scheduled_start_time, end=existing.scheduled_end_time)
        if not window.overlaps(existing_win):
            continue
        if vehicle_id is not None and existing.vehicle_id == vehicle_id:
            msg = _conflict_detail("vehicle", window, f"Duty {existing.duty_number}", existing_win)
            if raise_on_conflict:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=msg)
            return msg
        if driver_id is not None and existing.driver_id == driver_id:
            msg = _conflict_detail("driver", window, f"Duty {existing.duty_number}", existing_win)
            if raise_on_conflict:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=msg)
            return msg
    return None


async def assert_no_booking_vehicle_conflicts(
    db: AsyncSession,
    org_id: uuid.UUID,
    *,
    vehicle_id: Optional[uuid.UUID],
    window: TimeWindow,
    exclude_booking_ids: Iterable[uuid.UUID] = (),
    planned_bookings: Iterable[tuple[str, uuid.UUID, TimeWindow]] = (),
    raise_on_conflict: bool = True,
) -> Optional[str]:
    """Ensures `vehicle_id` is not double-booked across active Duties or scheduled non-cancelled Bookings."""
    if vehicle_id is None:
        return None

    for planned_label, p_veh_id, p_win in planned_bookings:
        if p_veh_id == vehicle_id and window.overlaps(p_win):
            msg = _conflict_detail("vehicle", window, planned_label, p_win)
            if raise_on_conflict:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=msg)
            return msg

    excluded = {bid for bid in exclude_booking_ids if bid is not None}

    duty_msg = await assert_no_duty_conflicts(
        db,
        org_id,
        window=window,
        vehicle_id=vehicle_id,
        exclude_booking_ids=excluded,
        raise_on_conflict=False,
    )
    if duty_msg:
        if raise_on_conflict:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=duty_msg)
        return duty_msg

    from app.modules.operations.bookings.enums import BookingStatus
    from app.modules.operations.bookings.models import Booking

    stmt = select(Booking).where(
        Booking.service_provider_id == org_id,
        Booking.is_template.is_(False),
        Booking.status != BookingStatus.CANCELLED,
        Booking.default_vehicle_id == vehicle_id,
        Booking.duty_start_time.is_not(None),
    )
    if excluded:
        stmt = stmt.where(Booking.id.not_in(list(excluded)))

    candidates = list((await db.execute(stmt)).scalars().all())
    for b in candidates:
        if getattr(b, "id", None) in excluded:
            continue
        b_start = normalize_utc(getattr(b, "duty_start_time", None))
        if b_start is None:
            continue
        raw_end = normalize_utc(getattr(b, "duty_end_time", None))
        b_end = raw_end if (raw_end and raw_end > b_start) else (b_start + DEFAULT_DUTY_DURATION)
        b_win = TimeWindow(start=b_start, end=b_end)
        if window.overlaps(b_win):
            msg = _conflict_detail("vehicle", window, f"Booking {b.booking_number}", b_win)
            if raise_on_conflict:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=msg)
            return msg
    return None


async def assert_no_pairing_overlaps(
    db: AsyncSession,
    org_id: uuid.UUID,
    *,
    vehicle_id: uuid.UUID,
    driver_id: uuid.UUID,
    window: TimeWindow,
    exclude_assignment_ids: Iterable[uuid.UUID] = (),
    in_memory_assignments: Iterable[Any] = (),
    existing_assignments: Optional[Iterable[Any]] = None,
) -> None:
    """Prevents overlapping [assigned_at, unassigned_at) intervals for a vehicle or driver."""
    excluded = {aid for aid in exclude_assignment_ids if aid is not None}

    def _check_row(existing: Any) -> None:
        if getattr(existing, "id", None) in excluded:
            return
        ex_veh_id = getattr(existing, "vehicle_id", None)
        ex_drv_id = getattr(existing, "driver_id", None)
        if ex_veh_id != vehicle_id and ex_drv_id != driver_id:
            return
        ex_start = normalize_utc(getattr(existing, "assigned_at", None))
        ex_end = normalize_utc(getattr(existing, "unassigned_at", None))
        if ex_start is None:
            return
        ex_win = TimeWindow(start=ex_start, end=ex_end)
        if not window.overlaps(ex_win):
            return
        if ex_veh_id == vehicle_id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"Vehicle pairing time conflict: requested ({window.format_ist()}) overlaps "
                    f"existing assignment ({ex_win.format_ist()})."
                ),
            )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Driver pairing time conflict: requested ({window.format_ist()}) overlaps "
                f"existing assignment ({ex_win.format_ist()})."
            ),
        )

    for row in in_memory_assignments:
        _check_row(row)

    from app.modules.operations.vehicle_driver_assignments.models import VehicleDriverAssignment

    stmt = select(VehicleDriverAssignment).where(
        VehicleDriverAssignment.organisation_id == org_id,
        or_(
            VehicleDriverAssignment.vehicle_id == vehicle_id,
            VehicleDriverAssignment.driver_id == driver_id,
        ),
        sql_interval_overlaps(
            VehicleDriverAssignment.assigned_at,
            VehicleDriverAssignment.unassigned_at,
            window.start,
            window.end,
        ),
    )
    if excluded:
        stmt = stmt.where(VehicleDriverAssignment.id.not_in(list(excluded)))

    db_rows = (
        list(existing_assignments)
        if existing_assignments is not None
        else list((await db.execute(stmt)).scalars().all())
    )
    for row in db_rows:
        _check_row(row)


async def assert_no_settlement_period_overlap(
    db: AsyncSession,
    org_id: uuid.UUID,
    *,
    vendor_id: Optional[uuid.UUID],
    driver_id: Optional[uuid.UUID],
    window: TimeWindow,
) -> None:
    """Prevents overlapping vendor/driver settlement statement periods."""
    from app.modules.finance.payables.models import VendorSettlementStatement

    target_filter = (
        VendorSettlementStatement.vendor_id == vendor_id
        if vendor_id is not None
        else VendorSettlementStatement.driver_id == driver_id
    )
    stmt = select(VendorSettlementStatement).where(
        VendorSettlementStatement.organisation_id == org_id,
        target_filter,
        VendorSettlementStatement.period_start.is_not(None),
        VendorSettlementStatement.period_end.is_not(None),
        sql_interval_overlaps(
            VendorSettlementStatement.period_start,
            VendorSettlementStatement.period_end,
            window.start,
            window.end,
        ),
    )
    conflicts = list((await db.execute(stmt)).scalars().all())
    for existing in conflicts:
        ex_win = TimeWindow(start=existing.period_start, end=existing.period_end)
        if window.overlaps(ex_win):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"Settlement period conflict: ({window.format_ist()}) overlaps statement "
                    f"{existing.statement_number} ({ex_win.format_ist()})."
                ),
            )
