import datetime
import re
import uuid
from typing import Any, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Boolean, DateTime, ForeignKey, ForeignKeyConstraint, Index, String, Text, UniqueConstraint, Uuid, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.auth.dependencies import OrgContext, require_org_permission, require_org_any_permission
from app.db.base import Base
from app.modules.crm.clients.models import Client
from app.modules.operations.booking_field_schemas.schemas import CustomFieldDefinition, StandardFieldRule
from app.modules.operations.operating_units.models import OperatingUnit, OperatingUnitStatus


SERVICE_CONFIGURABLE_BOOKING_FIELDS = frozenset({
    "duty_start_time",
    "duty_end_time",
    "route_info",
    "intermediate_stops",
    "vehicle_requirements",
    "driver_requirements",
    "operational_instructions",
    "eway_bill_number",
    "eway_bill_valid_until",
    "escort_required",
    "escort_guard_name",
    "boarding_pin",
})


def _now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


class OrganisationService(Base):
    __tablename__ = "organisation_services"
    __table_args__ = (
        UniqueConstraint("organisation_id", "code", name="uq_org_services_org_code"),
        Index("ix_organisation_services_organisation_id", "organisation_id"),
        Index("ix_organisation_services_operating_unit_id", "operating_unit_id"),
        ForeignKeyConstraint(
            ["operating_unit_id", "organisation_id"],
            ["operating_units.id", "operating_units.organisation_id"],
            name="fk_organisation_services_ou_org",
            ondelete="RESTRICT",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False
    )
    operating_unit_id: Mapped[Optional[uuid.UUID]] = mapped_column(Uuid, nullable=True)
    client_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        Uuid, ForeignKey("clients.id", ondelete="RESTRICT"), nullable=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    service_category: Mapped[str] = mapped_column(String(16), nullable=False, default="PASSENGER")
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    standard_fields: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    custom_fields: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime.datetime] = mapped_column(DateTime(True), default=_now, nullable=False)
    updated_at: Mapped[datetime.datetime] = mapped_column(DateTime(True), default=_now, onupdate=_now, nullable=False)


class ServiceCatalogCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    service_category: str = Field(default="PASSENGER", pattern="^(PASSENGER|CARGO)$")
    description: Optional[str] = None
    operating_unit_id: uuid.UUID
    client_id: Optional[uuid.UUID] = None
    standard_fields: dict[str, StandardFieldRule] = Field(default_factory=dict)
    custom_fields: list[CustomFieldDefinition] = Field(default_factory=list)
    is_active: bool = True


class ServiceCatalogUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=2, max_length=120)
    service_category: Optional[str] = Field(None, pattern="^(PASSENGER|CARGO)$")
    description: Optional[str] = None
    operating_unit_id: Optional[uuid.UUID] = None
    client_id: Optional[uuid.UUID] = None
    standard_fields: Optional[dict[str, StandardFieldRule]] = None
    custom_fields: Optional[list[CustomFieldDefinition]] = None
    is_active: Optional[bool] = None


class ServiceCatalogResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organisation_id: uuid.UUID
    operating_unit_id: Optional[uuid.UUID] = None
    client_id: Optional[uuid.UUID] = None
    name: str
    code: str
    service_category: str
    description: Optional[str] = None
    standard_fields: dict[str, StandardFieldRule] = Field(default_factory=dict)
    custom_fields: list[dict[str, Any]] = Field(default_factory=list)
    is_active: bool
    created_at: datetime.datetime
    updated_at: datetime.datetime


def _slug_code(name: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9]+", "_", name.strip()).strip("_").upper()
    return (cleaned or f"SVC_{uuid.uuid4().hex[:6].upper()}")[:64]


def _validate_standard_fields(fields: dict[str, StandardFieldRule]) -> dict[str, StandardFieldRule]:
    from app.modules.operations.booking_field_schemas.master_sheet import get_service_configurable_jsonb_paths

    cleaned = {k: v for k, v in fields.items() if k != "rate_card_version"}
    allowed = SERVICE_CONFIGURABLE_BOOKING_FIELDS | get_service_configurable_jsonb_paths()
    unknown = set(cleaned) - allowed
    if unknown:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Unknown service booking field(s): {', '.join(sorted(unknown))}",
        )
    return cleaned


