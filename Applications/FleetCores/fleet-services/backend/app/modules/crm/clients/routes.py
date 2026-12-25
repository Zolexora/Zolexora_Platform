import uuid
from typing import List, Optional
from fastapi import APIRouter, Depends, Query, Request, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from app.db.session import get_db
from app.modules.crm.clients.models import Party
from app.auth.dependencies import (
    get_tenant_context,
    get_current_user,
    get_org_context,
    OrgContext,
    AuthenticatedUser,
    require_permission,
    require_any_permission,
)
from app.core.tenant import TenantContext
from app.modules.operations.access_scope import (
    client_scope_clause,
    ensure_client_access,
    ensure_operating_unit_access,
    resolve_operational_scope,
)
from app.modules.crm.clients.schemas import (
    ClientCreate, ClientUpdate, ClientResponse,
    ClientBulkCreateRequest, ClientBulkCreateResponse,
    ClientLocationCreate, ClientLocationUpdate, ClientLocationResponse,
    ClientOURelationshipRequest, ClientOURelationshipResponse,
    ClientLocationTransferRequest, ClientLocationOUHistoryResponse
)
from app.modules.crm.clients.service import ClientService

router = APIRouter(prefix="/api/v1/crm/clients", tags=["Clients"])
parties_router = APIRouter(prefix="/api/v1/crm/parties", tags=["Parties"])


@parties_router.get(
    "",
    dependencies=[
        Depends(
            require_any_permission(
                "crm.clients.view",
                "crm.vendors.view",
                "operations.bookings.view",
                "operations.bookings.create",
                "operations.bookings.edit",
                "finance.rate_cards.view",
                "finance.rate_cards.create",
                "finance.rate_cards.edit",
                "finance.billing.view",
            )
        )
    ],
)
async def list_parties(
    search: Optional[str] = Query(None, min_length=1, max_length=100),
    skip: int = Query(0, ge=0),
    limit: int = Query(200, ge=1, le=500),
    ctx: OrgContext = Depends(get_org_context),
):
    stmt = select(Party).where(Party.organisation_id == ctx.organisation_id)
    if search:
        term = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                Party.name.ilike(term),
                Party.phone.ilike(term),
                Party.gstin.ilike(term),
                Party.zolexora_id.ilike(term),
                Party.client_code.ilike(term),
                Party.vendor_code.ilike(term),
            )
        )
    rows = (await ctx.db.execute(stmt.order_by(Party.name.asc()).offset(skip).limit(limit))).scalars().all()
    return [
        {
            "id": p.id,
            "name": p.name,
            "zolexora_id": p.zolexora_id,
            "client_code": p.client_code,
            "vendor_code": p.vendor_code,
            "is_client": p.is_client,
            "is_vendor": p.is_vendor,
            "is_self": p.is_self,
            "phone": p.phone,
            "email": p.email,
            "gstin": p.gstin,
        }
        for p in rows
    ]

def get_client_service(
    request: Request,
    db: AsyncSession = Depends(get_db),
    tenant: TenantContext = Depends(get_tenant_context),
    user: AuthenticatedUser = Depends(get_current_user),
) -> ClientService:
    auth_header = request.headers.get("authorization") or ""
    token = auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else None
    return ClientService(db, tenant, user.id, auth_token=token)

@router.get("", response_model=List[ClientResponse], dependencies=[Depends(require_any_permission("crm.clients.view", "operations.bookings.view", "operations.bookings.create", "operations.bookings.edit", "operations.duties.view", "operations.duties.create", "operations.dispatch.view", "finance.rate_cards.view", "finance.rate_cards.create", "finance.rate_cards.edit", "identity.users.manage", "compliance.view"))])
async def list_clients(
    search: Optional[str] = Query(None, min_length=1, max_length=100),
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    service: ClientService = Depends(get_client_service),
    ctx: OrgContext = Depends(get_org_context),
):
    scope = await resolve_operational_scope(ctx, ctx.db)
    clause = client_scope_clause(scope, ctx.organisation_id)
    return await service.list_clients(search=search, scope_clause=clause, skip=skip, limit=limit)

@router.post("", response_model=ClientResponse, status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_any_permission("crm.clients.create", "identity.users.manage"))])
async def create_client(data: ClientCreate, service: ClientService = Depends(get_client_service)):
    return await service.create_client(data)

@router.post("/bulk", response_model=ClientBulkCreateResponse, status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_any_permission("crm.clients.create", "identity.users.manage"))])
async def bulk_create_clients(data: ClientBulkCreateRequest, service: ClientService = Depends(get_client_service)):
    return await service.bulk_create_clients(data.clients)

@router.get("/{client_id}", response_model=ClientResponse, dependencies=[Depends(require_any_permission("crm.clients.view", "operations.bookings.view", "operations.bookings.create", "operations.bookings.edit", "operations.duties.view", "operations.duties.create", "operations.dispatch.view", "finance.rate_cards.view", "finance.rate_cards.create", "finance.rate_cards.edit", "identity.users.manage", "compliance.view"))])
async def get_client(
    client_id: uuid.UUID,
    service: ClientService = Depends(get_client_service),
    ctx: OrgContext = Depends(get_org_context),
):
    client = await service.get_client(client_id)
    await ensure_client_access(ctx, ctx.db, client.id)
    return client

