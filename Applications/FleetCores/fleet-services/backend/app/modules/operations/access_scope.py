from __future__ import annotations

from dataclasses import dataclass
from typing import Optional
import uuid

from fastapi import HTTPException, status
from sqlalchemy import and_, exists, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.crm.clients.models import Client
from app.modules.crm.vendors.models import Vendor
from app.modules.fleet.drivers.models import Driver
from app.modules.fleet.vehicles.models import Vehicle
from app.modules.operations.bookings.models import Booking
from app.modules.operations.bookings.services_catalog import OrganisationService
from app.modules.operations.duties.models import Duty
from app.modules.operations.operating_units.models import OperatingUnit, OperatingUnitMember
from app.modules.operations.vehicle_driver_assignments.models import VehicleDriverAssignment


@dataclass(frozen=True)
class OperationalScope:
    """Resolved operational visibility & mutation boundary for the current caller.

    Rules:
    - Commanders / organisation owners: unrestricted.
    - Drivers, Vendors, and Clients: exempt from Operating Unit restrictions:
        * Driver: any duty assigned directly or via their actively paired vehicle.
        * Vendor: any duty/operation tied to their vehicles or drivers (direct vehicle/driver link).
        * Client: any booking/duty/service belonging to that client.
    - Regular staff members assigned to 1+ Operating Units (or Sub-Units):
      scoped strictly to their assigned Operating Units (and nested descendant Sub-Units)
      in addition to their role/permission checks.
    """

    is_unrestricted: bool = True
    is_ou_restricted: bool = False
    operating_unit_ids: frozenset[uuid.UUID] = frozenset()
    driver_id: Optional[uuid.UUID] = None
    driver_vehicle_ids: frozenset[uuid.UUID] = frozenset()
    vendor_id: Optional[uuid.UUID] = None
    client_id: Optional[uuid.UUID] = None

    @property
    def is_persona_scoped(self) -> bool:
        return bool(self.driver_id or self.vendor_id or self.client_id)

    def allows_operating_unit(self, ou_id: Optional[uuid.UUID]) -> bool:
        if not self.is_ou_restricted:
            return True
        return ou_id is not None and ou_id in self.operating_unit_ids


def caller_has_any_permission(ctx: object, *permissions: str) -> bool:
    if getattr(ctx, "is_commander", False) or getattr(ctx, "role_code", None) == "owner":
        return True
    has_perm_fn = getattr(ctx, "has_permission", None)
    if callable(has_perm_fn):
        return any(bool(has_perm_fn(p)) for p in permissions)
    perms = set(getattr(ctx, "permissions", ()) or ())
    return any(p in perms for p in permissions)


