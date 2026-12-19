from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
import uuid
from typing import Any, Dict, List, Optional

from app.auth.catalog import expand_auth_permissions
from app.auth.dependencies import (
    AuthenticatedIdentity,
    OrgContext,
    ensure_profile,
    get_current_identity,
    get_org_context,
    requested_org,
    resolve_membership,
)
from app.db.session import get_db, rls_bypass, set_tenant_context
from sqlalchemy import and_, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from app.modules.core.customization.schemas import RuntimeConfiguration
from app.modules.core.customization.service import ApplicationRuntimeService
from app.modules.crm.vendors.routes import find_vendor_for_caller
from app.modules.crm.vendors.schemas import VendorResponse
from app.modules.fleet.drivers.routes import find_driver_for_caller
from app.modules.fleet.drivers.schemas import DriverResponse
from app.modules.identity.organisations.models import Organisation
from app.modules.identity.organisations.membership_models import OrganisationMember, MemberStatus
from app.modules.identity.organisations.schemas import OrganisationResponse
from app.modules.identity.roles.schemas import EffectivePermissionsResponse
from app.modules.identity.roles.service import _build_structured, resolve_effective_permissions

router = APIRouter(prefix="/api/v1/auth", tags=["Auth"])


class UserMeResponse(BaseModel):
    """The caller, plus their active FleetCores membership if any (null organisation = onboarding needed).
    Full effective permissions: /api/v1/organisations/me/effective-permissions."""
    id: uuid.UUID
    user_id: uuid.UUID  # alias used by the frontends
    email: Optional[str]
    full_name: Optional[str]
    zolexora_id: Optional[str] = None
    phone_number: Optional[str] = None
    member_kind: Optional[str] = None
    organisation_id: Optional[uuid.UUID]
    workspace_type: Optional[str] = None
    zolexora_org_id: Optional[str] = None
    org_name: Optional[str] = None
    business_kind: Optional[str] = None
    is_creator: bool
    is_commander: bool
    is_platform_admin: bool = False
    is_business_session: bool = False
    mfa_setup_required: bool = False
    verification: Dict[str, Any] = Field(default_factory=dict)
    role_code: Optional[str] = None


class AuthBootstrapResponse(BaseModel):
    me: UserMeResponse
    organisation: Optional[OrganisationResponse] = None
    effective_permissions: Optional[EffectivePermissionsResponse] = None
    runtime: Optional[RuntimeConfiguration] = None


class MobileBootstrapResponse(AuthBootstrapResponse):
    driver: Optional[DriverResponse] = None
    vendor: Optional[VendorResponse] = None


def _build_user_me(identity: AuthenticatedIdentity, row: Optional[dict]) -> UserMeResponse:
    is_commander = bool(row and row["is_commander"]) or (
        identity.is_business_session and identity.auth_role == "owner"
    )
    role_code = identity.auth_role if identity.is_business_session else (
        ("CREATOR" if row["is_creator"] else "MEMBER") if row else None
    )
    return UserMeResponse(
        id=identity.id,
        user_id=identity.id,
        email=identity.email,
        full_name=identity.full_name,
        zolexora_id=identity.zolexora_id,
        phone_number=identity.phone_number,
        member_kind=identity.member_kind,
        organisation_id=row["organisation_id"] if row else None,
        workspace_type=row.get("workspace_type") if row else None,
        zolexora_org_id=(row.get("zolexora_org_id") if row else None) or identity.zolexora_org_id,
        org_name=identity.org_name,
        business_kind=identity.business_kind,
        is_creator=row["is_creator"] if row else False,
        is_commander=is_commander,
        is_platform_admin=identity.is_platform_admin,
        is_business_session=identity.is_business_session,
        mfa_setup_required=identity.mfa_setup_required,
        verification=identity.verification,
        role_code=role_code,
    )


@router.get("/me", response_model=UserMeResponse)
async def get_current_user_profile(
    request: Request,
    identity: AuthenticatedIdentity = Depends(get_current_identity),
    db: AsyncSession = Depends(get_db),
):
    await ensure_profile(identity)
    row = await resolve_membership(db, identity, requested_org(request))
    if row is None and not identity.zolexora_org_id and request.headers.get("X-Organization-Id"):
        # A stale org selection should not lock the user out of their default workspace
        row = await resolve_membership(db, identity, None)
    return _build_user_me(identity, row)


