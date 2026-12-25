import datetime
import re
import uuid
from typing import Any, Literal, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import Boolean, DateTime, ForeignKey, ForeignKeyConstraint, Index, String, Text, UniqueConstraint, Uuid, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.auth.dependencies import OrgContext, require_org_permission, require_org_any_permission
from app.db.base import Base
from app.modules.crm.clients.models import Client
from app.modules.operations.booking_field_schemas.schemas import (
    CustomFieldDefinition,
    StandardFieldRule,
    TripCompletionFieldDefinition,
)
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
        "party_id", Uuid, ForeignKey("party_profiles.id", ondelete="RESTRICT"), nullable=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    service_category: Mapped[str] = mapped_column(String(16), nullable=False, default="PASSENGER")
    passenger_export_mode: Mapped[str] = mapped_column(String(16), nullable=False, default="MERGED", server_default="MERGED")
    export_required_columns: Mapped[list] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    export_excluded_columns: Mapped[list] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    standard_fields: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    rate_card_roles: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    custom_fields: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    completion_fields: Mapped[list] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime.datetime] = mapped_column(DateTime(True), default=_now, nullable=False)
    updated_at: Mapped[datetime.datetime] = mapped_column(DateTime(True), default=_now, onupdate=_now, nullable=False)


ServiceRateCardRole = Literal["NONE", "DECIDING_FACTOR", "VALUE_STORING"]


class ServiceCatalogCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    service_category: str = Field(default="PASSENGER", pattern="^(PASSENGER|CARGO)$")
    passenger_export_mode: Literal["MERGED", "SEPARATE_ROWS"] = "MERGED"
    export_required_columns: list[str] = Field(default_factory=list)
    export_excluded_columns: list[str] = Field(default_factory=list)
    description: Optional[str] = None
    operating_unit_id: uuid.UUID
    client_id: Optional[uuid.UUID] = None
    standard_fields: dict[str, StandardFieldRule] = Field(default_factory=dict)
    rate_card_roles: dict[str, ServiceRateCardRole] = Field(default_factory=dict)
    custom_fields: list[CustomFieldDefinition] = Field(default_factory=list)
    completion_fields: list[TripCompletionFieldDefinition] = Field(default_factory=list, max_length=50)
    is_active: bool = True

    @model_validator(mode="after")
    def ensure_unique_completion_field_keys(self) -> "ServiceCatalogCreate":
        keys = [field.key for field in self.completion_fields]
        if len(keys) != len(set(keys)):
            raise ValueError("Trip completion field keys must be unique within a service")
        return self


class ServiceCatalogUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=2, max_length=120)
    service_category: Optional[str] = Field(None, pattern="^(PASSENGER|CARGO)$")
    passenger_export_mode: Optional[Literal["MERGED", "SEPARATE_ROWS"]] = None
    export_required_columns: Optional[list[str]] = None
    export_excluded_columns: Optional[list[str]] = None
    description: Optional[str] = None
    operating_unit_id: Optional[uuid.UUID] = None
    client_id: Optional[uuid.UUID] = None
    standard_fields: Optional[dict[str, StandardFieldRule]] = None
    rate_card_roles: Optional[dict[str, ServiceRateCardRole]] = None
    custom_fields: Optional[list[CustomFieldDefinition]] = None
    completion_fields: Optional[list[TripCompletionFieldDefinition]] = Field(None, max_length=50)
    is_active: Optional[bool] = None

    @model_validator(mode="after")
    def ensure_unique_completion_field_keys(self) -> "ServiceCatalogUpdate":
        keys = [field.key for field in (self.completion_fields or [])]
        if len(keys) != len(set(keys)):
            raise ValueError("Trip completion field keys must be unique within a service")
        return self


class ServiceCatalogResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organisation_id: uuid.UUID
    operating_unit_id: Optional[uuid.UUID] = None
    client_id: Optional[uuid.UUID] = None
    name: str
    code: str
    service_category: str
    passenger_export_mode: Literal["MERGED", "SEPARATE_ROWS"] = "MERGED"
    export_required_columns: list[str] = Field(default_factory=list)
    export_excluded_columns: list[str] = Field(default_factory=list)
    description: Optional[str] = None
    standard_fields: dict[str, StandardFieldRule] = Field(default_factory=dict)
    rate_card_roles: dict[str, ServiceRateCardRole] = Field(default_factory=dict)
    custom_fields: list[dict[str, Any]] = Field(default_factory=list)
    completion_fields: list[TripCompletionFieldDefinition] = Field(default_factory=list)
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
    ctx: OrgContext = Depends(require_org_any_permission("operations.services.view", "operations.bookings.view", "operations.bookings.create", "operations.bookings.edit", "operations.duties.create", "finance.rate_cards.view", "finance.rate_cards.create", "finance.rate_cards.edit")),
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
    from app.modules.operations.access_scope import resolve_operational_scope

    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return []
        stmt = stmt.where(OrganisationService.operating_unit_id.in_(scope.operating_unit_ids))
    if scope.client_id:
        stmt = stmt.where(
            or_(
                OrganisationService.client_id == scope.client_id,
                OrganisationService.client_id.is_(None),
            )
        )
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


async def _validate_rate_card_roles(
    ctx: OrgContext,
    roles: dict[str, ServiceRateCardRole],
    *,
    service_category: str = "PASSENGER",
) -> dict[str, ServiceRateCardRole]:
    from app.modules.operations.booking_field_schemas.master_sheet import (
        _db_column_specs,
        _jsonb_path,
        get_master_sheet_custom_columns,
    )

    cleaned: dict[str, ServiceRateCardRole] = {k: v for k, v in roles.items() if v != "NONE"}
    if not cleaned:
        return {}

    specs = _db_column_specs(service_category)
    valid_db_keys: set[str] = set()
    for spec in specs:
        if spec["system_managed"] or spec["key"] == "custom_fields":
            continue
        if spec["db_type"] != "JSONB":
            valid_db_keys.add(spec["key"])
        for sub in spec.get("json_fields", []):
            if not sub.get("system"):
                valid_db_keys.add(_jsonb_path(spec["key"], sub["key"], is_array_item=bool(sub.get("is_array_item"))))

    master_custom = await get_master_sheet_custom_columns(ctx.db, ctx.organisation_id, category=service_category)
    allowed = valid_db_keys | set(master_custom)
    unknown = set(cleaned) - allowed
    if unknown:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Unknown rate card column(s): {', '.join(sorted(unknown))}",
        )
    for key, role in cleaned.items():
        if role == "VALUE_STORING":
            cf = master_custom.get(key)
            if cf is None or cf.type != "number":
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"RateCard Storing Value is only supported on numeric custom columns (not '{key}').",
                )
    return cleaned


async def _resolve_service_custom_fields(
    ctx: OrgContext,
    fields: list[CustomFieldDefinition],
    *,
    service_category: str = "PASSENGER",
    rate_card_roles: Optional[dict[str, ServiceRateCardRole]] = None,
) -> list[dict]:
    """Validate that service custom columns come from Master Sheet and inherit Master Sheet metadata."""
    role_overrides = dict(rate_card_roles or {})
    extra_value_keys = [
        k for k, r in role_overrides.items()
        if r == "VALUE_STORING" and not any(f.key == k for f in fields)
    ]
    if not fields and not extra_value_keys:
        return []
    from app.modules.operations.booking_field_schemas.master_sheet import get_master_sheet_custom_columns

    master_columns = await get_master_sheet_custom_columns(ctx.db, ctx.organisation_id, category=service_category)
    missing = [f.key for f in fields if f.key not in master_columns]
    if missing:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Column(s) must be defined in Configure Master Sheet first: {', '.join(missing)}",
        )
    combined_fields = list(fields)
    for k in extra_value_keys:
        if k in master_columns:
            combined_fields.append(master_columns[k].model_copy(update={"field_mode": "CALCULATED", "required": False}))

    resolved: list[dict] = []
    for f in combined_fields:
        master_def = master_columns[f.key]
        requested_mode = f.field_mode or ("REQUIRED" if f.required else "OPTIONAL")
        svc_role = role_overrides.get(f.key) or (
            f.rate_card_role if f.rate_card_role in ("DECIDING_FACTOR", "VALUE_STORING") else None
        )
        if master_def.rate_card_role == "CALCULATE_VALUE":
            mode = "OPTIONAL"
            effective_role = "CALCULATE_VALUE"
        elif svc_role == "VALUE_STORING" or (svc_role is None and (master_def.rate_card_role == "VALUE_STORING" or requested_mode == "CALCULATED")):
            if master_def.type != "number":
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"RateCard Storing Value column '{master_def.label}' must be numeric in Master Sheet.",
                )
            mode = "CALCULATED"
            effective_role = "VALUE_STORING"
        elif svc_role == "DECIDING_FACTOR":
            mode = "REQUIRED" if requested_mode == "REQUIRED" else "OPTIONAL"
            effective_role = "DECIDING_FACTOR"
        else:
            mode = "REQUIRED" if requested_mode == "REQUIRED" else "OPTIONAL"
            effective_role = "NONE" if svc_role == "NONE" else (
                "DECIDING_FACTOR" if master_def.rate_card_role == "DECIDING_FACTOR" else "NONE"
            )
        merged = master_def.model_copy(update={
            "field_mode": mode,
            "required": mode == "REQUIRED",
            "rate_card_role": effective_role,
        })
        resolved.append(merged.model_dump(exclude={"locked"}))
    return resolved