async def _find_matching_driver(
    db: AsyncSession,
    org_id: uuid.UUID,
    email: Optional[str],
    phone_number: Optional[str],
    zolexora_id: Optional[str],
) -> Optional[Driver]:
    if zolexora_id:
        row = (
            await db.execute(
                select(Driver)
                .where(
                    Driver.organisation_id == org_id,
                    func.lower(Driver.zolexora_id) == zolexora_id.strip().lower(),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if row:
            return row
    if email:
        row = (
            await db.execute(
                select(Driver)
                .where(
                    Driver.organisation_id == org_id,
                    func.lower(Driver.email) == email.strip().lower(),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if row:
            return row
    if phone_number:
        return (
            await db.execute(
                select(Driver)
                .where(Driver.organisation_id == org_id, Driver.phone == phone_number.strip())
                .limit(1)
            )
        ).scalar_one_or_none()
    return None


async def _find_matching_vendor(
    db: AsyncSession,
    org_id: uuid.UUID,
    email: Optional[str],
    phone_number: Optional[str],
    zolexora_id: Optional[str],
) -> Optional[Vendor]:
    if zolexora_id:
        row = (
            await db.execute(
                select(Vendor)
                .where(
                    Vendor.organisation_id == org_id,
                    func.lower(Vendor.zolexora_id) == zolexora_id.strip().lower(),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if row:
            return row
    if email:
        row = (
            await db.execute(
                select(Vendor)
                .where(
                    Vendor.organisation_id == org_id,
                    func.lower(Vendor.email) == email.strip().lower(),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if row:
            return row
    if phone_number:
        return (
            await db.execute(
                select(Vendor)
                .where(Vendor.organisation_id == org_id, Vendor.phone == phone_number.strip())
                .limit(1)
            )
        ).scalar_one_or_none()
    return None


async def find_client_for_caller(
    db: AsyncSession,
    org_id: uuid.UUID,
    email: Optional[str],
    phone_number: Optional[str],
    zolexora_id: Optional[str] = None,
) -> Optional[Client]:
    """Resolves the Client record linked to a signed-in caller's Zolexora ID, email, or phone."""
    if zolexora_id:
        row = (
            await db.execute(
                select(Client)
                .where(
                    Client.organisation_id == org_id,
                    func.lower(Client.zolexora_id) == zolexora_id.strip().lower(),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if row:
            return row
    if email:
        row = (
            await db.execute(
                select(Client)
                .where(
                    Client.organisation_id == org_id,
                    func.lower(Client.email) == email.strip().lower(),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if row:
            return row
    if phone_number:
        return (
            await db.execute(
                select(Client)
                .where(Client.organisation_id == org_id, Client.phone == phone_number.strip())
                .limit(1)
            )
        ).scalar_one_or_none()
    return None


async def expand_operating_unit_ids(
    db: AsyncSession,
    org_id: uuid.UUID,
    assigned_ou_ids: set[uuid.UUID],
) -> set[uuid.UUID]:
    """Expands assigned Operating Units to include all nested child Sub Operating Units."""
    if not assigned_ou_ids:
        return set()
    rows = (
        await db.execute(
            select(OperatingUnit.id, OperatingUnit.parent_operating_unit_id).where(
                OperatingUnit.organisation_id == org_id
            )
        )
    ).all()
    children_by_parent: dict[uuid.UUID, list[uuid.UUID]] = {}
    for ou_id, parent_id in rows:
        if parent_id is not None:
            children_by_parent.setdefault(parent_id, []).append(ou_id)

    expanded: set[uuid.UUID] = set()
    stack = list(assigned_ou_ids)
    while stack:
        current = stack.pop()
        if current in expanded:
            continue
        expanded.add(current)
        for child_id in children_by_parent.get(current, ()):
            if child_id not in expanded:
                stack.append(child_id)
    return expanded


async def resolve_operational_scope(ctx: object, db: AsyncSession) -> OperationalScope:
    org_id: uuid.UUID = getattr(ctx, "organisation_id")
    if getattr(ctx, "is_commander", False) or getattr(ctx, "role_code", None) == "owner":
        return OperationalScope(is_unrestricted=True)

    email: Optional[str] = getattr(ctx, "email", None)
    phone_number: Optional[str] = getattr(ctx, "phone_number", None)
    zolexora_id: Optional[str] = getattr(ctx, "zolexora_id", None)

    driver = await _find_matching_driver(db, org_id, email, phone_number, zolexora_id)
    vendor = await _find_matching_vendor(db, org_id, email, phone_number, zolexora_id)
    client = await find_client_for_caller(db, org_id, email, phone_number, zolexora_id)

    candidate_ids = {
        cid
        for cid in (getattr(ctx, "user_id", None), getattr(ctx, "member_id", None))
        if cid is not None
    }
    match_clauses = []
    if candidate_ids:
        match_clauses.append(OperatingUnitMember.member_id.in_(candidate_ids))
        match_clauses.append(OperatingUnitMember.user_id.in_(candidate_ids))
    if zolexora_id:
        match_clauses.append(func.lower(OperatingUnitMember.zolexora_id) == zolexora_id.strip().lower())
    if email:
        match_clauses.append(func.lower(OperatingUnitMember.member_email) == email.strip().lower())

    assigned_ou_ids: set[uuid.UUID] = set()
    if match_clauses:
        assigned_ou_ids = set(
            (
                await db.execute(
                    select(OperatingUnitMember.operating_unit_id).where(
                        OperatingUnitMember.organisation_id == org_id,
                        or_(*match_clauses),
                    )
                )
            )
            .scalars()
            .all()
        )

    # Drivers, Vendors, and Clients without explicit staff OU assignments follow persona scoping.
    if (driver or vendor or client) and not assigned_ou_ids:
        driver_vehicle_ids: set[uuid.UUID] = set()
        if driver:
            driver_vehicle_ids = set(
                (
                    await db.execute(
                        select(VehicleDriverAssignment.vehicle_id).where(
                            VehicleDriverAssignment.organisation_id == org_id,
                            VehicleDriverAssignment.driver_id == driver.id,
                            VehicleDriverAssignment.unassigned_at.is_(None),
                        )
                    )
                )
                .scalars()
                .all()
            )
        return OperationalScope(
            is_unrestricted=False,
            is_ou_restricted=False,
            driver_id=driver.id if driver else None,
            driver_vehicle_ids=frozenset(driver_vehicle_ids),
            vendor_id=vendor.id if vendor else None,
            client_id=client.id if client else None,
        )

    if not assigned_ou_ids:
        return OperationalScope(
            is_unrestricted=False,
            is_ou_restricted=True,
            operating_unit_ids=frozenset(),
        )

    expanded = await expand_operating_unit_ids(db, org_id, assigned_ou_ids)
    return OperationalScope(
        is_unrestricted=False,
        is_ou_restricted=True,
        operating_unit_ids=frozenset(expanded),
    )


async def resolve_booking_operating_unit_id(
    db: AsyncSession,
    org_id: uuid.UUID,
    booking: Booking,
) -> Optional[uuid.UUID]:
    if getattr(booking, "operating_unit_id", None) is not None:
        return booking.operating_unit_id
    stmt = (
        select(OrganisationService.operating_unit_id)
        .where(
            OrganisationService.organisation_id == org_id,
            OrganisationService.code == booking.booking_type,
        )
        .order_by(OrganisationService.client_id.is_(None).asc())
        .limit(1)
    )
    return (await db.execute(stmt)).scalar_one_or_none()


def _booking_ou_clause(org_id: uuid.UUID, allowed_ous: frozenset[uuid.UUID]):
    svc_in_ou = select(OrganisationService.code).where(
        OrganisationService.organisation_id == org_id,
        OrganisationService.operating_unit_id.in_(allowed_ous),
    )
    return or_(
        Booking.operating_unit_id.in_(allowed_ous),
        Booking.operating_unit_id.is_(None) & Booking.booking_type.in_(svc_in_ou),
    )


def booking_scope_clause(scope: OperationalScope, org_id: uuid.UUID):
    if scope.is_unrestricted and not scope.is_persona_scoped:
        return None
    clauses = []
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return Booking.id.is_(None)
        clauses.append(_booking_ou_clause(org_id, scope.operating_unit_ids))
    if scope.client_id:
        clauses.append(Booking.customer_id == scope.client_id)
    if scope.driver_id:
        driver_duty_clauses = [Duty.driver_id == scope.driver_id]
        if scope.driver_vehicle_ids:
            driver_duty_clauses.append(Duty.vehicle_id.in_(scope.driver_vehicle_ids))
        clauses.append(
            Booking.id.in_(
                select(Duty.booking_id).where(
                    Duty.organisation_id == org_id,
                    or_(*driver_duty_clauses),
                )
            )
        )
    if scope.vendor_id:
        v_vehicles = select(Vehicle.id).where(
            Vehicle.organisation_id == org_id,
            Vehicle.vendor_id == scope.vendor_id,
        )
        v_drivers = select(Driver.id).where(
            Driver.organisation_id == org_id,
            Driver.vendor_id == scope.vendor_id,
        )
        clauses.append(
            Booking.id.in_(
                select(Duty.booking_id).where(
                    Duty.organisation_id == org_id,
                    or_(Duty.vehicle_id.in_(v_vehicles), Duty.driver_id.in_(v_drivers)),
                )
            )
        )
    if not clauses:
        return Booking.id.is_(None)
    return or_(*clauses)


def duty_scope_clause(scope: OperationalScope, org_id: uuid.UUID):
    if scope.is_unrestricted and not scope.is_persona_scoped:
        return None
    clauses = []
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return Duty.id.is_(None)
        ou_bookings = select(Booking.id).where(
            Booking.service_provider_id == org_id,
            _booking_ou_clause(org_id, scope.operating_unit_ids),
        )
        clauses.append(Duty.booking_id.in_(ou_bookings))
    if scope.driver_id:
        clauses.append(Duty.driver_id == scope.driver_id)
        if scope.driver_vehicle_ids:
            clauses.append(Duty.vehicle_id.in_(scope.driver_vehicle_ids))
    if scope.vendor_id:
        v_vehicles = select(Vehicle.id).where(
            Vehicle.organisation_id == org_id,
            Vehicle.vendor_id == scope.vendor_id,
        )
        v_drivers = select(Driver.id).where(
            Driver.organisation_id == org_id,
            Driver.vendor_id == scope.vendor_id,
        )
        clauses.append(Duty.vehicle_id.in_(v_vehicles))
        clauses.append(Duty.driver_id.in_(v_drivers))
    if scope.client_id:
        client_bookings = select(Booking.id).where(
            Booking.service_provider_id == org_id,
            Booking.customer_id == scope.client_id,
        )
        clauses.append(Duty.booking_id.in_(client_bookings))
    if not clauses:
        return Duty.id.is_(None)
    return or_(*clauses)


async def ensure_operating_unit_access(
    scope: OperationalScope,
    operating_unit_id: Optional[uuid.UUID],
    *,
    detail: str = "You do not have access to this Operating Unit.",
) -> None:
    if not scope.allows_operating_unit(operating_unit_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=detail)


async def ensure_booking_access(
    ctx: object,
    db: AsyncSession,
    booking: Booking,
    *,
    scope: Optional[OperationalScope] = None,
) -> OperationalScope:
    resolved = scope or await resolve_operational_scope(ctx, db)
    if resolved.is_unrestricted and not resolved.is_persona_scoped:
        return resolved

    allowed = False
    if resolved.is_ou_restricted:
        ou_id = await resolve_booking_operating_unit_id(db, booking.service_provider_id, booking)
        if resolved.allows_operating_unit(ou_id):
            allowed = True
    if resolved.client_id and booking.customer_id == resolved.client_id:
        allowed = True
    if not allowed and resolved.driver_id:
        driver_clauses = [Duty.driver_id == resolved.driver_id]
        if resolved.driver_vehicle_ids:
            driver_clauses.append(Duty.vehicle_id.in_(resolved.driver_vehicle_ids))
        hit = (
            await db.execute(
                select(Duty.id)
                .where(
                    Duty.organisation_id == booking.service_provider_id,
                    Duty.booking_id == booking.id,
                    or_(*driver_clauses),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if hit:
            allowed = True
    if not allowed and resolved.vendor_id:
        v_vehicles = select(Vehicle.id).where(
            Vehicle.organisation_id == booking.service_provider_id,
            Vehicle.vendor_id == resolved.vendor_id,
        )
        v_drivers = select(Driver.id).where(
            Driver.organisation_id == booking.service_provider_id,
            Driver.vendor_id == resolved.vendor_id,
        )
        hit = (
            await db.execute(
                select(Duty.id)
                .where(
                    Duty.organisation_id == booking.service_provider_id,
                    Duty.booking_id == booking.id,
                    or_(Duty.vehicle_id.in_(v_vehicles), Duty.driver_id.in_(v_drivers)),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if hit:
            allowed = True

    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied for this booking outside your assigned Operating Unit or persona scope.",
        )
    return resolved


async def ensure_duty_access(
    ctx: object,
    db: AsyncSession,
    duty: Duty,
    *,
    scope: Optional[OperationalScope] = None,
) -> OperationalScope:
    resolved = scope or await resolve_operational_scope(ctx, db)
    if resolved.is_unrestricted and not resolved.is_persona_scoped:
        return resolved

    allowed = False
    if resolved.driver_id:
        if duty.driver_id == resolved.driver_id or (
            duty.vehicle_id is not None and duty.vehicle_id in resolved.driver_vehicle_ids
        ):
            allowed = True

    if not allowed and resolved.vendor_id:
        if duty.vehicle_id is not None:
            veh_vendor = (
                await db.execute(
                    select(Vehicle.vendor_id).where(
                        Vehicle.id == duty.vehicle_id,
                        Vehicle.organisation_id == duty.organisation_id,
                    )
                )
            ).scalar_one_or_none()
            if veh_vendor == resolved.vendor_id:
                allowed = True
        if not allowed and duty.driver_id is not None:
            drv_vendor = (
                await db.execute(
                    select(Driver.vendor_id).where(
                        Driver.id == duty.driver_id,
                        Driver.organisation_id == duty.organisation_id,
                    )
                )
            ).scalar_one_or_none()
            if drv_vendor == resolved.vendor_id:
                allowed = True

    if not allowed and (resolved.is_ou_restricted or resolved.client_id):
        booking = (
            await db.execute(
                select(Booking).where(
                    Booking.id == duty.booking_id,
                    Booking.service_provider_id == duty.organisation_id,
                )
            )
        ).scalars().first()
        if booking:
            if resolved.client_id and booking.customer_id == resolved.client_id:
                allowed = True
            elif resolved.is_ou_restricted:
                ou_id = await resolve_booking_operating_unit_id(db, duty.organisation_id, booking)
                if resolved.allows_operating_unit(ou_id):
                    allowed = True

    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied for this duty outside your assigned Operating Unit or persona scope.",
        )
    return resolved


def ensure_staff_duty_permission(
    ctx: object,
    scope: OperationalScope,
    *permissions: str,
    allow_persona: bool = False,
) -> None:
    """Enforce role permission for duty/staff actions.

    Only read paths may pass allow_persona=True so Drivers, Vendors, and Clients
    can access their own persona-scoped duties; staff mutations must enforce RBAC.
    """
    if getattr(ctx, "is_commander", False) or getattr(ctx, "role_code", None) == "owner":
        return
    if allow_persona and scope.is_persona_scoped:
        return
    if caller_has_any_permission(ctx, *permissions):
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail=f"Insufficient permissions: requires one of {', '.join(permissions)}",
    )


def client_scope_clause(scope: OperationalScope, org_id: uuid.UUID):
    """Return SQLAlchemy filter for Client visibility via services in the caller's Operating Units."""
    if scope.is_unrestricted and not scope.is_persona_scoped:
        return None
    clauses = []
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return Client.id.is_(None)
        clauses.append(
            Client.id.in_(
                select(OrganisationService.client_id).where(
                    OrganisationService.organisation_id == org_id,
                    OrganisationService.operating_unit_id.in_(scope.operating_unit_ids),
                    OrganisationService.client_id.is_not(None),
                )
            )
        )
    if scope.client_id is not None:
        clauses.append(Client.id == scope.client_id)
    if scope.is_persona_scoped and not clauses:
        return Client.id.is_(None)
    if not clauses:
        return None
    return clauses[0] if len(clauses) == 1 else or_(*clauses)


def vehicle_scope_clause(scope: OperationalScope, org_id: uuid.UUID):
    """Return SQLAlchemy filter for Vehicle visibility by Operating Unit or Driver/Vendor persona."""
    if scope.is_unrestricted and not scope.is_persona_scoped:
        return None
    clauses = []
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return Vehicle.id.is_(None)
        clauses.append(Vehicle.operating_unit_id.in_(scope.operating_unit_ids))
    if scope.vendor_id is not None:
        clauses.append(Vehicle.vendor_id == scope.vendor_id)
    if scope.driver_id is not None:
        if scope.driver_vehicle_ids:
            clauses.append(Vehicle.id.in_(scope.driver_vehicle_ids))
        clauses.append(
            Vehicle.id.in_(
                select(Duty.vehicle_id).where(
                    Duty.organisation_id == org_id,
                    Duty.driver_id == scope.driver_id,
                    Duty.vehicle_id.is_not(None),
                )
            )
        )
    if scope.is_persona_scoped and not clauses:
        return Vehicle.id.is_(None)
    if not clauses:
        return None
    return clauses[0] if len(clauses) == 1 else or_(*clauses)


async def ensure_vehicle_access(
    ctx: object,
    db: AsyncSession,
    vehicle: Vehicle,
    *,
    scope: Optional[OperationalScope] = None,
) -> OperationalScope:
    """Raise 403 if the caller cannot access/act on the specified vehicle."""
    resolved = scope or await resolve_operational_scope(ctx, db)
    if resolved.is_unrestricted and not resolved.is_persona_scoped:
        return resolved

    allowed = False
    if resolved.is_ou_restricted:
        allowed = resolved.allows_operating_unit(vehicle.operating_unit_id)
    if not allowed and resolved.vendor_id is not None:
        allowed = vehicle.vendor_id == resolved.vendor_id
    if not allowed and resolved.driver_id is not None:
        if vehicle.id in resolved.driver_vehicle_ids:
            allowed = True
        else:
            hit = (
                await db.execute(
                    select(Duty.id)
                    .where(
                        Duty.organisation_id == vehicle.organisation_id,
                        Duty.vehicle_id == vehicle.id,
                        Duty.driver_id == resolved.driver_id,
                    )
                    .limit(1)
                )
            ).scalar_one_or_none()
            if hit:
                allowed = True

    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied for this vehicle outside your assigned Operating Unit or persona scope.",
        )
    return resolved


def driver_scope_clause(scope: OperationalScope, org_id: uuid.UUID):
    """Return SQLAlchemy filter for Driver KPIs via scoped vehicles/duties or persona."""
    if scope.is_unrestricted and not scope.is_persona_scoped:
        return None
    clauses = []
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return Driver.id.is_(None)
        v_ids = select(Vehicle.id).where(
            Vehicle.organisation_id == org_id,
            Vehicle.operating_unit_id.in_(scope.operating_unit_ids),
        )
        clauses.append(
            Driver.id.in_(
                select(VehicleDriverAssignment.driver_id).where(
                    VehicleDriverAssignment.organisation_id == org_id,
                    VehicleDriverAssignment.vehicle_id.in_(v_ids),
                    VehicleDriverAssignment.unassigned_at.is_(None),
                )
            )
        )
        d_clause = duty_scope_clause(scope, org_id)
        duty_q = select(Duty.driver_id).where(
            Duty.organisation_id == org_id,
            Duty.driver_id.is_not(None),
        )
        if d_clause is not None:
            duty_q = duty_q.where(d_clause)
        clauses.append(Driver.id.in_(duty_q))
    if scope.driver_id is not None:
        clauses.append(Driver.id == scope.driver_id)
    if scope.vendor_id is not None:
        clauses.append(Driver.vendor_id == scope.vendor_id)
    if scope.is_persona_scoped and not clauses:
        return Driver.id.is_(None)
    if not clauses:
        return None
    return clauses[0] if len(clauses) == 1 else or_(*clauses)


async def ensure_driver_access(
    ctx: object,
    db: AsyncSession,
    driver_id: uuid.UUID,
    *,
    scope: Optional[OperationalScope] = None,
) -> OperationalScope:
    """Raise 403 if the caller cannot access the specified driver within their scope."""
    resolved = scope or await resolve_operational_scope(ctx, db)
    clause = driver_scope_clause(resolved, ctx.organisation_id)
    if clause is None:
        return resolved
    row = (
        await db.execute(
            select(Driver.id)
            .where(Driver.organisation_id == ctx.organisation_id, Driver.id == driver_id, clause)
            .limit(1)
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied for this driver outside your assigned Operating Unit or persona scope.",
        )
    return resolved


def vendor_scope_clause(scope: OperationalScope, org_id: uuid.UUID):
    """Return SQLAlchemy filter for Vendor visibility by persona or Operating Unit."""
    if scope.is_unrestricted and not scope.is_persona_scoped:
        return None
    if scope.vendor_id is not None:
        return Vendor.id == scope.vendor_id
    if scope.is_persona_scoped:
        return Vendor.id.is_(None)
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return Vendor.id.is_(None)
        return Vendor.id.in_(_scoped_vendor_ids_subquery(scope, org_id))
    return None


async def ensure_vendor_access(
    ctx: object,
    db: AsyncSession,
    vendor_id: uuid.UUID,
    *,
    scope: Optional[OperationalScope] = None,
) -> OperationalScope:
    """Raise 403 if the caller cannot access the specified vendor within their scope."""
    resolved = scope or await resolve_operational_scope(ctx, db)
    clause = vendor_scope_clause(resolved, ctx.organisation_id)
    if clause is None:
        return resolved
    row = (
        await db.execute(
            select(Vendor.id)
            .where(Vendor.organisation_id == ctx.organisation_id, Vendor.id == vendor_id, clause)
            .limit(1)
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied for this vendor outside your assigned Operating Unit or persona scope.",
        )
    return resolved


async def ensure_client_access(
    ctx: object,
    db: AsyncSession,
    client_id: uuid.UUID,
    *,
    scope: Optional[OperationalScope] = None,
) -> OperationalScope:
    """Raise 403 if the caller cannot access the specified client within their scope."""
    resolved = scope or await resolve_operational_scope(ctx, db)
    clause = client_scope_clause(resolved, ctx.organisation_id)
    if clause is None:
        return resolved
    row = (
        await db.execute(
            select(Client.id)
            .where(Client.organisation_id == ctx.organisation_id, Client.id == client_id, clause)
            .limit(1)
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied for this client outside your assigned Operating Unit or persona scope.",
        )
    return resolved


def rate_card_scope_clause(scope: OperationalScope, org_id: uuid.UUID):
    """Return SQLAlchemy filter for RateCard visibility via services in the caller's Operating Units."""
    from app.modules.finance.billing.models import RateCard

    if scope.is_unrestricted and not scope.is_persona_scoped:
        return None
    clauses = []
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return RateCard.id.is_(None)
        clauses.append(
            exists(
                select(OrganisationService.id).where(
                    OrganisationService.organisation_id == org_id,
                    OrganisationService.code == RateCard.booking_type,
                    OrganisationService.operating_unit_id.in_(scope.operating_unit_ids),
                    or_(
                        OrganisationService.client_id == RateCard.customer_id,
                        OrganisationService.client_id.is_(None),
                        RateCard.customer_id.is_(None),
                    ),
                )
            )
        )
    if scope.client_id is not None:
        clauses.append(RateCard.customer_id == scope.client_id)
    if scope.is_persona_scoped and not clauses:
        return RateCard.id.is_(None)
    if not clauses:
        return None
    return clauses[0] if len(clauses) == 1 else or_(*clauses)


async def ensure_rate_card_access(
    ctx: object,
    db: AsyncSession,
    card,
    *,
    scope: Optional[OperationalScope] = None,
) -> OperationalScope:
    """Raise 403 if caller cannot access or modify this RateCard."""
    from app.modules.finance.billing.models import RateCard

    resolved = scope or await resolve_operational_scope(ctx, db)
    clause = rate_card_scope_clause(resolved, ctx.organisation_id)
    if clause is None:
        return resolved
    row = (
        await db.execute(
            select(RateCard.id)
            .where(RateCard.organisation_id == ctx.organisation_id, RateCard.id == card.id, clause)
            .limit(1)
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied for this rate card outside your assigned Operating Unit or persona scope.",
        )
    return resolved


def _scoped_duty_ids_subquery(scope: OperationalScope, org_id: uuid.UUID):
    clause = duty_scope_clause(scope, org_id)
    stmt = select(Duty.id).where(Duty.organisation_id == org_id)
    if clause is not None:
        stmt = stmt.where(clause)
    return stmt


def _scoped_client_ids_subquery(scope: OperationalScope, org_id: uuid.UUID):
    clause = client_scope_clause(scope, org_id)
    stmt = select(Client.id).where(Client.organisation_id == org_id)
    if clause is not None:
        stmt = stmt.where(clause)
    return stmt


def _scoped_vendor_ids_subquery(scope: OperationalScope, org_id: uuid.UUID):
    v_clause = vehicle_scope_clause(scope, org_id)
    stmt = select(Vehicle.vendor_id).where(
        Vehicle.organisation_id == org_id,
        Vehicle.vendor_id.is_not(None),
    )
    if v_clause is not None:
        stmt = stmt.where(v_clause)
    return stmt


def _scoped_driver_ids_subquery(scope: OperationalScope, org_id: uuid.UUID):
    d_clause = driver_scope_clause(scope, org_id)
    stmt = select(Driver.id).where(Driver.organisation_id == org_id)
    if d_clause is not None:
        stmt = stmt.where(d_clause)
    return stmt


def billing_record_scope_clause(scope: OperationalScope, org_id: uuid.UUID):
    """Return SQLAlchemy filter for BillingRecord visibility."""
    from app.modules.finance.billing.models import BillingRecord

    if scope.is_unrestricted and not scope.is_persona_scoped:
        return None
    if scope.client_id is not None:
        return BillingRecord.customer_id == scope.client_id
    if scope.is_persona_scoped:
        return BillingRecord.id.is_(None)
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return BillingRecord.id.is_(None)
        return BillingRecord.duty_id.in_(_scoped_duty_ids_subquery(scope, org_id))
    return None


def invoice_scope_clause(scope: OperationalScope, org_id: uuid.UUID):
    """Return SQLAlchemy filter for Invoice visibility."""
    from app.modules.finance.billing.models import BillingRecord
    from app.modules.finance.invoices.models import Invoice

    if scope.is_unrestricted and not scope.is_persona_scoped:
        return None
    if scope.client_id is not None:
        return Invoice.customer_id == scope.client_id
    if scope.is_persona_scoped:
        return Invoice.id.is_(None)
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return Invoice.id.is_(None)
        br_clause = billing_record_scope_clause(scope, org_id)
        linked_invoice_ids = select(BillingRecord.invoice_id).where(
            BillingRecord.organisation_id == org_id,
            BillingRecord.invoice_id.is_not(None),
            br_clause,
        )
        has_any_br = exists(
            select(BillingRecord.id).where(
                BillingRecord.organisation_id == org_id,
                BillingRecord.invoice_id == Invoice.id,
            )
        )
        return or_(
            Invoice.id.in_(linked_invoice_ids),
            and_(~has_any_br, Invoice.customer_id.in_(_scoped_client_ids_subquery(scope, org_id))),
        )
    return None


def payment_scope_clause(scope: OperationalScope, org_id: uuid.UUID):
    """Return SQLAlchemy filter for Payment visibility."""
    from app.modules.finance.payments.models import Payment, PaymentAllocation

    if scope.is_unrestricted and not scope.is_persona_scoped:
        return None
    if scope.client_id is not None:
        return Payment.customer_id == scope.client_id
    if scope.is_persona_scoped:
        return Payment.id.is_(None)
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return Payment.id.is_(None)
        from app.modules.finance.invoices.models import Invoice

        inv_clause = invoice_scope_clause(scope, org_id)
        scoped_inv_ids = select(Invoice.id).where(Invoice.organisation_id == org_id, inv_clause)
        has_any_alloc = exists(
            select(PaymentAllocation.id).where(PaymentAllocation.payment_id == Payment.id)
        )
        return or_(
            Payment.id.in_(
                select(PaymentAllocation.payment_id).where(PaymentAllocation.invoice_id.in_(scoped_inv_ids))
            ),
            and_(~has_any_alloc, Payment.customer_id.in_(_scoped_client_ids_subquery(scope, org_id))),
        )
    return None


def payable_scope_clause(scope: OperationalScope, org_id: uuid.UUID):
    """Return SQLAlchemy filter for Payable visibility."""
    from app.modules.finance.payables.models import Payable

    if scope.is_unrestricted and not scope.is_persona_scoped:
        return None
    clauses = []
    if scope.vendor_id is not None:
        clauses.append(Payable.vendor_id == scope.vendor_id)
    if scope.driver_id is not None:
        clauses.append(Payable.driver_id == scope.driver_id)
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return Payable.id.is_(None)
        from app.modules.operations.ride_requests.models import RideRequest

        b_clause = booking_scope_clause(scope, org_id)
        scoped_booking_ids = select(Booking.id).where(Booking.service_provider_id == org_id)
        if b_clause is not None:
            scoped_booking_ids = scoped_booking_ids.where(b_clause)
        cap_refs = select(literal("CAP-") + RideRequest.request_number).where(
            RideRequest.organisation_id == org_id,
            RideRequest.kind == "CORPORATE_CAPTAIN_REQUEST",
            RideRequest.booking_id.in_(scoped_booking_ids),
        )
        clauses.append(Payable.duty_id.in_(_scoped_duty_ids_subquery(scope, org_id)))
        clauses.append(Payable.reference_number.in_(cap_refs))
        clauses.append(
            and_(
                Payable.duty_id.is_(None),
                or_(
                    Payable.vendor_id.in_(_scoped_vendor_ids_subquery(scope, org_id)),
                    Payable.driver_id.in_(_scoped_driver_ids_subquery(scope, org_id)),
                ),
            )
        )
    if scope.is_persona_scoped and not clauses:
        return Payable.id.is_(None)
    if not clauses:
        return None
    return clauses[0] if len(clauses) == 1 else or_(*clauses)


def settlement_statement_scope_clause(scope: OperationalScope, org_id: uuid.UUID):
    """Return SQLAlchemy filter for VendorSettlementStatement visibility."""
    from app.modules.finance.payables.models import VendorSettlementStatement

    if scope.is_unrestricted and not scope.is_persona_scoped:
        return None
    clauses = []
    if scope.vendor_id is not None:
        clauses.append(VendorSettlementStatement.vendor_id == scope.vendor_id)
    if scope.driver_id is not None:
        clauses.append(VendorSettlementStatement.driver_id == scope.driver_id)
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return VendorSettlementStatement.id.is_(None)
        clauses.append(VendorSettlementStatement.vendor_id.in_(_scoped_vendor_ids_subquery(scope, org_id)))
        clauses.append(VendorSettlementStatement.driver_id.in_(_scoped_driver_ids_subquery(scope, org_id)))
    if scope.is_persona_scoped and not clauses:
        return VendorSettlementStatement.id.is_(None)
    if not clauses:
        return None
    return clauses[0] if len(clauses) == 1 else or_(*clauses)


def expense_scope_clause(scope: OperationalScope, org_id: uuid.UUID):
    """Return SQLAlchemy filter for Expense visibility."""
    from app.modules.finance.expenses.models import Expense
    from app.modules.operations.trips.models import Trip

    if scope.is_unrestricted and not scope.is_persona_scoped:
        return None
    if scope.client_id is not None:
        return Expense.id.is_(None)
    clauses = []
    if scope.driver_id is not None:
        clauses.append(Expense.driver_id == scope.driver_id)
        clauses.append(
            Expense.trip_id.in_(
                select(Trip.id).where(
                    Trip.organisation_id == org_id,
                    or_(
                        Trip.driver_id == scope.driver_id,
                        Trip.duty_id.in_(_scoped_duty_ids_subquery(scope, org_id)),
                    ),
                )
            )
        )
    if scope.vendor_id is not None:
        v_ids = select(Vehicle.id).where(Vehicle.organisation_id == org_id, Vehicle.vendor_id == scope.vendor_id)
        clauses.append(Expense.vehicle_id.in_(v_ids))
        clauses.append(Expense.duty_id.in_(_scoped_duty_ids_subquery(scope, org_id)))
        clauses.append(
            Expense.trip_id.in_(
                select(Trip.id).where(
                    Trip.organisation_id == org_id,
                    or_(
                        Trip.vehicle_id.in_(v_ids),
                        Trip.duty_id.in_(_scoped_duty_ids_subquery(scope, org_id)),
                    ),
                )
            )
        )
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return Expense.id.is_(None)
        v_clause = vehicle_scope_clause(scope, org_id)
        v_q = select(Vehicle.id).where(Vehicle.organisation_id == org_id)
        if v_clause is not None:
            v_q = v_q.where(v_clause)
        scoped_duty_ids = _scoped_duty_ids_subquery(scope, org_id)
        clauses.append(Expense.duty_id.in_(scoped_duty_ids))
        clauses.append(Expense.vehicle_id.in_(v_q))
        clauses.append(
            Expense.trip_id.in_(
                select(Trip.id).where(
                    Trip.organisation_id == org_id,
                    or_(Trip.vehicle_id.in_(v_q), Trip.duty_id.in_(scoped_duty_ids)),
                )
            )
        )
        clauses.append(
            and_(
                Expense.duty_id.is_(None),
                Expense.vehicle_id.is_(None),
                Expense.trip_id.is_(None),
                Expense.driver_id.in_(_scoped_driver_ids_subquery(scope, org_id)),
            )
        )
    if scope.is_persona_scoped and not clauses:
        return Expense.id.is_(None)
    if not clauses:
        return None
    return clauses[0] if len(clauses) == 1 else or_(*clauses)


async def ensure_scoped_entity(
    ctx: object,
    db: AsyncSession,
    model,
    entity_id: uuid.UUID,
    clause,
    label: str,
    *,
    scope: Optional[OperationalScope] = None,
) -> OperationalScope:
    """Verify entity exists in caller scope or raise 403."""
    resolved = scope or await resolve_operational_scope(ctx, db)
    if clause is None:
        return resolved
    found = (
        await db.execute(
            select(model.id).where(model.organisation_id == ctx.organisation_id, model.id == entity_id, clause).limit(1)
        )
    ).scalar_one_or_none()
    if found is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Access denied for this {label} outside your assigned Operating Unit or persona scope.",
        )
    return resolved