@router.patch("/{client_id}", response_model=ClientResponse, dependencies=[Depends(require_any_permission("crm.clients.edit", "compliance.verify", "identity.users.manage"))])
async def update_client(
    client_id: uuid.UUID,
    data: ClientUpdate,
    service: ClientService = Depends(get_client_service),
    ctx: OrgContext = Depends(get_org_context),
):
    await ensure_client_access(ctx, ctx.db, client_id)
    return await service.update_client(client_id, data)

# Client Locations
@router.get("/{client_id}/locations", response_model=List[ClientLocationResponse], dependencies=[Depends(require_any_permission("crm.clients.view", "operations.bookings.view"))])
async def list_locations(
    client_id: uuid.UUID,
    service: ClientService = Depends(get_client_service),
    ctx: OrgContext = Depends(get_org_context),
):
    await ensure_client_access(ctx, ctx.db, client_id)
    return await service.list_locations(client_id)

@router.post("/{client_id}/locations", response_model=ClientLocationResponse, status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_any_permission("crm.clients.create", "crm.clients.edit", "identity.users.manage"))])
async def create_location(
    client_id: uuid.UUID,
    data: ClientLocationCreate,
    service: ClientService = Depends(get_client_service),
    ctx: OrgContext = Depends(get_org_context),
):
    scope = await ensure_client_access(ctx, ctx.db, client_id)
    if scope.is_ou_restricted and data.operating_unit_id is not None:
        await ensure_operating_unit_access(scope, data.operating_unit_id)
    return await service.create_location(client_id, data)

@router.get("/{client_id}/locations/{location_id}", response_model=ClientLocationResponse, dependencies=[Depends(require_any_permission("crm.clients.view", "operations.bookings.view"))])
async def get_location(
    client_id: uuid.UUID,
    location_id: uuid.UUID,
    service: ClientService = Depends(get_client_service),
    ctx: OrgContext = Depends(get_org_context),
):
    await ensure_client_access(ctx, ctx.db, client_id)
    return await service.get_location(client_id, location_id)

@router.patch("/{client_id}/locations/{location_id}", response_model=ClientLocationResponse, dependencies=[Depends(require_any_permission("crm.clients.edit", "compliance.verify"))])
async def update_location(
    client_id: uuid.UUID,
    location_id: uuid.UUID,
    data: ClientLocationUpdate,
    service: ClientService = Depends(get_client_service),
    ctx: OrgContext = Depends(get_org_context),
):
    await ensure_client_access(ctx, ctx.db, client_id)
    return await service.update_location(client_id, location_id, data)

# Transfers & History
@router.post("/{client_id}/locations/{location_id}/transfer", response_model=ClientLocationResponse, dependencies=[Depends(require_any_permission("crm.clients.edit", "identity.users.manage"))])
async def transfer_location(
    client_id: uuid.UUID,
    location_id: uuid.UUID,
    data: ClientLocationTransferRequest,
    service: ClientService = Depends(get_client_service),
    ctx: OrgContext = Depends(get_org_context),
):
    scope = await ensure_client_access(ctx, ctx.db, client_id)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, data.new_operating_unit_id)
    return await service.transfer_location(client_id, location_id, data)

@router.get("/{client_id}/locations/{location_id}/history", response_model=List[ClientLocationOUHistoryResponse], dependencies=[Depends(require_permission("crm.clients.view"))])
async def get_location_history(
    client_id: uuid.UUID,
    location_id: uuid.UUID,
    service: ClientService = Depends(get_client_service),
    ctx: OrgContext = Depends(get_org_context),
):
    await ensure_client_access(ctx, ctx.db, client_id)
    return await service.list_location_history(client_id, location_id)

# Relationships
@router.get("/{client_id}/operating-units", response_model=List[ClientOURelationshipResponse], dependencies=[Depends(require_permission("crm.clients.view"))])
async def list_ou_relationships(
    client_id: uuid.UUID,
    service: ClientService = Depends(get_client_service),
    ctx: OrgContext = Depends(get_org_context),
):
    await ensure_client_access(ctx, ctx.db, client_id)
    return await service.list_ou_relationships(client_id)

@router.post("/{client_id}/operating-units", response_model=ClientOURelationshipResponse, dependencies=[Depends(require_any_permission("crm.clients.edit", "identity.users.manage"))])
async def add_ou_relationship(
    client_id: uuid.UUID,
    data: ClientOURelationshipRequest,
    service: ClientService = Depends(get_client_service),
    ctx: OrgContext = Depends(get_org_context),
):
    scope = await ensure_client_access(ctx, ctx.db, client_id)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, data.operating_unit_id)
    return await service.add_ou_relationship(client_id, data)

@router.delete("/{client_id}/operating-units/{ou_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_any_permission("crm.clients.edit", "identity.users.manage"))])
async def remove_ou_relationship(
    client_id: uuid.UUID,
    ou_id: uuid.UUID,
    service: ClientService = Depends(get_client_service),
    ctx: OrgContext = Depends(get_org_context),
):
    scope = await ensure_client_access(ctx, ctx.db, client_id)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, ou_id)
    await service.remove_ou_relationship(client_id, ou_id)