@router.post("", response_model=ServiceCatalogResponse, status_code=status.HTTP_201_CREATED)
async def create_service(
    req: ServiceCatalogCreate,
    ctx: OrgContext = Depends(require_org_permission("operations.services.create")),
):
    clean_name = req.name.strip()
    from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope

    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, req.operating_unit_id)
    await _ensure_unique_name(ctx, clean_name)
    await _ensure_operating_unit(ctx, req.operating_unit_id)
    await _ensure_client(ctx, req.client_id)
    service_cat = req.service_category.upper()
    rate_card_roles = await _validate_rate_card_roles(ctx, req.rate_card_roles, service_category=service_cat)
    custom_fields = await _resolve_service_custom_fields(
        ctx,
        req.custom_fields,
        service_category=service_cat,
        rate_card_roles=rate_card_roles,
    )
    # Service codes are system-owned stable identifiers derived at creation.
    code = _slug_code(clean_name)
    svc = OrganisationService(
        organisation_id=ctx.organisation_id,
        operating_unit_id=req.operating_unit_id,
        client_id=req.client_id,
        name=clean_name,
        code=code,
        service_category=service_cat,
        passenger_export_mode=req.passenger_export_mode,
        export_required_columns=req.export_required_columns,
        export_excluded_columns=req.export_excluded_columns,
        description=req.description.strip() if req.description else None,
        standard_fields=_validate_standard_fields(req.standard_fields),
        rate_card_roles=rate_card_roles,
        custom_fields=custom_fields,
        completion_fields=[field.model_dump() for field in req.completion_fields],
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
    from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope

    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, svc.operating_unit_id)
        if req.operating_unit_id is not None:
            await ensure_operating_unit_access(scope, req.operating_unit_id)
    if req.name is not None:
        clean_name = req.name.strip()
        await _ensure_unique_name(ctx, clean_name, exclude_id=svc.id)
        svc.name = clean_name
    if req.service_category is not None:
        svc.service_category = req.service_category.upper()
    if req.passenger_export_mode is not None:
        svc.passenger_export_mode = req.passenger_export_mode
    if req.export_required_columns is not None:
        svc.export_required_columns = list(dict.fromkeys(req.export_required_columns))
    if req.export_excluded_columns is not None:
        svc.export_excluded_columns = list(dict.fromkeys(req.export_excluded_columns))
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
    if req.rate_card_roles is not None:
        svc.rate_card_roles = await _validate_rate_card_roles(
            ctx,
            req.rate_card_roles,
            service_category=svc.service_category,
        )
    if req.custom_fields is not None or req.rate_card_roles is not None:
        raw_fields = (
            req.custom_fields
            if req.custom_fields is not None
            else [CustomFieldDefinition.model_validate(item) for item in (svc.custom_fields or [])]
        )
        svc.custom_fields = await _resolve_service_custom_fields(
            ctx,
            raw_fields,
            service_category=svc.service_category,
            rate_card_roles=svc.rate_card_roles,
        )
    if req.completion_fields is not None:
        keys = [field.key for field in req.completion_fields]
        if len(keys) != len(set(keys)):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Trip completion field keys must be unique within a service.",
            )
        svc.completion_fields = [field.model_dump() for field in req.completion_fields]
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
    from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope

    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, svc.operating_unit_id)
    await ctx.db.delete(svc)
    await ctx.db.commit()