@router.get("/bootstrap", response_model=AuthBootstrapResponse)
async def get_auth_bootstrap(
    request: Request,
    identity: AuthenticatedIdentity = Depends(get_current_identity),
    db: AsyncSession = Depends(get_db),
):
    """Single-round-trip session bootstrap: me + active organisation + permissions + runtime config."""
    await ensure_profile(identity)
    row = await resolve_membership(db, identity, requested_org(request))
    if row is None and not identity.zolexora_org_id and request.headers.get("X-Organization-Id"):
        row = await resolve_membership(db, identity, None)

    me = _build_user_me(identity, row)
    if not row or not row.get("organisation_id"):
        return AuthBootstrapResponse(me=me)

    org_id = row["organisation_id"]
    if identity.is_business_session and identity.org_name and row.get("org_name") and row["org_name"] != identity.org_name:
        async with rls_bypass(db):
            from sqlalchemy import update as sa_update
            await db.execute(
                sa_update(Organisation).where(Organisation.id == org_id).values(name=identity.org_name[:160])
            )
        row["org_name"] = identity.org_name[:160]

    if "org_name" in row:
        organisation = OrganisationResponse(
            id=org_id,
            name=row["org_name"],
            organisation_type=row["org_type"],
            workspace_type=row["workspace_type"],
            status=row["org_status"],
            zolexora_org_id=row.get("zolexora_org_id") or identity.zolexora_org_id,
            created_at=row["org_created_at"],
            updated_at=row["org_updated_at"],
        )
    else:
        await set_tenant_context(db, org_id)
        org_obj = (await db.execute(select(Organisation).where(Organisation.id == org_id))).scalars().first()
        organisation = OrganisationResponse.model_validate(org_obj) if org_obj else None

    runtime: Optional[RuntimeConfiguration] = ApplicationRuntimeService.get_cached_runtime(org_id)
    is_commander = bool(row["is_commander"]) or (
        identity.is_business_session and identity.auth_role == "owner"
    )
    needs_tenant_ctx = "org_name" in row and ((not is_commander and not identity.is_business_session) or runtime is None)
    if needs_tenant_ctx:
        await set_tenant_context(db, org_id)

    if identity.is_business_session:
        if is_commander:
            effective_permissions = await resolve_effective_permissions(
                org_id,
                identity.id,
                db,
                member_id=row.get("member_id"),
                is_commander=True,
            )
            effective_permissions.permissions = sorted(
                set(effective_permissions.permissions) | set(identity.auth_permissions)
            )
        else:
            expanded = expand_auth_permissions(identity.auth_permissions)
            effective_permissions = EffectivePermissionsResponse(
                user_id=identity.id,
                organisation_id=org_id,
                is_commander=False,
                role_name=identity.auth_role,
                permissions=expanded,
                modules=_build_structured([p for p in expanded if "." in p]),
            )
    else:
        effective_permissions = await resolve_effective_permissions(
            org_id,
            identity.id,
            db,
            member_id=row.get("member_id"),
            is_commander=is_commander,
        )

    if runtime is None:
        try:
            runtime = await ApplicationRuntimeService.get_runtime_configuration(db, org_id)
        except HTTPException as exc:
            if exc.status_code != 404:
                raise

    return AuthBootstrapResponse(
        me=me,
        organisation=organisation,
        effective_permissions=effective_permissions,
        runtime=runtime,
    )


@router.get("/mobile-bootstrap", response_model=MobileBootstrapResponse)
async def get_mobile_auth_bootstrap(
    request: Request,
    identity: AuthenticatedIdentity = Depends(get_current_identity),
    db: AsyncSession = Depends(get_db),
):
    """Single-round-trip mobile bootstrap: org/permissions/runtime + optional linked Driver/Vendor profiles."""
    base = await get_auth_bootstrap(request=request, identity=identity, db=db)
    org_id = base.me.organisation_id
    if not org_id or (not identity.email and not identity.phone_number and not identity.zolexora_id):
        return MobileBootstrapResponse(**base.model_dump())

    await set_tenant_context(db, org_id)
    driver_obj = await find_driver_for_caller(
        db, org_id, identity.email, identity.phone_number, identity.zolexora_id
    )
    vendor_obj = await find_vendor_for_caller(
        db, org_id, identity.email, identity.phone_number, identity.zolexora_id
    )

    return MobileBootstrapResponse(
        **base.model_dump(),
        driver=DriverResponse.model_validate(driver_obj) if driver_obj else None,
        vendor=VendorResponse.model_validate(vendor_obj) if vendor_obj else None,
    )


