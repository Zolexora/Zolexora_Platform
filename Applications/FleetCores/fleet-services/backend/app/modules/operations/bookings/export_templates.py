import datetime
import uuid
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import DateTime, ForeignKey, Index, String, Text, UniqueConstraint, Uuid, func, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.auth.dependencies import OrgContext, require_org_any_permission, require_org_permission
from app.db.base import Base
from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope
from app.modules.operations.bookings.services_catalog import OrganisationService


class BookingExportTemplate(Base):
    __tablename__ = "booking_export_templates"
    __table_args__ = (
        UniqueConstraint("organisation_id", "service_id", "name", name="uq_booking_export_template_org_service_name"),
        Index("ix_booking_export_templates_organisation_id", "organisation_id"),
        Index("ix_booking_export_templates_service_id", "service_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False
    )
    service_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("organisation_services.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    included_columns: Mapped[list] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    created_at: Mapped[datetime.datetime] = mapped_column(DateTime(True), server_default=func.now(), nullable=False)
    updated_at: Mapped[datetime.datetime] = mapped_column(DateTime(True), server_default=func.now(), onupdate=func.now(), nullable=False)


class ExportTemplateCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    service_id: uuid.UUID
    included_columns: list[str] = Field(default_factory=list)


class ExportTemplateUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=2, max_length=120)
    service_id: Optional[uuid.UUID] = None
    included_columns: Optional[list[str]] = None


class ExportTemplateResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organisation_id: uuid.UUID
    service_id: uuid.UUID
    service_name: str
    service_code: str
    service_category: str
    name: str
    included_columns: list[str] = Field(default_factory=list)
    created_at: datetime.datetime
    updated_at: datetime.datetime


router = APIRouter(prefix="/api/v1/booking-export-templates", tags=["Booking Export Templates"])


def _merged_column_key(first_path: str, separator: str, second_path: str) -> str:
    return f"merged:{first_path}|{separator}|{second_path}"


def _eligible_export_columns(sheet: Any, service: OrganisationService) -> set[str]:
    allowed: set[str] = set()
    service_fields = service.standard_fields or {}
    custom_fields = {str(item.get("key")): item for item in (service.custom_fields or []) if isinstance(item, dict)}

    for column in sheet.columns:
        if column.source == "CUSTOM":
            field = custom_fields.get(column.key)
            if not field:
                continue
            role = field.get("rate_card_role")
            mode = field.get("field_mode")
            if role in ("VALUE_STORING", "CALCULATE_VALUE") or mode == "CALCULATED":
                continue
            allowed.add(f"custom_fields.{column.key}")
            continue

        if column.system_managed or column.rate_card_role in ("VALUE_STORING", "CALCULATE_VALUE") or column.field_mode == "CALCULATED":
            continue
        if column.service_field_key and service_fields.get(column.service_field_key) == "HIDDEN":
            continue
        if column.json_fields:
            for field in column.json_fields:
                root = field.path.split(".")[0]
                if field.system_managed or field.rate_card_role in ("VALUE_STORING", "CALCULATE_VALUE"):
                    continue
                if service_fields.get(field.path) == "HIDDEN" or service_fields.get(root) == "HIDDEN":
                    continue
                allowed.add(field.path)
            continue
        allowed.add(column.key)

    source_columns = set(allowed)
    for merged in sheet.merged_columns or []:
        if service_fields.get(merged.first_path) == "HIDDEN" or service_fields.get(merged.second_path) == "HIDDEN":
            continue
        if merged.first_path not in source_columns or merged.second_path not in source_columns:
            continue
        allowed.add(_merged_column_key(merged.first_path, merged.separator, merged.second_path))
    return allowed


async def _get_service(ctx: OrgContext, service_id: uuid.UUID) -> OrganisationService:
    service = (await ctx.db.execute(select(OrganisationService).where(
        OrganisationService.id == service_id,
        OrganisationService.organisation_id == ctx.organisation_id,
    ))).scalars().first()
    if not service:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Service not found")
    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, service.operating_unit_id)
    if scope.client_id and service.client_id not in (None, scope.client_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Service not found")
    return service


async def _validate_columns(ctx: OrgContext, service: OrganisationService, columns: list[str]) -> list[str]:
    from app.modules.operations.booking_field_schemas.master_sheet import get_master_sheet

    sheet = await get_master_sheet(ctx.db, ctx.organisation_id, category=service.service_category)
    allowed = _eligible_export_columns(sheet, service)
    unknown = set(columns) - allowed
    if unknown:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Unknown or unavailable export column(s): {', '.join(sorted(unknown))}",
        )
    return list(dict.fromkeys(columns))