router = APIRouter(prefix="/api/v1/services", tags=["Our Services"])


@router.get("", response_model=list[ServiceCatalogResponse])
async def list_services(
    active_only: bool = Query(False),
    service_category: Optional[str] = Query(None),
    operating_unit_id: Optional[uuid.UUID] = Query(None),
    client_id: Optional[uuid.UUID] = Query(None),
    ctx: OrgContext = Depends(require_org_any_permission("operations.services.view", "operations.bookings.view", "operations.bookings.create", "finance.rate_cards.view")),
):
    stmt = select(OrganisationService).where(
        OrganisationService.organisation_id == ctx.organisation_id
    )
    if active_only:
        stmt = stmt.where(OrganisationService.is_active == True)  # noqa: E712
    if service_category:
        stmt = stmt.where(OrganisationService.service_category == service_category.upper())
    if operating_unit_id:
        stmt = stmt.where(or_(OrganisationService.operating_unit_id == operating_unit_id, OrganisationService.operating_unit_id.is_(None)))
    if client_id:
        stmt = stmt.where(or_(OrganisationService.client_id == client_id, OrganisationService.client_id.is_(None)))
    stmt = stmt.order_by(OrganisationService.name.asc())
    rows = (await ctx.db.execute(stmt)).scalars().all()
    return [ServiceCatalogResponse.model_validate(r) for r in rows]


async def _ensure_unique_name(
    ctx: OrgContext,
    name: str,
    exclude_id: Optional[uuid.UUID] = None,
) -> None:
    stmt = select(OrganisationService.id).where(
        OrganisationService.organisation_id == ctx.organisation_id,
        func.lower(func.trim(OrganisationService.name)) == name.strip().lower(),
    )
    if exclude_id is not None:
        stmt = stmt.where(OrganisationService.id != exclude_id)
    if (await ctx.db.execute(stmt)).scalar():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Service '{name.strip()}' already exists.",
        )


async def _ensure_client(ctx: OrgContext, client_id: Optional[uuid.UUID]) -> None:
    if client_id is None:
        return
    exists = (await ctx.db.execute(
        select(Client.id).where(Client.id == client_id, Client.organisation_id == ctx.organisation_id)
    )).scalar_one_or_none()
    if exists is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found")


async def _ensure_operating_unit(ctx: OrgContext, operating_unit_id: uuid.UUID) -> None:
    ou = (await ctx.db.execute(
        select(OperatingUnit).where(
            OperatingUnit.id == operating_unit_id,
            OperatingUnit.organisation_id == ctx.organisation_id,
        )
    )).scalars().first()
    if ou is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Operating unit not found")
    if ou.status != OperatingUnitStatus.ACTIVE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Selected operating unit is not active",
        )


async def _resolve_service_custom_fields(
    ctx: OrgContext,
    fields: list[CustomFieldDefinition],
    *,
    service_category: str = "PASSENGER",
) -> list[dict]:
    """Validate that service custom columns come from Master Sheet and inherit Master Sheet metadata."""
    if not fields:
        return []
    from app.modules.operations.booking_field_schemas.master_sheet import get_master_sheet_custom_columns

    master_columns = await get_master_sheet_custom_columns(ctx.db, ctx.organisation_id, category=service_category)
    missing = [f.key for f in fields if f.key not in master_columns]
    if missing:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Column(s) must be defined in Configure Master Sheet first: {', '.join(missing)}",
        )
    resolved: list[dict] = []
    for f in fields:
        master_def = master_columns[f.key]
        requested_mode = f.field_mode or ("REQUIRED" if f.required else "OPTIONAL")
        if master_def.rate_card_role == "VALUE_STORING" or master_def.field_mode == "CALCULATED" or requested_mode == "CALCULATED":
            if master_def.type != "number":
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Calculated column '{master_def.label}' must be numeric in Master Sheet.",
                )
            mode = "CALCULATED" if (master_def.rate_card_role == "VALUE_STORING" or master_def.field_mode == "CALCULATED") else requested_mode
        elif master_def.rate_card_role == "CALCULATE_VALUE":
            mode = "OPTIONAL"
        else:
            mode = "REQUIRED" if requested_mode == "REQUIRED" else "OPTIONAL"
        merged = master_def.model_copy(update={
            "field_mode": mode,
            "required": mode == "REQUIRED",
        })
        resolved.append(merged.model_dump(exclude={"locked"}))
    return resolved


