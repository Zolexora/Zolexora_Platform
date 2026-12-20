import uuid
from typing import List, Literal, Optional
from datetime import datetime
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, desc

from app.db.session import get_db, rls_bypass
from app.auth.dependencies import AuthenticatedIdentity, invalidate_auth_caches, require_platform_admin
from app.core.websocket import ws_manager
from app.modules.identity.organisations.models import Organisation, OrganisationStatus
from app.modules.identity.organisations.membership_models import OrganisationMember
from app.modules.identity.organisations.schemas import ZOLEXORA_ORG_ID_PATTERN
from app.modules.core.platform.models import PlatformAuditLog, TenantQuota
from app.core.tenant_quotas import lock_tenant_quota

router = APIRouter(prefix="/api/v1/admin", tags=["Platform Admin Management"])


class AdminMeResponse(BaseModel):
    user_id: str
    email: Optional[str] = None
    role: str = "PLATFORM_ADMIN"


class QuotaSchema(BaseModel):
    tier: Literal["FREE", "STANDARD", "PRO", "ENTERPRISE"] = "STANDARD"
    max_members: int = 50
    max_vehicles: int = 100
    max_duties_per_month: int = 1000


class QuotaUpdateRequest(BaseModel):
    tier: Optional[Literal["FREE", "STANDARD", "PRO", "ENTERPRISE"]] = None
    max_members: Optional[int] = Field(None, ge=1, le=10000)
    max_vehicles: Optional[int] = Field(None, ge=1, le=50000)
    max_duties_per_month: Optional[int] = Field(None, ge=1, le=1000000)

    @model_validator(mode="after")
    def require_an_update(self):
        if all(value is None for value in self.model_dump().values()):
            raise ValueError("At least one quota value must be provided")
        return self


class MemberItem(BaseModel):
    id: str
    organisation_id: str
    user_id: str
    status: str
    is_creator: bool
    is_commander: bool
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class AdminOrganisationResponse(BaseModel):
    id: str
    name: str
    organisation_type: str
    workspace_type: str = "SERVICE_PROVIDER"
    status: str
    created_at: datetime
    updated_at: datetime
    member_count: int = 0
    zolexora_org_id: Optional[str] = None
    quota: Optional[QuotaSchema] = None


class AdminOrganisationPage(BaseModel):
    items: List[AdminOrganisationResponse]
    total: int
    limit: int
    offset: int


class AdminMemberItem(MemberItem):
    organisation_name: str
    organisation_status: str


class AdminMemberPage(BaseModel):
    items: List[AdminMemberItem]
    total: int
    limit: int
    offset: int


class PlatformStatsResponse(BaseModel):
    total_tenants: int
    active_tenants: int
    suspended_tenants: int
    total_members: int


@router.get("/me", response_model=AdminMeResponse)
async def get_admin_me(
    admin: AuthenticatedIdentity = Depends(require_platform_admin),
):
    return AdminMeResponse(
        user_id=str(admin.id),
        email=admin.email,
        role="PLATFORM_ADMIN",
    )


@router.get("/stats", response_model=PlatformStatsResponse)
async def get_platform_stats(
    db: AsyncSession = Depends(get_db),
    admin: AuthenticatedIdentity = Depends(require_platform_admin),
):
    async with rls_bypass(db):
        total_res = await db.execute(select(func.count(Organisation.id)))
        total_tenants = total_res.scalar() or 0

        active_res = await db.execute(select(func.count(Organisation.id)).where(Organisation.status == OrganisationStatus.ACTIVE))
        active_tenants = active_res.scalar() or 0

        suspended_res = await db.execute(select(func.count(Organisation.id)).where(Organisation.status == OrganisationStatus.SUSPENDED))
        suspended_tenants = suspended_res.scalar() or 0

        members_res = await db.execute(select(func.count(OrganisationMember.id)))
        total_members = members_res.scalar() or 0

    return PlatformStatsResponse(
        total_tenants=total_tenants,
        active_tenants=active_tenants,
        suspended_tenants=suspended_tenants,
        total_members=total_members,
    )


