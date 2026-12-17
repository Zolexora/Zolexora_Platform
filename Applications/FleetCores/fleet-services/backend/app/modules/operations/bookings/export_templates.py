import datetime
import uuid
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import DateTime, ForeignKey, Index, String, UniqueConstraint, Uuid, func, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.auth.dependencies import OrgContext, require_org_any_permission, require_org_permission
from app.db.base import Base
from app.modules.operations.access_scope import ensure_operating_unit_access, resolve_operational_scope
from app.modules.operations.bookings.services_catalog import OrganisationService


class BookingExportTemplate(Base):
    __tablename__ = "booking_export_templates"
    __table_args__ = (
        UniqueConstraint("organisation_id", "service_id", "template_type", "name", name="uq_booking_export_template_org_service_type_name"),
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
    template_type: Mapped[str] = mapped_column(String(16), nullable=False, default="MIS", server_default="MIS")
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    array_row_modes: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    column_headers: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict, server_default="{}")
    included_columns: Mapped[list] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")
    created_at: Mapped[datetime.datetime] = mapped_column(DateTime(True), server_default=func.now(), nullable=False)
    updated_at: Mapped[datetime.datetime] = mapped_column(DateTime(True), server_default=func.now(), onupdate=func.now(), nullable=False)


class ExportTemplateCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    service_id: uuid.UUID
    template_type: Literal["MIS", "EDIT"] = "MIS"
    array_row_modes: dict[str, Literal["MERGED", "SEPARATE_ROWS"]] = Field(default_factory=dict)
    column_headers: dict[str, str] = Field(default_factory=dict)
    included_columns: list[str] = Field(default_factory=list)

    @field_validator("column_headers")
    @classmethod
    def validate_column_headers(cls, values: dict[str, str]) -> dict[str, str]:
        return _clean_column_headers(values)


class ExportTemplateUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=2, max_length=120)
    service_id: Optional[uuid.UUID] = None
    template_type: Optional[Literal["MIS", "EDIT"]] = None
    array_row_modes: Optional[dict[str, Literal["MERGED", "SEPARATE_ROWS"]]] = None
    column_headers: Optional[dict[str, str]] = None
    included_columns: Optional[list[str]] = None

    @field_validator("column_headers")
    @classmethod
    def validate_column_headers(cls, values: Optional[dict[str, str]]) -> Optional[dict[str, str]]:
        return _clean_column_headers(values) if values is not None else None


class ExportTemplateResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    organisation_id: uuid.UUID
    service_id: uuid.UUID
    service_name: str
    service_code: str
    service_category: str
    template_type: Literal["MIS", "EDIT"]
    array_row_modes: dict[str, Literal["MERGED", "SEPARATE_ROWS"]] = Field(default_factory=dict)
    column_headers: dict[str, str] = Field(default_factory=dict)
    name: str
    included_columns: list[str] = Field(default_factory=list)
    created_at: datetime.datetime
    updated_at: datetime.datetime


router = APIRouter(prefix="/api/v1/booking-export-templates", tags=["Booking Export Templates"])


def _clean_column_headers(values: dict[str, str]) -> dict[str, str]:
    cleaned = {key: label.strip() for key, label in values.items() if label.strip()}
    if any(not label or len(label) > 120 for label in cleaned.values()):
        raise ValueError("Export column headers must contain between 1 and 120 characters")
    if len({label.casefold() for label in cleaned.values()}) != len(cleaned):
        raise ValueError("Export column headers must be unique")
    return cleaned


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
            allowed.add(f"custom_fields.{column.key}")
            continue

        if column.service_field_key and service_fields.get(column.service_field_key) == "HIDDEN":
            continue
        if column.json_fields:
            for field in column.json_fields:
                root = field.path.split(".")[0]
                if service_fields.get(field.path) == "HIDDEN" or service_fields.get(root) == "HIDDEN":
                    continue
                allowed.add(field.path)
            continue
        # Booking # is a fixed export column, not a user-configurable template field.
        if column.key not in {"booking_number", "duty_numbers", "duty_number"}:
            allowed.add(column.key)

    source_columns = set(allowed)
    for merged in sheet.merged_columns or []:
        if service_fields.get(merged.first_path) == "HIDDEN" or service_fields.get(merged.second_path) == "HIDDEN":
            continue
        if merged.first_path not in source_columns or merged.second_path not in source_columns:
            continue
        allowed.add(_merged_column_key(merged.first_path, merged.separator, merged.second_path))
    return allowed


