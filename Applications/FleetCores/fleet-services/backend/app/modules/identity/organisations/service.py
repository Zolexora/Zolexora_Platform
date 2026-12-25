import datetime
import logging
import uuid
from fastapi import HTTPException, status
from sqlalchemy import func, select
from app.core.config import settings
from app.auth.dependencies import invalidate_auth_caches
from app.db.session import rls_bypass, set_tenant_context

from app.modules.core.platform.models import (
    TenantDatabaseRegistry,
    TenantMongodbRegistry,
    OrganisationDatabaseAssignment,
    OrganisationMongodbAssignment,
    OrganisationStorageAssignment,
    RegistryStatus,
    ProviderType,
    PlatformAuditLog,
)

from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.identity.organisations.models import Organisation, OrganisationStatus
from app.modules.identity.organisations.membership_models import OrganisationMember, MemberStatus
from app.modules.identity.roles.models import (
    OrganisationRole,
    OrganisationRoleVersion,
    RoleAssignment,
    RoleStatus,
)
from app.modules.identity.organisations.schemas import (
    MemberResponse,
    CommanderTransferRequest,
    OnboardingRequest,
    OnboardingResponse,
    OrganisationResponse,
)

logger = logging.getLogger(__name__)


async def complete_onboarding(
    user_id: uuid.UUID,
    req: OnboardingRequest,
    db: AsyncSession,
    ip_address: str | None = None,
    user_agent: str | None = None,
    zolexora_org_id: str | None = None,
) -> OnboardingResponse:
    # A public (Track 1) user may own several organisations: every call creates a new one.
    # For centralised ADR 0004/0005 business sessions, one FleetCores workspace links 1:1 to an org handle (e.g. org@zolexora.com).
    target_zx_org = zolexora_org_id
    if target_zx_org:
        async with rls_bypass(db):
            existing = (
                await db.execute(select(Organisation).where(func.upper(Organisation.zolexora_org_id) == target_zx_org.upper()))
            ).scalars().first()
        if existing:
            # Onboarding can be retried if the workspace commit succeeded but the browser
            # lost the response. Treat the existing linked workspace as the result and
            # ensure this verified business owner can resolve its membership afterward.
            await set_tenant_context(db, existing.id, user_id=user_id)
            member = (
                await db.execute(
                    select(OrganisationMember).where(
                        OrganisationMember.organisation_id == existing.id,
                        OrganisationMember.user_id == user_id,
                    )
                )
            ).scalars().first()
            if member is None:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="You are not a member of this workspace. Ask its Commander to invite you with a role.",
                )

            if not member.is_commander:
                assignment = (
                    await db.execute(
                        select(RoleAssignment.id)
                        .join(OrganisationRole, OrganisationRole.id == RoleAssignment.role_id)
                        .where(
                            RoleAssignment.organisation_id == existing.id,
                            RoleAssignment.member_id == member.id,
                            RoleAssignment.is_active.is_(True),
                            OrganisationRole.organisation_id == existing.id,
                            OrganisationRole.status == RoleStatus.ACTIVE,
                        )
                    )
                ).scalar_one_or_none()
                if assignment is None:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="This member has no active workspace role. Ask its Commander to assign a role before retrying.",
                    )

            if member.status != MemberStatus.ACTIVE:
                member.status = MemberStatus.ACTIVE
            role_code = "COMMANDER" if member.is_commander else "MEMBER"
            await db.commit()
            await db.refresh(existing)
            invalidate_auth_caches(org_id=existing.id, user_id=user_id)
            return OnboardingResponse(
                organisation=OrganisationResponse.model_validate(existing),
                role_code=role_code,
                message="Existing FleetCores workspace linked successfully",
            )

    org_id = uuid.uuid4()
    await set_tenant_context(db, org_id)  # every row below belongs to the new tenant
    
    # 1. Create Organisation first so foreign key references to organisation_id succeed
    org = Organisation(
        id=org_id,
        name=req.name.strip(),
        organisation_type=req.organisation_type.value,
        workspace_type=req.workspace_type,
        status=OrganisationStatus.ACTIVE, # In a fully asynchronous flow this would be PROVISIONING
        zolexora_org_id=target_zx_org,
    )
    db.add(org)
    await db.flush()

    # Create self-party identity (party_id == organisation_id) so same-org bookings keep full FK integrity.
    from app.modules.crm.clients.models import Party, PartyProfile

    db.add(Party(id=org_id, organisation_id=org_id, name=org.name))
    await db.flush()
    db.add(
        PartyProfile(
            id=org_id,
            organisation_id=org_id,
            is_client=False,
            is_vendor=False,
            is_self=True,
        )
    )
    await db.flush()

    # 2. Infrastructure Assignment (control-plane pool rows start unassigned -> use rls_bypass)
    async with rls_bypass(db):
        # Find an AVAILABLE D1/Postgres database
        d1_stmt = (
            select(TenantDatabaseRegistry)
            .where(TenantDatabaseRegistry.status == RegistryStatus.AVAILABLE)
            .with_for_update(skip_locked=True)
            .limit(1)
        )
        d1_res = await db.execute(d1_stmt)
        d1_db = d1_res.scalars().first()
        if not d1_db:
            d1_db = TenantDatabaseRegistry(
                id=uuid.uuid4(),
                provider=ProviderType.POSTGRESQL,
                database_identifier=f"zolexora-fleetcores-tenant-{org_id.hex[:8]}",
                database_name=f"fleetcores_tenant_{org_id.hex[:8]}",
                region="auto",
                status=RegistryStatus.AVAILABLE,
                schema_version=1,
                capacity_status="OPTIMAL",
            )
            db.add(d1_db)
            await db.flush()

        # Find an AVAILABLE MongoDB database
        mongo_stmt = (
            select(TenantMongodbRegistry)
            .where(TenantMongodbRegistry.status == RegistryStatus.AVAILABLE)
            .with_for_update(skip_locked=True)
            .limit(1)
        )
        mongo_res = await db.execute(mongo_stmt)
        mongo_db = mongo_res.scalars().first()
        if not mongo_db:
            mongo_db = TenantMongodbRegistry(
                id=uuid.uuid4(),
                provider=ProviderType.MONGODB,
                cluster_identifier="Zolexora-fleetcores",
                database_name=f"zolexora_fleetcores_tenant_{org_id.hex[:8]}",
                status=RegistryStatus.AVAILABLE,
                schema_version=1,
            )
            db.add(mongo_db)
            await db.flush()

        # Mark databases as assigned (now safe since org exists in organisations table)
        d1_db.status = RegistryStatus.ASSIGNED
        d1_db.assigned_organisation_id = org_id

        mongo_db.status = RegistryStatus.ASSIGNED
        await db.flush()

    # 4. Assign initial creator
    member = OrganisationMember(
        id=uuid.uuid4(),
        organisation_id=org_id,
        user_id=user_id,
        status=MemberStatus.ACTIVE,
        is_creator=True,
        is_commander=True,
    )
    db.add(member)
    
    # 4.5 Create Assignment Records
    d1_assignment = OrganisationDatabaseAssignment(
        id=uuid.uuid4(),
        organisation_id=org_id,
        database_registry_id=d1_db.id,
        assignment_status="ACTIVE",
        provisioning_status="READY"
    )
    db.add(d1_assignment)
    
    mongo_assignment = OrganisationMongodbAssignment(
        id=uuid.uuid4(),
        organisation_id=org_id,
        mongodb_registry_id=mongo_db.id,
        database_name=mongo_db.database_name,
        namespace_prefix=f"zolexora_tenant_{org_id}",
        status="ACTIVE"
    )
    db.add(mongo_assignment)
    
    storage_assignment = OrganisationStorageAssignment(
        id=uuid.uuid4(),
        organisation_id=org_id,
        cloudinary_folder_prefix=f"zolexora/organisations/{org_id}/",
        r2_bucket=settings.R2_BUCKET_NAME,
        r2_prefix=f"organisations/{org_id}/"
    )
    db.add(storage_assignment)

    # 5. Create Default Customization Definition
    from app.modules.core.customization.models import OrganisationApplication, ApplicationType, ApplicationStatus
    app_def = OrganisationApplication(
        id=uuid.uuid4(),
        organisation_id=org_id,
        application_type=ApplicationType.STANDARD,
        application_name=f"{req.name.strip()} FleetCores",
        application_version="1.0.0",
        status=ApplicationStatus.ACTIVE
    )
    db.add(app_def)

    # 6. Audit Log Entry
    # (assuming platform_audit_logs handles itself or we add one later)

    # Atomically commit everything
    await db.commit()
    await db.refresh(org)
    invalidate_auth_caches(org_id=org_id, user_id=user_id)

    logger.info(f"Organisation '{org.name}' ({org.id}) created by Commander ({user_id})")

    return OnboardingResponse(
        organisation=OrganisationResponse.model_validate(org),
        role_code="COMMANDER",
        message="Organisation workspace initialized successfully with Commander authority",
    )