def _response(template: BookingExportTemplate, service: OrganisationService) -> ExportTemplateResponse:
    return ExportTemplateResponse(
        id=template.id,
        organisation_id=template.organisation_id,
        service_id=template.service_id,
        service_name=service.name,
        service_code=service.code,
        service_category=service.service_category,
        name=template.name,
        included_columns=template.included_columns or [],
        created_at=template.created_at,
        updated_at=template.updated_at,
    )


@router.get("", response_model=list[ExportTemplateResponse])
async def list_export_templates(
    service_id: Optional[uuid.UUID] = Query(None),
    ctx: OrgContext = Depends(require_org_any_permission(
        "operations.services.view", "operations.services.edit", "operations.bookings.view", "operations.bookings.create", "operations.bookings.edit"
    )),
):
    scope = await resolve_operational_scope(ctx, ctx.db)
    stmt = select(BookingExportTemplate, OrganisationService).join(
        OrganisationService, OrganisationService.id == BookingExportTemplate.service_id
    ).where(BookingExportTemplate.organisation_id == ctx.organisation_id)
    if service_id:
        stmt = stmt.where(BookingExportTemplate.service_id == service_id)
    if scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            return []
        stmt = stmt.where(OrganisationService.operating_unit_id.in_(scope.operating_unit_ids))
    if scope.client_id:
        stmt = stmt.where(OrganisationService.client_id.in_([scope.client_id]) | OrganisationService.client_id.is_(None))
    rows = (await ctx.db.execute(stmt.order_by(OrganisationService.name.asc(), BookingExportTemplate.name.asc()))).all()
    return [_response(template, service) for template, service in rows]


@router.post("", response_model=ExportTemplateResponse, status_code=status.HTTP_201_CREATED)
async def create_export_template(req: ExportTemplateCreate, ctx: OrgContext = Depends(require_org_permission("operations.services.edit"))):
    service = await _get_service(ctx, req.service_id)
    name = req.name.strip()
    if not name:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Export name is required")
    duplicate = (await ctx.db.execute(select(BookingExportTemplate.id).where(
        BookingExportTemplate.organisation_id == ctx.organisation_id,
        BookingExportTemplate.service_id == service.id,
        func.lower(BookingExportTemplate.name) == name.lower(),
    ))).scalar_one_or_none()
    if duplicate:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="An export template with this name already exists for the selected service")
    columns = await _validate_columns(ctx, service, req.included_columns)
    template = BookingExportTemplate(organisation_id=ctx.organisation_id, service_id=service.id, name=name, included_columns=columns)
    ctx.db.add(template)
    await ctx.db.commit()
    await ctx.db.refresh(template)
    return _response(template, service)


@router.patch("/{template_id}", response_model=ExportTemplateResponse)
async def update_export_template(template_id: uuid.UUID, req: ExportTemplateUpdate, ctx: OrgContext = Depends(require_org_permission("operations.services.edit"))):
    template = (await ctx.db.execute(select(BookingExportTemplate).where(
        BookingExportTemplate.id == template_id,
        BookingExportTemplate.organisation_id == ctx.organisation_id,
    ))).scalars().first()
    if not template:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Export template not found")
    service = await _get_service(ctx, req.service_id or template.service_id)
    name = req.name.strip() if req.name is not None else template.name
    if not name:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Export name is required")
    duplicate = (await ctx.db.execute(select(BookingExportTemplate.id).where(
        BookingExportTemplate.organisation_id == ctx.organisation_id,
        BookingExportTemplate.service_id == service.id,
        func.lower(BookingExportTemplate.name) == name.lower(),
        BookingExportTemplate.id != template.id,
    ))).scalar_one_or_none()
    if duplicate:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="An export template with this name already exists for the selected service")
    template.name = name
    template.service_id = service.id
    if req.included_columns is not None:
        template.included_columns = await _validate_columns(ctx, service, req.included_columns)
    await ctx.db.commit()
    await ctx.db.refresh(template)
    return _response(template, service)


@router.delete("/{template_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_export_template(template_id: uuid.UUID, ctx: OrgContext = Depends(require_org_permission("operations.services.edit"))):
    template = (await ctx.db.execute(select(BookingExportTemplate).where(
        BookingExportTemplate.id == template_id,
        BookingExportTemplate.organisation_id == ctx.organisation_id,
    ))).scalars().first()
    if not template:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Export template not found")
    await ctx.db.delete(template)
    await ctx.db.commit()