_EDIT_DIRECT_FIELDS = {
    "operating_unit_id", "duty_start_time", "duty_end_time", "operational_instructions",
    "eway_bill_number", "eway_bill_valid_until", "escort_required", "escort_guard_name", "boarding_pin",
}
_EDIT_JSON_ROOTS = {"route_info", "vehicle_requirements", "driver_requirements", "stops", "custom_fields"}


def _eligible_edit_columns(sheet: Any, service: OrganisationService) -> set[str]:
    allowed: set[str] = set()
    service_fields = service.standard_fields or {}
    custom_fields = {str(item.get("key")): item for item in (service.custom_fields or []) if isinstance(item, dict)}
    for column in sheet.columns:
        if column.key == "custom_fields":
            continue
        if column.source == "CUSTOM":
            field = custom_fields.get(column.key)
            if field and field.get("field_mode") != "CALCULATED" and field.get("rate_card_role") not in ("VALUE_STORING", "CALCULATE_VALUE"):
                allowed.add(f"custom_fields.{column.key}")
            continue
        if column.json_fields:
            for field in column.json_fields:
                root = field.path.split(".")[0].split("[")[0]
                if root not in _EDIT_JSON_ROOTS or field.system_managed:
                    continue
                if field.rate_card_role in ("VALUE_STORING", "CALCULATE_VALUE"):
                    continue
                if service_fields.get(field.path) == "HIDDEN" or service_fields.get(root) == "HIDDEN":
                    continue
                allowed.add(field.path)
        elif column.key in _EDIT_DIRECT_FIELDS and not column.system_managed and column.field_mode != "CALCULATED":
            if column.rate_card_role not in ("VALUE_STORING", "CALCULATE_VALUE"):
                if not column.service_field_key or service_fields.get(column.service_field_key) != "HIDDEN":
                    allowed.add(column.key)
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


async def _validate_columns(ctx: OrgContext, service: OrganisationService, columns: list[str], template_type: str) -> list[str]:
    from app.modules.operations.booking_field_schemas.master_sheet import get_master_sheet

    sheet = await get_master_sheet(ctx.db, ctx.organisation_id, category=service.service_category)
    allowed = _eligible_edit_columns(sheet, service) if template_type == "EDIT" else _eligible_export_columns(sheet, service)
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
        template_type=template.template_type,
        array_row_modes=template.array_row_modes or {},
        column_headers=template.column_headers or {},
        name=template.name,
        included_columns=template.included_columns or [],
        created_at=template.created_at,
        updated_at=template.updated_at,
    )


@router.get("", response_model=list[ExportTemplateResponse])
async def list_export_templates(
    service_id: Optional[uuid.UUID] = Query(None),
    template_type: Optional[Literal["MIS", "EDIT"]] = Query(None),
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
    if template_type:
        stmt = stmt.where(BookingExportTemplate.template_type == template_type)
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
        BookingExportTemplate.template_type == req.template_type,
        func.lower(BookingExportTemplate.name) == name.lower(),
    ))).scalar_one_or_none()
    if duplicate:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="An export template with this name already exists for the selected service")
    columns = await _validate_columns(ctx, service, req.included_columns, req.template_type)
    template = BookingExportTemplate(
        organisation_id=ctx.organisation_id,
        service_id=service.id,
        template_type=req.template_type,
        array_row_modes=req.array_row_modes,
        column_headers=req.column_headers,
        name=name,
        included_columns=columns,
    )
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
    template_type = req.template_type or template.template_type
    name = req.name.strip() if req.name is not None else template.name
    if not name:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Export name is required")
    duplicate = (await ctx.db.execute(select(BookingExportTemplate.id).where(
        BookingExportTemplate.organisation_id == ctx.organisation_id,
        BookingExportTemplate.service_id == service.id,
        BookingExportTemplate.template_type == template_type,
        func.lower(BookingExportTemplate.name) == name.lower(),
        BookingExportTemplate.id != template.id,
    ))).scalar_one_or_none()
    if duplicate:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="An export template with this name already exists for the selected service")
    service_changed = service.id != template.service_id
    type_changed = template_type != template.template_type
    if req.included_columns is not None or service_changed or type_changed:
        columns = req.included_columns if req.included_columns is not None else list(template.included_columns or [])
        template.included_columns = await _validate_columns(ctx, service, columns, template_type)
    template.name = name
    template.service_id = service.id
    template.template_type = template_type
    if req.array_row_modes is not None:
        template.array_row_modes = req.array_row_modes
    elif type_changed:
        template.array_row_modes = {}
    if req.column_headers is not None:
        template.column_headers = req.column_headers
    elif type_changed:
        template.column_headers = {}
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
    await _get_service(ctx, template.service_id)
    await ctx.db.delete(template)
    await ctx.db.commit()