class UserOrganisationResponse(BaseModel):
    id: uuid.UUID
    name: str
    organisation_type: Optional[str] = None
    workspace_type: str = "SERVICE_PROVIDER"
    is_creator: bool
    is_commander: bool


@router.get("/my-organisations", response_model=List[UserOrganisationResponse])
async def get_my_organisations(
    user: AuthenticatedIdentity = Depends(get_current_identity),
    db: AsyncSession = Depends(get_db)
):
    """Every organisation the caller is an active member of (empty before onboarding)."""
    await ensure_profile(user)
    stmt = (
        select(Organisation, OrganisationMember)
        .join(OrganisationMember, OrganisationMember.organisation_id == Organisation.id)
        .where(
            OrganisationMember.user_id == user.id,
            OrganisationMember.status == MemberStatus.ACTIVE
        )
        .order_by(OrganisationMember.created_at.asc())
    )
    async with rls_bypass(db):  # lists the caller's memberships across organisations
        res = await db.execute(stmt)
    rows = res.all()
    return [
        UserOrganisationResponse(
            id=org.id,
            name=org.name,
            organisation_type=org.organisation_type,
            workspace_type=org.workspace_type.value if hasattr(org.workspace_type, "value") else str(org.workspace_type),
            is_creator=member.is_creator,
            is_commander=member.is_commander,
        ) for org, member in rows
    ]


