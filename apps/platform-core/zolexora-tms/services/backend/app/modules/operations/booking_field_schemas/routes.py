import uuid
from typing import List, Optional

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import (
    CurrentUserContext,
    get_current_active_organisation,
    require_any_permission,
)
from app.db.session import get_db
from app.modules.operations.booking_field_schemas import master_sheet, service
from app.modules.operations.booking_field_schemas.schemas import (
    BookingFieldSchemaResponse,
    BookingFieldSchemaUpsert,
    MasterSheetResponse,
    MasterSheetUpsert,
    ResolvedBookingFieldSchemaResponse,
    SchemaScope,
)

router = APIRouter(prefix="/api/v1/booking-field-schemas", tags=["Booking Field Schemas"])


@router.get("/presets")
async def get_presets():
    return {"presets": service.PRESET_STANDARD_FIELDS}


@router.get("/resolve", response_model=ResolvedBookingFieldSchemaResponse)
async def resolve_effective_schema(
    customer_id: Optional[uuid.UUID] = Query(None),
    service_id: Optional[uuid.UUID] = Query(None),
    service_code: Optional[str] = Query(None),
    ctx: CurrentUserContext = Depends(get_current_active_organisation),
    db: AsyncSession = Depends(get_db),
):
    return await service.resolve_effective_schema(
        db,
        ctx.organisation_id,
        customer_id=customer_id,
        service_id=service_id,
        service_code=service_code,
    )


@router.get("/master-sheet", response_model=MasterSheetResponse)
async def get_master_sheet(
    category: str = Query("PASSENGER", pattern="^(PASSENGER|CARGO)$"),
    ctx: CurrentUserContext = Depends(get_current_active_organisation),
    db: AsyncSession = Depends(get_db),
):
    return await master_sheet.get_master_sheet(db, ctx.organisation_id, category=category)


@router.put("/master-sheet", response_model=MasterSheetResponse)
async def upsert_master_sheet(
    payload: MasterSheetUpsert,
    ctx: CurrentUserContext = Depends(require_any_permission("operations.services.edit", "org:profile:edit")),
    db: AsyncSession = Depends(get_db),
):
    return await master_sheet.upsert_master_sheet(db, ctx.organisation_id, payload)


@router.get("", response_model=List[BookingFieldSchemaResponse])
async def list_booking_field_schemas(
    scope: Optional[SchemaScope] = Query(None),
    ctx: CurrentUserContext = Depends(get_current_active_organisation),
    db: AsyncSession = Depends(get_db),
):
    rows = await service.list_schemas(db, ctx.organisation_id, scope=scope)
    return [row for row in rows if getattr(row, "schema_name", None) not in master_sheet.MASTER_SHEET_SCHEMA_NAMES]


@router.put("", response_model=BookingFieldSchemaResponse)
async def upsert_booking_field_schema(
    payload: BookingFieldSchemaUpsert,
    ctx: CurrentUserContext = Depends(require_any_permission("operations.services.edit", "org:profile:edit")),
    db: AsyncSession = Depends(get_db),
):
    return await service.upsert_schema(db, ctx.organisation_id, payload)


@router.delete("/{schema_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_booking_field_schema(
    schema_id: uuid.UUID,
    ctx: CurrentUserContext = Depends(require_any_permission("operations.services.edit", "org:profile:edit")),
    db: AsyncSession = Depends(get_db),
):
    await service.delete_schema(db, ctx.organisation_id, schema_id)