@router.post("", response_model=ServiceCatalogResponse, status_code=status.HTTP_201_CREATED)
async def create_service(
    req: ServiceCatalogCreate,
    ctx: OrgContext = Depends(require_org_permission("operations.services.create")),
):
    clean_name = req.name.strip()
    await _ensure_unique_name(ctx, clean_name)
    await _ensure_operating_unit(ctx, req.operating_unit_id)
    await _ensure_client(ctx, req.client_id)
    custom_fields = await _resolve_service_custom_fields(
        ctx,
        req.custom_fields,
        service_category=req.service_category.upper(),
    )
    # Service codes are system-owned stable identifiers derived at creation.
    code = _slug_code(clean_name)
    svc = OrganisationService(
        organisation_id=ctx.organisation_id,
        operating_unit_id=req.operating_unit_id,
        client_id=req.client_id,
        name=clean_name,
        code=code,
        service_category=req.service_category.upper(),
        description=req.description.strip() if req.description else None,
        standard_fields=_validate_standard_fields(req.standard_fields),
        custom_fields=custom_fields,
        is_active=req.is_active,
    )
    ctx.db.add(svc)
    try:
        await ctx.db.commit()
    except IntegrityError:
        await ctx.db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Service '{clean_name}' or code '{code}' already exists.",
        )
    await ctx.db.refresh(svc)
    return ServiceCatalogResponse.model_validate(svc)


@router.patch("/{service_id}", response_model=ServiceCatalogResponse)
async def update_service(
    service_id: uuid.UUID,
    req: ServiceCatalogUpdate,
    ctx: OrgContext = Depends(require_org_permission("operations.services.edit")),
):
    svc = (
        await ctx.db.execute(
            select(OrganisationService).where(
                OrganisationService.id == service_id,
                OrganisationService.organisation_id == ctx.organisation_id,
            )
        )
    ).scalars().first()
    if not svc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Service not found")
    if req.name is not None:
        clean_name = req.name.strip()
        await _ensure_unique_name(ctx, clean_name, exclude_id=svc.id)
        svc.name = clean_name
    if req.service_category is not None:
        svc.service_category = req.service_category.upper()
    if req.description is not None:
        svc.description = req.description.strip() or None
    if req.operating_unit_id is not None:
        await _ensure_operating_unit(ctx, req.operating_unit_id)
        svc.operating_unit_id = req.operating_unit_id
    if req.client_id is not None:
        await _ensure_client(ctx, req.client_id)
        svc.client_id = req.client_id
    if req.standard_fields is not None:
        svc.standard_fields = _validate_standard_fields(req.standard_fields)
    if req.custom_fields is not None:
        svc.custom_fields = await _resolve_service_custom_fields(
            ctx,
            req.custom_fields,
            service_category=svc.service_category,
        )
    if req.is_active is not None:
        svc.is_active = req.is_active
    try:
        await ctx.db.commit()
    except IntegrityError:
        await ctx.db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A service with this name already exists.",
        )
    await ctx.db.refresh(svc)
    return ServiceCatalogResponse.model_validate(svc)


@router.delete("/{service_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_service(
    service_id: uuid.UUID,
    ctx: OrgContext = Depends(require_org_permission("operations.services.edit")),
):
    svc = (
        await ctx.db.execute(
            select(OrganisationService).where(
                OrganisationService.id == service_id,
                OrganisationService.organisation_id == ctx.organisation_id,
            )
        )
    ).scalars().first()
    if not svc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Service not found")
    await ctx.db.delete(svc)
    await ctx.db.commit()
