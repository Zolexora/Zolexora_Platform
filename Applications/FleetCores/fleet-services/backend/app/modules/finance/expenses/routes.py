import os
import uuid
from typing import List
from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select

from app.db.session import get_db
from app.auth.dependencies import AuthenticatedUser, require_any_permission, require_permission
from app.core.storage import MAX_UPLOAD_BYTES, upload_document_to_r2
from app.modules.finance.expenses.schemas import ExpenseCreateRequest, ExpenseResponse
from app.modules.finance.expenses.models import Expense, ExpenseCategory
from app.modules.finance.pl.guards import ensure_open_financial_period, record_financial_audit
from app.modules.operations.access_scope import (
    caller_has_any_permission,
    ensure_driver_access,
    ensure_duty_access,
    ensure_scoped_entity,
    ensure_vehicle_access,
    expense_scope_clause,
    resolve_operational_scope,
)
from app.modules.operations.duties.models import Duty
from app.modules.operations.trips.models import Trip
from app.modules.fleet.drivers.models import Driver
from app.modules.fleet.vehicles.models import Vehicle

router = APIRouter(prefix="/expenses", tags=["Expenses"])


_ALLOWED_RECEIPT_EXTENSIONS = {".pdf", ".png", ".jpg", ".jpeg", ".webp"}


@router.post("/receipts/upload")
async def upload_expense_receipt(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(require_any_permission("finance.expenses.create", "operations.duties.edit")),
):
    scope = await resolve_operational_scope(current_org_user, db)
    if scope.is_ou_restricted and not scope.operating_unit_ids:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You must be assigned to an Operating Unit before uploading receipts.",
        )
    file_name = os.path.basename(file.filename or "receipt.jpg")
    if os.path.splitext(file_name)[1].lower() not in _ALLOWED_RECEIPT_EXTENSIONS:
        raise HTTPException(status_code=415, detail="Upload a PDF, PNG, JPG, or WEBP receipt")
    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if not content:
        raise HTTPException(status_code=400, detail="Receipt file is empty")
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Receipt exceeds the 10 MB limit")
    url = await upload_document_to_r2(
        file_bytes=content,
        file_name=file_name,
        content_type=file.content_type or "image/jpeg",
        folder=f"tenants/{current_org_user.organisation_id}/expenses/receipts",
    )
    return {"url": url}

@router.post("", response_model=ExpenseResponse, status_code=status.HTTP_201_CREATED)
async def create_expense(
    request: ExpenseCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(require_any_permission("finance.expenses.create", "operations.duties.edit")),
):
    try:
        category_enum = ExpenseCategory(request.category)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid expense category: {request.category}")

    await ensure_open_financial_period(
        db, current_org_user.organisation_id, request.expense_date, action="record an expense"
    )
    scope = await resolve_operational_scope(current_org_user, db)
    if scope.is_ou_restricted and not scope.operating_unit_ids:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You must be assigned to an Operating Unit before recording expenses.",
        )

    if scope.is_ou_restricted and not (request.duty_id or request.trip_id or request.vehicle_id or request.driver_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Link the expense to a duty, trip, vehicle, or driver within your Operating Unit.",
        )

    references = (
        (request.duty_id, Duty, "Duty"),
        (request.trip_id, Trip, "Trip"),
        (request.vehicle_id, Vehicle, "Vehicle"),
        (request.driver_id, Driver, "Driver"),
    )
    for reference_id, model, label in references:
        if reference_id is None:
            continue
        obj = (
            await db.execute(
                select(model).where(
                    model.id == reference_id,
                    model.organisation_id == current_org_user.organisation_id,
                )
            )
        ).scalars().first()
        if obj is None:
            raise HTTPException(status_code=404, detail=f"{label} not found in organisation")
        if model is Duty:
            await ensure_duty_access(current_org_user, db, obj, scope=scope)
        elif model is Vehicle:
            await ensure_vehicle_access(current_org_user, db, obj, scope=scope)
        elif model is Driver:
            await ensure_driver_access(current_org_user, db, obj.id, scope=scope)
        elif model is Trip and obj.duty_id:
            trip_duty = (await db.execute(select(Duty).where(Duty.id == obj.duty_id))).scalars().first()
            if trip_duty:
                await ensure_duty_access(current_org_user, db, trip_duty, scope=scope)

    resolved_driver_id = request.driver_id
    if scope.driver_id is not None and not caller_has_any_permission(
        current_org_user,
        "finance.expenses.approve",
        "operations.duties.edit",
    ):
        if request.driver_id is not None and request.driver_id != scope.driver_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Drivers can only log expenses against their own driver profile.",
            )
        resolved_driver_id = scope.driver_id

    expense = Expense(
        id=uuid.uuid4(),
        organisation_id=current_org_user.organisation_id,
        duty_id=request.duty_id,
        trip_id=request.trip_id,
        vehicle_id=request.vehicle_id,
        driver_id=resolved_driver_id,
        category=category_enum,
        amount=request.amount,
        currency=request.currency,
        expense_date=request.expense_date,
        attachment_url=request.attachment_url,
        notes=request.notes,
        created_by_user_id=current_org_user.id
    )
    
    db.add(expense)
    record_financial_audit(
        db,
        current_org_user.organisation_id,
        entity_type="expense",
        entity_id=expense.id,
        action="CREATED",
        actor_id=getattr(current_org_user, "user_id", None),
        new_values={"category": category_enum.value, "amount": request.amount, "duty_id": request.duty_id},
    )
    await db.commit()
    await db.refresh(expense)
    
    return expense

@router.get("", response_model=List[ExpenseResponse])
async def list_expenses(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(require_permission("finance.expenses.view")),
):
    scope = await resolve_operational_scope(current_org_user, db)
    clause = expense_scope_clause(scope, current_org_user.organisation_id)
    filters = [Expense.organisation_id == current_org_user.organisation_id]
    if clause is not None:
        filters.append(clause)
    query = await db.execute(
        select(Expense)
        .where(*filters)
        .order_by(Expense.expense_date.desc())
        .offset(max(skip, 0))
        .limit(min(max(limit, 1), 500))
    )
    return query.scalars().all()

@router.get("/{expense_id}", response_model=ExpenseResponse)
async def get_expense(
    expense_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(require_permission("finance.expenses.view")),
):
    query = await db.execute(
        select(Expense)
        .where(Expense.id == expense_id, Expense.organisation_id == current_org_user.organisation_id)
    )
    expense = query.scalar_one_or_none()
    if not expense:
        raise HTTPException(status_code=404, detail="Expense not found")
    scope = await resolve_operational_scope(current_org_user, db)
    await ensure_scoped_entity(
        current_org_user,
        db,
        Expense,
        expense.id,
        expense_scope_clause(scope, current_org_user.organisation_id),
        "expense",
        scope=scope,
    )
    return expense