async def get_organisation_by_id(
    org_id: uuid.UUID,
    user_id: uuid.UUID,
    db: AsyncSession,
) -> OrganisationResponse:
    stmt = (
        select(Organisation)
        .join(OrganisationMember, OrganisationMember.organisation_id == Organisation.id)
        .where(
            Organisation.id == org_id,
            OrganisationMember.user_id == user_id,
            OrganisationMember.status == MemberStatus.ACTIVE,
        )
    )
    org = (await db.execute(stmt)).scalars().first()
    if not org:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: You do not belong to this organisation",
        )

    return OrganisationResponse.model_validate(org)


async def list_organisation_members(
    org_id: uuid.UUID,
    db: AsyncSession,
) -> list[MemberResponse]:
    stmt = (
        select(OrganisationMember)
        .where(OrganisationMember.organisation_id == org_id)
        .order_by(OrganisationMember.created_at.asc())
    )
    res = await db.execute(stmt)
    rows = res.scalars().all()

    members = []
    for member in rows:
        members.append(
            MemberResponse(
                id=member.id,
                organisation_id=member.organisation_id,
                user_id=member.user_id,
                status=member.status,
                created_at=member.created_at,
                is_creator=member.is_creator,
                is_commander=member.is_commander,
            )
        )
    return members