@router.get("/organisations", response_model=AdminOrganisationPage)
async def list_admin_organisations(
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    search: Optional[str] = Query(None, min_length=1, max_length=120),
    status_filter: Optional[OrganisationStatus] = Query(None, alias="status"),
    db: AsyncSession = Depends(get_db),
    admin: AuthenticatedIdentity = Depends(require_platform_admin),
):
    filters = []
    if search and search.strip():
        pattern = f"%{search.strip()}%"
        filters.append((Organisation.name.ilike(pattern)) | (Organisation.organisation_type.ilike(pattern)))
    if status_filter is not None:
        filters.append(Organisation.status == status_filter)

    async with rls_bypass(db):
        total = (await db.execute(
            select(func.count(Organisation.id)).where(*filters)
        )).scalar_one()
        orgs_query = await db.execute(
            select(Organisation)
            .where(*filters)
            .order_by(desc(Organisation.created_at), desc(Organisation.id))
            .offset(offset)
            .limit(limit)
        )
        organisations = orgs_query.scalars().all()
        org_ids = [org.id for org in organisations]

        counts_map = {}
        quotas_map = {}
        if org_ids:
            counts_query = await db.execute(
                select(OrganisationMember.organisation_id, func.count(OrganisationMember.id))
                .where(OrganisationMember.organisation_id.in_(org_ids))
                .group_by(OrganisationMember.organisation_id)
            )
            counts_map = dict(counts_query.all())

            quotas_query = await db.execute(
                select(TenantQuota).where(TenantQuota.organisation_id.in_(org_ids))
            )
            quotas_map = {q.organisation_id: q for q in quotas_query.scalars().all()}

    response = []
    for org in organisations:
        quota_obj = quotas_map.get(org.id)
        quota_data = (
            QuotaSchema(
                tier=quota_obj.tier,
                max_members=quota_obj.max_members,
                max_vehicles=quota_obj.max_vehicles,
                max_duties_per_month=quota_obj.max_duties_per_month,
            )
            if quota_obj
            else QuotaSchema()
        )

        response.append(
            AdminOrganisationResponse(
                id=str(org.id),
                name=org.name,
                organisation_type=org.organisation_type,
                workspace_type=org.workspace_type.value if hasattr(org.workspace_type, "value") else str(org.workspace_type),
                status=org.status.value if hasattr(org.status, "value") else str(org.status),
                created_at=org.created_at,
                updated_at=org.updated_at,
                member_count=counts_map.get(org.id, 0),
                zolexora_org_id=org.zolexora_org_id,
                quota=quota_data,
            )
        )

    return AdminOrganisationPage(items=response, total=total, limit=limit, offset=offset)


@router.get("/members", response_model=AdminMemberPage)
async def list_admin_members(
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db),
    admin: AuthenticatedIdentity = Depends(require_platform_admin),
):
    async with rls_bypass(db):
        total = (await db.execute(select(func.count(OrganisationMember.id)))).scalar_one()
        rows = (await db.execute(
            select(OrganisationMember, Organisation.name, Organisation.status)
            .join(Organisation, Organisation.id == OrganisationMember.organisation_id)
            .order_by(desc(OrganisationMember.created_at), desc(OrganisationMember.id))
            .offset(offset)
            .limit(limit)
        )).all()
    items = [
        AdminMemberItem(
            id=str(member.id),
            organisation_id=str(member.organisation_id),
            organisation_name=org_name,
            organisation_status=org_status.value if hasattr(org_status, "value") else str(org_status),
            user_id=str(member.user_id),
            status=member.status.value if hasattr(member.status, "value") else str(member.status),
            is_creator=member.is_creator,
            is_commander=member.is_commander,
            created_at=member.created_at,
        )
        for member, org_name, org_status in rows
    ]
    return AdminMemberPage(items=items, total=total, limit=limit, offset=offset)


class ZolexoraOrgLink(BaseModel):
    # org handle (e.g. org@zolexora.com) from the auth service; null unlinks
    zolexora_org_id: Optional[str] = Field(None, min_length=3, max_length=64, pattern=ZOLEXORA_ORG_ID_PATTERN)


@router.put("/organisations/{organisation_id}/zolexora-org")
async def link_zolexora_org(
    organisation_id: uuid.UUID,
    body: ZolexoraOrgLink,
    db: AsyncSession = Depends(get_db),
    admin: AuthenticatedIdentity = Depends(require_platform_admin),
):
    """Employees of the given auth-service organisation sign in to this FleetCores workspace."""
    async with rls_bypass(db):
        org = (await db.execute(select(Organisation).where(Organisation.id == organisation_id))).scalar_one_or_none()
        if not org:
            raise HTTPException(status_code=404, detail="Organisation not found")
        normalized_zx_org_id = body.zolexora_org_id.strip().upper() if body.zolexora_org_id else None
        if normalized_zx_org_id:
            taken = (await db.execute(
                select(Organisation.id).where(func.upper(Organisation.zolexora_org_id) == normalized_zx_org_id, Organisation.id != org.id)
            )).scalar()
            if taken:
                raise HTTPException(status_code=409, detail="That Zolexora organisation is already linked to another workspace")
        org.zolexora_org_id = normalized_zx_org_id
        db.add(PlatformAuditLog(
            user_id=admin.id,
            organisation_id=org.id,
            event_type="ORGANISATION_ZOLEXORA_LINKED",
            entity_type="organisations",
            entity_id=str(org.id),
            payload=f"Linked '{org.name}' to Zolexora organisation {normalized_zx_org_id or '(none)'}",
        ))
        await db.flush()
    await db.commit()
    invalidate_auth_caches(org_id=organisation_id)
    return {"id": str(org.id), "zolexora_org_id": org.zolexora_org_id}


