import uuid
from datetime import date
from typing import Optional
from fastapi import APIRouter, Body, Depends, HTTPException, Query, status

from app.auth.dependencies import (
    OrgContext,
    require_org_permission,
    require_org_any_permission,
)
from app.modules.operations.bookings.schemas import (
    BookingBulkActionRequest,
    BookingBulkActionResponse,
    BookingBulkUpdateRequest,
    BookingBulkUpdateResponse,
    BookingBulkCreateRequest,
    BookingBulkCreateResponse,
    BookingCreate,
    BookingCreateDutyRequest,
    BookingResponse,
    BookingStatus,
    BookingUpdate,
    EwayBillCheckResponse,
    EwayBillUpdateRequest,
)
from app.modules.operations.bookings import service

router = APIRouter(prefix="/api/v1/bookings", tags=["Bookings"])


@router.post("", response_model=BookingResponse, status_code=status.HTTP_201_CREATED)
async def create_booking(
    req: BookingCreate,
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.create")),
):
    return await service.create_booking(ctx, req)


@router.post("/bulk", response_model=BookingBulkCreateResponse, status_code=status.HTTP_201_CREATED)
async def bulk_create_bookings(
    req: BookingBulkCreateRequest,
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.create")),
):
    return await service.bulk_create_bookings(ctx, req.bookings)


@router.patch("/bulk-update", response_model=BookingBulkUpdateResponse)
async def bulk_update_bookings(
    req: BookingBulkUpdateRequest,
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.edit")),
):
    return await service.bulk_update_bookings(ctx, req)


@router.post("/bulk-confirm", response_model=BookingBulkActionResponse)
async def bulk_confirm_bookings(
    req: BookingBulkActionRequest,
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.confirm")),
):
    return await service.bulk_confirm_bookings(ctx, req)


@router.post("/bulk-create-duties", response_model=BookingBulkActionResponse, status_code=status.HTTP_201_CREATED)
async def bulk_create_duties(
    req: BookingBulkActionRequest,
    ctx: OrgContext = Depends(require_org_any_permission("operations.dispatch.assign", "operations.bookings.edit")),
):
    return await service.bulk_create_duties_for_bookings(ctx, req)


@router.get("", response_model=list[BookingResponse])
async def list_bookings(
    status: Optional[BookingStatus] = None,
    customer_id: Optional[uuid.UUID] = None,
    search: Optional[str] = Query(None, max_length=100),
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    booking_type: Optional[str] = Query(None, max_length=64),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=1000),
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.view")),
):
    if start_date and end_date and start_date > end_date:
        raise HTTPException(status_code=422, detail="start_date must be on or before end_date")
    return await service.list_bookings(
        ctx, status, customer_id, skip, limit, search, start_date, end_date, booking_type
    )


@router.get("/page")
async def list_bookings_page(
    status: Optional[BookingStatus] = None,
    requests_only: bool = False,
    search: Optional[str] = Query(None, max_length=100),
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.view")),
):
    return await service.list_bookings_page(
        ctx,
        status_filter=status,
        requests_only=requests_only,
        search=search,
        skip=skip,
        limit=limit,
    )


@router.get("/{booking_id}", response_model=BookingResponse)
async def get_booking(
    booking_id: uuid.UUID,
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.view")),
):
    return await service.get_booking(ctx, booking_id)


@router.patch("/{booking_id}", response_model=BookingResponse)
async def update_booking(
    booking_id: uuid.UUID,
    req: BookingUpdate,
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.edit")),
):
    return await service.update_booking(ctx, booking_id, req)


@router.post("/eway-bill/check-expiring", response_model=EwayBillCheckResponse)
async def check_expiring_eway_bills(
    warn_hours: int = Query(24, ge=1, le=72),
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.view")),
):
    return await service.check_expiring_eway_bills(ctx, warn_hours=warn_hours)


@router.post("/{booking_id}/eway-bill", response_model=BookingResponse)
async def update_eway_bill(
    booking_id: uuid.UUID,
    req: EwayBillUpdateRequest,
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.edit")),
):
    return await service.update_eway_bill(ctx, booking_id, req.eway_bill_number, req.eway_bill_valid_until)


@router.post("/{booking_id}/submit", response_model=BookingResponse)
async def submit_booking(
    booking_id: uuid.UUID,
    ctx: OrgContext = Depends(require_org_any_permission("operations.bookings.create", "operations.bookings.edit")),
):
    return await service.submit_booking(ctx, booking_id)


@router.post("/{booking_id}/confirm", response_model=BookingResponse)
async def confirm_booking(
    booking_id: uuid.UUID,
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.confirm")),
):
    return await service.confirm_booking(ctx, booking_id)


@router.post("/{booking_id}/amend", response_model=BookingResponse, status_code=status.HTTP_201_CREATED)
async def create_booking_amendment(
    booking_id: uuid.UUID,
    req: BookingCreate,
    ctx: OrgContext = Depends(require_org_permission("operations.bookings.edit")),
):
    return await service.create_amendment(ctx, booking_id, req)


@router.post("/{booking_id}/cancel", response_model=BookingResponse)
async def cancel_booking(
    booking_id: uuid.UUID,
    reason: Optional[str] = Body(None, embed=True),
    ctx: OrgContext = Depends(require_org_any_permission("operations.bookings.cancel", "operations.bookings.edit")),
):
    return await service.cancel_booking(ctx, booking_id, reason)


@router.post("/{booking_id}/create-duty", status_code=status.HTTP_201_CREATED)
async def create_duty_from_booking(
    booking_id: uuid.UUID,
    req: BookingCreateDutyRequest,
    ctx: OrgContext = Depends(require_org_any_permission("operations.dispatch.assign", "operations.bookings.edit")),
):
    from app.modules.operations.duties.schemas import DutyCreate, DutyResponse
    from app.modules.operations.duties import service as duty_service

    vehicle_id = await service.resolve_duty_vehicle_id(ctx, booking_id, req.vehicle_id)

    duty_create = DutyCreate(
        booking_id=booking_id,
        scheduled_start_time=req.scheduled_start_time,
        scheduled_end_time=req.scheduled_end_time,
        driver_id=req.driver_id,
        vehicle_id=vehicle_id,
        notes=req.notes,
    )
    res = await duty_service.create_duty(ctx, duty_create)
    return DutyResponse.model_validate(res)