async def transfer_commander(
    org_id: uuid.UUID,
    current_commander_id: uuid.UUID,
    req: CommanderTransferRequest,
    db: AsyncSession,
) -> dict:
    # Validate old commander
    stmt_old = select(OrganisationMember).where(
        OrganisationMember.organisation_id == org_id,
        OrganisationMember.user_id == current_commander_id,
        OrganisationMember.status == MemberStatus.ACTIVE,
    ).with_for_update()
    res_old = await db.execute(stmt_old)
    old_commander = res_old.scalars().first()
    
    if not old_commander or not old_commander.is_commander:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You are not the active commander of this organisation."
        )

    # Validate new commander
    stmt_new = select(OrganisationMember).where(
        OrganisationMember.organisation_id == org_id,
        OrganisationMember.user_id == req.new_commander_user_id,
        OrganisationMember.status == MemberStatus.ACTIVE,
    ).with_for_update()
    res_new = await db.execute(stmt_new)
    new_commander = res_new.scalars().first()
    
    if not new_commander:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The target user is not an active member of this organisation."
        )
        
    if old_commander.id == new_commander.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot transfer commander authority to yourself."
        )

    role = (
        await db.execute(
            select(OrganisationRole).where(
                OrganisationRole.id == req.former_commander_role_id,
                OrganisationRole.organisation_id == org_id,
            )
        )
    ).scalar_one_or_none()
    if not role:
        raise HTTPException(status_code=404, detail="Former Commander's role was not found in this organisation.")
    if role.status == RoleStatus.ARCHIVED:
        raise HTTPException(status_code=409, detail="Former Commander cannot be assigned an archived role.")

    role_version = (
        await db.execute(
            select(OrganisationRoleVersion).where(
                OrganisationRoleVersion.role_id == role.id,
                OrganisationRoleVersion.version_number == role.current_version,
            )
        )
    ).scalar_one_or_none()
    if not role_version:
        raise HTTPException(status_code=500, detail="Former Commander's role version integrity error.")

    existing_assignment = (
        await db.execute(
            select(RoleAssignment)
            .where(
                RoleAssignment.organisation_id == org_id,
                RoleAssignment.member_id == old_commander.id,
                RoleAssignment.is_active.is_(True),
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if existing_assignment:
        existing_assignment.is_active = False
        # Flush deactivation before inserting the replacement active row so
        # Postgres never sees two is_active=true rows on uq_active_role_assignment.
        await db.flush()

    new_assignment = RoleAssignment(
        id=uuid.uuid4(),
        organisation_id=org_id,
        member_id=old_commander.id,
        role_id=role.id,
        role_version_id=role_version.id,
        assigned_by_user_id=current_commander_id,
        is_active=True,
    )
    db.add(new_assignment)

    # Atomically transfer
    old_commander.is_commander = False
    await db.flush()  # one commander per org (unique index): demote before promoting
    new_commander.is_commander = True
    
    # Audit log
    audit = PlatformAuditLog(
        id=uuid.uuid4(),
        organisation_id=org_id,
        user_id=current_commander_id,
        event_type="COMMANDER_TRANSFERRED",
        entity_type="ORGANISATION",
        entity_id=str(org_id),
        payload=str({
            "old_commander_user_id": str(current_commander_id),
            "new_commander_user_id": str(req.new_commander_user_id),
            "former_commander_role_id": str(role.id),
            "former_commander_role_name": role.name,
        })
    )
    db.add(audit)
    
    await db.commit()
    invalidate_auth_caches(org_id=org_id)
    
    return {"message": "Commander authority transferred successfully"}