@router.post("/organisations/{organisation_id}/suspend")
async def suspend_organisation(
    organisation_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    admin: AuthenticatedIdentity = Depends(require_platform_admin),
):
    async with rls_bypass(db):
        query = await db.execute(select(Organisation).where(Organisation.id == organisation_id))
        org = query.scalar_one_or_none()
        if not org:
            raise HTTPException(status_code=404, detail="Organisation not found")

        org.status = OrganisationStatus.SUSPENDED

        audit = PlatformAuditLog(
            user_id=admin.id,
            organisation_id=org.id,
            event_type="ORGANISATION_SUSPENDED",
            entity_type="organisations",
            entity_id=str(org.id),
            payload=f"Suspended organisation '{org.name}' ({org.id})",
        )
        db.add(audit)
        await db.flush()
    await db.commit()
    invalidate_auth_caches(org_id=organisation_id)
    await ws_manager.disconnect_org(organisation_id)

    return {"message": f"Organisation '{org.name}' has been suspended successfully."}


@router.post("/organisations/{organisation_id}/activate")
async def activate_organisation(
    organisation_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    admin: AuthenticatedIdentity = Depends(require_platform_admin),
):
    async with rls_bypass(db):
        query = await db.execute(select(Organisation).where(Organisation.id == organisation_id))
        org = query.scalar_one_or_none()
        if not org:
            raise HTTPException(status_code=404, detail="Organisation not found")

        org.status = OrganisationStatus.ACTIVE

        audit = PlatformAuditLog(
            user_id=admin.id,
            organisation_id=org.id,
            event_type="ORGANISATION_ACTIVATED",
            entity_type="organisations",
            entity_id=str(org.id),
            payload=f"Activated organisation '{org.name}' ({org.id})",
        )
        db.add(audit)
        await db.flush()
    await db.commit()
    invalidate_auth_caches(org_id=organisation_id)

    return {"message": f"Organisation '{org.name}' has been activated successfully."}


@router.get("/organisations/{organisation_id}/quota", response_model=QuotaSchema)
async def get_organisation_quota(
    organisation_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    admin: AuthenticatedIdentity = Depends(require_platform_admin),
):
    async with rls_bypass(db):
        query = await db.execute(select(TenantQuota).where(TenantQuota.organisation_id == organisation_id))
        quota = query.scalar_one_or_none()
    if not quota:
        return QuotaSchema()

    return QuotaSchema(
        tier=quota.tier,
        max_members=quota.max_members,
        max_vehicles=quota.max_vehicles,
        max_duties_per_month=quota.max_duties_per_month,
    )


@router.put("/organisations/{organisation_id}/quota", response_model=QuotaSchema)
async def update_organisation_quota(
    organisation_id: uuid.UUID,
    req: QuotaUpdateRequest,
    db: AsyncSession = Depends(get_db),
    admin: AuthenticatedIdentity = Depends(require_platform_admin),
):
    async with rls_bypass(db):
        await lock_tenant_quota(db, organisation_id)
        org_query = await db.execute(
            select(Organisation).where(Organisation.id == organisation_id).with_for_update()
        )
        org = org_query.scalar_one_or_none()
        if not org:
            raise HTTPException(status_code=404, detail="Organisation not found")

        query = await db.execute(select(TenantQuota).where(TenantQuota.organisation_id == organisation_id))
        quota = query.scalar_one_or_none()

        if not quota:
            values = req.model_dump(exclude_none=True)
            quota = TenantQuota(
                organisation_id=organisation_id,
                tier=values.get("tier", "STANDARD"),
                max_members=values.get("max_members", 50),
                max_vehicles=values.get("max_vehicles", 100),
                max_duties_per_month=values.get("max_duties_per_month", 1000),
            )
            db.add(quota)
        else:
            for field, value in req.model_dump(exclude_none=True).items():
                setattr(quota, field, value)

        audit = PlatformAuditLog(
            user_id=admin.id,
            organisation_id=organisation_id,
            event_type="ORGANISATION_QUOTA_UPDATED",
            entity_type="tenant_quotas",
            entity_id=str(organisation_id),
            payload=(
                f"Updated quota for org {organisation_id}: tier={quota.tier}, "
                f"max_members={quota.max_members}, max_vehicles={quota.max_vehicles}, "
                f"max_duties_per_month={quota.max_duties_per_month}"
            ),
        )
        db.add(audit)
        await db.flush()
    await db.commit()

    return QuotaSchema(
        tier=quota.tier,
        max_members=quota.max_members,
        max_vehicles=quota.max_vehicles,
        max_duties_per_month=quota.max_duties_per_month,
    )