@router.get("/dashboard-summary")
async def get_dashboard_summary(
    ctx: OrgContext = Depends(get_org_context),
):
    """Scoped KPI summary + recent operational items for the FleetCores Dashboard."""
    from app.modules.core.audit.models import AuditLog
    from app.modules.core.compliance.enums import ComplianceEntityType, ComplianceStatus
    from app.modules.core.compliance.models import ComplianceRecord
    from app.modules.crm.clients.models import Client
    from app.modules.finance.expenses.models import Expense
    from app.modules.finance.invoices.enums import InvoiceStatus
    from app.modules.finance.invoices.models import Invoice
    from app.modules.fleet.drivers.enums import DriverStatus
    from app.modules.fleet.drivers.models import Driver
    from app.modules.fleet.vehicles.enums import VehicleOperationalStatus
    from app.modules.fleet.vehicles.models import Vehicle
    from app.modules.operations.access_scope import (
        booking_scope_clause,
        client_scope_clause,
        driver_scope_clause,
        duty_scope_clause,
        resolve_operational_scope,
        vehicle_scope_clause,
    )
    from app.modules.operations.bookings.enums import BookingStatus
    from app.modules.operations.bookings.models import Booking
    from app.modules.operations.duties.models import Duty, DutyStatus

    org_id = ctx.organisation_id
    db = ctx.db
    scope = await resolve_operational_scope(ctx, db)

    if scope.is_unrestricted and not scope.is_persona_scoped:
        row = (
            await db.execute(
                text("""
                    SELECT
                      jsonb_build_object(
                        'vehicles_total', (SELECT COUNT(*) FROM public.vehicles WHERE organisation_id = :org),
                        'available_vehicles', (SELECT COUNT(*) FROM public.vehicles WHERE organisation_id = :org AND status = 'AVAILABLE'),
                        'drivers_total', (SELECT COUNT(*) FROM public.drivers WHERE organisation_id = :org),
                        'available_drivers', (SELECT COUNT(*) FROM public.drivers WHERE organisation_id = :org AND status = 'AVAILABLE'),
                        'on_duty_drivers', (SELECT COUNT(*) FROM public.drivers WHERE organisation_id = :org AND status = 'ON_DUTY'),
                        'customers_total', (SELECT COUNT(*) FROM public.party_profiles WHERE organisation_id = :org AND is_client),
                        'vendors_total', (SELECT COUNT(*) FROM public.party_profiles WHERE organisation_id = :org AND is_vendor),
                        'bookings_total', (SELECT COUNT(*) FROM public.bookings WHERE service_provider_id = :org AND is_template = false),
                        'pending_bookings', (SELECT COUNT(*) FROM public.bookings WHERE service_provider_id = :org AND is_template = false AND status IN ('DRAFT', 'REQUESTED')),
                        'confirmed_bookings', (SELECT COUNT(*) FROM public.bookings WHERE service_provider_id = :org AND is_template = false AND status = 'CONFIRMED'),
                        'duties_total', (SELECT COUNT(*) FROM public.duties WHERE organisation_id = :org),
                        'active_duties', (SELECT COUNT(*) FROM public.duties WHERE organisation_id = :org AND status NOT IN ('DUTY_COMPLETED', 'CANCELLED')),
                        'unassigned_duties', (SELECT COUNT(*) FROM public.duties WHERE organisation_id = :org AND status = 'UNASSIGNED'),
                        'live_on_road_duties', (SELECT COUNT(*) FROM public.duties WHERE organisation_id = :org AND status IN ('STARTED', 'ARRIVED_PICKUP', 'IN_TRANSIT', 'ARRIVED_DROP')),
                        'pending_acceptance_duties', (SELECT COUNT(*) FROM public.duties WHERE organisation_id = :org AND status IN ('ASSIGNED', 'DRIVER_ACCEPTANCE_PENDING')),
                        'dispatched_duties', (SELECT COUNT(*) FROM public.duties WHERE organisation_id = :org AND status = 'DISPATCHED'),
                        'completed_duties', (SELECT COUNT(*) FROM public.duties WHERE organisation_id = :org AND status = 'DUTY_COMPLETED'),
                        'cancelled_duties', (SELECT COUNT(*) FROM public.duties WHERE organisation_id = :org AND status = 'CANCELLED'),
                        'rejected_duties', (SELECT COUNT(*) FROM public.audit_logs WHERE organisation_id = :org AND action = 'DUTY_REJECTED'),
                        'compliance_attention', (SELECT COUNT(*) FROM public.compliance_records WHERE organisation_id = :org AND status IN ('EXPIRED', 'EXPIRING_SOON', 'MISSING', 'VERIFICATION_REQUIRED', 'REJECTED')),
                        'invoices_total', (SELECT COUNT(*) FROM public.invoices WHERE organisation_id = :org),
                        'outstanding_amount', (SELECT COALESCE(SUM(amount_due), 0)::float8 FROM public.invoices WHERE organisation_id = :org AND status IN ('FINALIZED', 'PARTIALLY_PAID')),
                        'total_expenses', (SELECT COALESCE(SUM(amount), 0)::float8 FROM public.expenses WHERE organisation_id = :org)
                      ) AS counts,
                      COALESCE(
                        (SELECT jsonb_agg(sub) FROM (
                          SELECT d.id::text AS id, d.duty_number, d.status::text AS status, d.scheduled_start_time,
                                 jsonb_build_object(
                                   'customer_name', c.name,
                                   'pickup_address', COALESCE(b.route_info->>'pickup_address', '—'),
                                   'drop_address', COALESCE(b.route_info->>'drop_address', '—')
                                 ) AS booking,
                                 CASE WHEN dr.full_name IS NOT NULL THEN jsonb_build_object('full_name', dr.full_name) ELSE NULL END AS driver,
                                 CASE WHEN v.registration_number IS NOT NULL THEN jsonb_build_object('registration_number', v.registration_number) ELSE NULL END AS vehicle
                          FROM public.duties d
                          LEFT JOIN public.bookings b ON b.id = d.booking_id
                          LEFT JOIN public.parties c ON c.id = b.customer_id
                          LEFT JOIN public.party_profiles cp ON cp.id = c.id AND cp.is_client
                          LEFT JOIN public.drivers dr ON dr.id = d.driver_id
                          LEFT JOIN public.vehicles v ON v.id = d.vehicle_id
                          WHERE d.organisation_id = :org
                            AND d.status NOT IN ('DUTY_COMPLETED', 'CANCELLED')
                          ORDER BY d.scheduled_start_time DESC
                          LIMIT 6
                        ) sub),
                        '[]'::jsonb
                      ) AS recent_active_duties,
                      COALESCE(
                        (SELECT jsonb_agg(sub) FROM (
                          SELECT b.id::text AS id, b.booking_number, b.booking_type,
                                 b.service_type::text AS service_type,
                                 b.status::text AS status,
                                 c.name AS customer_name,
                                 jsonb_build_object(
                                   'pickup_address', COALESCE(b.route_info->>'pickup_address', '—'),
                                   'drop_address', COALESCE(b.route_info->>'drop_address', '—')
                                 ) AS route_info
                          FROM public.bookings b
                          LEFT JOIN public.parties c ON c.id = b.customer_id
                          LEFT JOIN public.party_profiles cp ON cp.id = c.id AND cp.is_client
                          WHERE b.service_provider_id = :org AND b.is_template = false
                            AND b.status IN ('DRAFT', 'REQUESTED')
                          ORDER BY b.booking_number DESC
                          LIMIT 5
                        ) sub),
                        '[]'::jsonb
                      ) AS recent_pending_requests
                """),
                {"org": org_id},
            )
        ).mappings().one()
        return {
            "counts": row["counts"],
            "recent_active_duties": row["recent_active_duties"],
            "recent_pending_requests": row["recent_pending_requests"],
        }

    # Unassigned non-commander staff belong to zero Operating Units -> see zero metrics & lists
    if scope.is_ou_restricted and not scope.operating_unit_ids:
        return {
            "counts": {
                "vehicles_total": 0,
                "available_vehicles": 0,
                "drivers_total": 0,
                "available_drivers": 0,
                "on_duty_drivers": 0,
                "customers_total": 0,
                "vendors_total": 0,
                "bookings_total": 0,
                "pending_bookings": 0,
                "confirmed_bookings": 0,
                "duties_total": 0,
                "active_duties": 0,
                "unassigned_duties": 0,
                "live_on_road_duties": 0,
                "pending_acceptance_duties": 0,
                "dispatched_duties": 0,
                "completed_duties": 0,
                "cancelled_duties": 0,
                "rejected_duties": 0,
                "compliance_attention": 0,
                "invoices_total": 0,
                "outstanding_amount": 0.0,
                "total_expenses": 0.0,
            },
            "recent_active_duties": [],
            "recent_pending_requests": [],
        }

    v_clause = vehicle_scope_clause(scope, org_id)
    d_clause = driver_scope_clause(scope, org_id)
    c_clause = client_scope_clause(scope, org_id)
    b_clause = booking_scope_clause(scope, org_id)
    duty_clause = duty_scope_clause(scope, org_id)

    v_filters = [Vehicle.organisation_id == org_id] + ([v_clause] if v_clause is not None else [])
    d_filters = [Driver.organisation_id == org_id] + ([d_clause] if d_clause is not None else [])
    c_filters = [Client.organisation_id == org_id] + ([c_clause] if c_clause is not None else [])
    b_filters = [Booking.service_provider_id == org_id, Booking.is_template.is_(False)] + (
        [b_clause] if b_clause is not None else []
    )
    duty_filters = [Duty.organisation_id == org_id] + ([duty_clause] if duty_clause is not None else [])

    async def _count(stmt) -> int:
        return int((await db.execute(stmt)).scalar() or 0)

    vehicles_total = await _count(select(func.count(Vehicle.id)).where(*v_filters))
    available_vehicles = await _count(
        select(func.count(Vehicle.id)).where(*v_filters, Vehicle.status == VehicleOperationalStatus.AVAILABLE)
    )
    drivers_total = await _count(select(func.count(Driver.id)).where(*d_filters))
    available_drivers = await _count(
        select(func.count(Driver.id)).where(*d_filters, Driver.status == DriverStatus.AVAILABLE)
    )
    on_duty_drivers = await _count(
        select(func.count(Driver.id)).where(*d_filters, Driver.status == DriverStatus.ON_DUTY)
    )
    customers_total = await _count(select(func.count(Client.id)).where(*c_filters))
    if scope.vendor_id is not None:
        vendors_total = 1
    elif scope.is_ou_restricted:
        vendors_total = await _count(
            select(func.count(func.distinct(Vehicle.vendor_id))).where(
                *v_filters, Vehicle.vendor_id.is_not(None)
            )
        )
    else:
        vendors_total = 0

    bookings_total = await _count(select(func.count(Booking.id)).where(*b_filters))
    pending_bookings = await _count(
        select(func.count(Booking.id)).where(*b_filters, Booking.status.in_([BookingStatus.DRAFT, BookingStatus.REQUESTED]))
    )
    confirmed_bookings = await _count(
        select(func.count(Booking.id)).where(*b_filters, Booking.status == BookingStatus.CONFIRMED)
    )

    duties_total = await _count(select(func.count(Duty.id)).where(*duty_filters))
    active_duties = await _count(
        select(func.count(Duty.id)).where(
            *duty_filters, Duty.status.notin_([DutyStatus.DUTY_COMPLETED, DutyStatus.CANCELLED])
        )
    )
    unassigned_duties = await _count(
        select(func.count(Duty.id)).where(*duty_filters, Duty.status == DutyStatus.UNASSIGNED)
    )
    live_on_road_duties = await _count(
        select(func.count(Duty.id)).where(
            *duty_filters,
            Duty.status.in_([DutyStatus.STARTED, DutyStatus.ARRIVED_PICKUP, DutyStatus.IN_TRANSIT, DutyStatus.ARRIVED_DROP]),
        )
    )
    completed_duties = await _count(
        select(func.count(Duty.id)).where(*duty_filters, Duty.status == DutyStatus.DUTY_COMPLETED)
    )
    pending_acceptance_duties = await _count(
        select(func.count(Duty.id)).where(
            *duty_filters, Duty.status.in_([DutyStatus.ASSIGNED, DutyStatus.DRIVER_ACCEPTANCE_PENDING])
        )
    )
    dispatched_duties = await _count(
        select(func.count(Duty.id)).where(*duty_filters, Duty.status == DutyStatus.DISPATCHED)
    )
    cancelled_duties = await _count(
        select(func.count(Duty.id)).where(*duty_filters, Duty.status == DutyStatus.CANCELLED)
    )
    if scope.driver_id is not None:
        rejected_duties = await _count(
            select(func.count(AuditLog.id)).where(
                AuditLog.organisation_id == org_id,
                AuditLog.action == "DUTY_REJECTED",
                or_(
                    AuditLog.actor_user_id == ctx.user_id,
                    AuditLog.metadata_["driver_id"].astext == str(scope.driver_id),
                ),
            )
        )
    else:
        rejected_duties = await _count(
            select(func.count(AuditLog.id)).where(
                AuditLog.organisation_id == org_id,
                AuditLog.action == "DUTY_REJECTED",
                AuditLog.entity_id.in_(select(Duty.id).where(*duty_filters)),
            )
        )

    comp_entity_clauses = [
        and_(
            ComplianceRecord.entity_type == ComplianceEntityType.VEHICLE,
            ComplianceRecord.entity_id.in_(select(Vehicle.id).where(*v_filters)),
        ),
        and_(
            ComplianceRecord.entity_type == ComplianceEntityType.DRIVER,
            ComplianceRecord.entity_id.in_(select(Driver.id).where(*d_filters)),
        ),
    ]
    if scope.is_ou_restricted or scope.client_id is not None:
        comp_entity_clauses.append(
            and_(
                ComplianceRecord.entity_type == ComplianceEntityType.CUSTOMER,
                ComplianceRecord.entity_id.in_(select(Client.id).where(*c_filters)),
            )
        )
    if scope.vendor_id is not None:
        comp_entity_clauses.append(
            and_(
                ComplianceRecord.entity_type == ComplianceEntityType.VENDOR,
                ComplianceRecord.entity_id == scope.vendor_id,
            )
        )
    attention_statuses = [
        ComplianceStatus.EXPIRED,
        ComplianceStatus.EXPIRING_SOON,
        ComplianceStatus.MISSING,
        ComplianceStatus.VERIFICATION_REQUIRED,
        ComplianceStatus.REJECTED,
    ]
    compliance_attention = await _count(
        select(func.count(ComplianceRecord.id)).where(
            ComplianceRecord.organisation_id == org_id,
            ComplianceRecord.status.in_(attention_statuses),
            or_(*comp_entity_clauses),
        )
    )

    if scope.is_ou_restricted or scope.client_id is not None:
        inv_filters = [
            Invoice.organisation_id == org_id,
            Invoice.customer_id.in_(select(Client.id).where(*c_filters)),
        ]
        invoices_total = await _count(select(func.count(Invoice.id)).where(*inv_filters))
        outstanding_amount = float(
            (
                await db.execute(
                    select(func.coalesce(func.sum(Invoice.amount_due), 0)).where(
                        *inv_filters, Invoice.status.in_([InvoiceStatus.FINALIZED, InvoiceStatus.PARTIALLY_PAID])
                    )
                )
            ).scalar()
            or 0.0
        )
    else:
        invoices_total = 0
        outstanding_amount = 0.0

    expense_clauses = [
        Expense.duty_id.in_(select(Duty.id).where(*duty_filters)),
        Expense.vehicle_id.in_(select(Vehicle.id).where(*v_filters)),
        Expense.driver_id.in_(select(Driver.id).where(*d_filters)),
    ]
    total_expenses = float(
        (
            await db.execute(
                select(func.coalesce(func.sum(Expense.amount), 0)).where(
                    Expense.organisation_id == org_id,
                    or_(*expense_clauses),
                )
            )
        ).scalar()
        or 0.0
    )

    recent_duties_rows = (
        await db.execute(
            select(Duty, Booking, Client.name, Driver.full_name, Vehicle.registration_number)
            .outerjoin(Booking, Booking.id == Duty.booking_id)
            .outerjoin(Client, Client.id == Booking.customer_id)
            .outerjoin(Driver, Driver.id == Duty.driver_id)
            .outerjoin(Vehicle, Vehicle.id == Duty.vehicle_id)
            .where(*duty_filters, Duty.status.notin_([DutyStatus.DUTY_COMPLETED, DutyStatus.CANCELLED]))
            .order_by(Duty.scheduled_start_time.desc())
            .limit(6)
        )
    ).all()
    recent_active_duties = [
        {
            "id": str(duty.id),
            "duty_number": duty.duty_number,
            "status": duty.status.value if hasattr(duty.status, "value") else str(duty.status),
            "scheduled_start_time": duty.scheduled_start_time.isoformat() if duty.scheduled_start_time else None,
            "booking": {
                "customer_name": customer_name,
                "pickup_address": (booking.route_info or {}).get("pickup_address", "—") if booking else "—",
                "drop_address": (booking.route_info or {}).get("drop_address", "—") if booking else "—",
            },
            "driver": {"full_name": driver_name} if driver_name else None,
            "vehicle": {"registration_number": reg_no} if reg_no else None,
        }
        for duty, booking, customer_name, driver_name, reg_no in recent_duties_rows
    ]

    recent_bookings_rows = (
        await db.execute(
            select(Booking, Client.name)
            .outerjoin(Client, Client.id == Booking.customer_id)
            .where(*b_filters, Booking.status.in_([BookingStatus.DRAFT, BookingStatus.REQUESTED]))
            .order_by(Booking.booking_number.desc())
            .limit(5)
        )
    ).all()
    recent_pending_requests = [
        {
            "id": str(booking.id),
            "booking_number": booking.booking_number,
            "booking_type": booking.booking_type,
            "service_type": booking.service_type.value if hasattr(booking.service_type, "value") else str(booking.service_type),
            "status": booking.status.value if hasattr(booking.status, "value") else str(booking.status),
            "customer_name": customer_name,
            "route_info": {
                "pickup_address": (booking.route_info or {}).get("pickup_address", "—"),
                "drop_address": (booking.route_info or {}).get("drop_address", "—"),
            },
        }
        for booking, customer_name in recent_bookings_rows
    ]

    return {
        "counts": {
            "vehicles_total": vehicles_total,
            "available_vehicles": available_vehicles,
            "drivers_total": drivers_total,
            "available_drivers": available_drivers,
            "on_duty_drivers": on_duty_drivers,
            "customers_total": customers_total,
            "vendors_total": vendors_total,
            "bookings_total": bookings_total,
            "pending_bookings": pending_bookings,
            "confirmed_bookings": confirmed_bookings,
            "duties_total": duties_total,
            "active_duties": active_duties,
            "unassigned_duties": unassigned_duties,
            "live_on_road_duties": live_on_road_duties,
            "pending_acceptance_duties": pending_acceptance_duties,
            "dispatched_duties": dispatched_duties,
            "completed_duties": completed_duties,
            "cancelled_duties": cancelled_duties,
            "rejected_duties": rejected_duties,
            "compliance_attention": compliance_attention,
            "invoices_total": invoices_total,
            "outstanding_amount": outstanding_amount,
            "total_expenses": total_expenses,
        },
        "recent_active_duties": recent_active_duties,
        "recent_pending_requests": recent_pending_requests,
    }
