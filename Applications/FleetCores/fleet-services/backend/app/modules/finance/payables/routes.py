import datetime
from decimal import Decimal
from types import SimpleNamespace
import uuid
from typing import List
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import func, select
from sqlalchemy.orm import selectinload

from app.db.session import get_db
from app.auth.dependencies import (
    AuthenticatedUser,
    get_current_user,
    require_any_permission,
    require_permission,
)
from app.modules.finance.payables.schemas import (
    PayableCancelRequest,
    PayableCreateRequest,
    PayableResponse,
    SettlementCreateRequest,
    SettlementHistoryResponse,
    SettlementResponse,
    VendorSettlementStatementCreateRequest,
    VendorSettlementStatementResponse,
)
from app.modules.finance.payables.models import (
    Payable,
    PayableLine,
    PayableStatus,
    Settlement,
    VendorSettlementStatement,
)

from app.modules.finance.invoices.pdf_service import (
    generate_settlement_statement_pdf_bytes,
    generate_vendor_payable_pdf_bytes,
)
from app.modules.finance.pl.guards import ensure_open_financial_period, record_financial_audit
from app.core.storage import upload_document_to_r2
from app.core.time_engine import assert_no_settlement_period_overlap, resolve_window
from app.modules.identity.organisations.models import Organisation
from app.modules.crm.vendors.models import Vendor
from app.modules.fleet.drivers.models import Driver
from app.modules.operations.access_scope import (
    ensure_duty_access,
    ensure_scoped_entity,
    payable_scope_clause,
    resolve_operational_scope,
    settlement_statement_scope_clause,
)
from app.modules.operations.duties.models import Duty


router = APIRouter(prefix="/payables", tags=["Payables"])

_PAYABLE_VIEW_DEP = require_any_permission("finance.vendor_payments.view", "reports.finance.view")
_PAYABLE_CREATE_DEP = require_permission("finance.vendor_payments.create_payable")
_PAYABLE_APPROVE_DEP = require_permission("finance.vendor_payments.approve_payable")
_PAYABLE_SETTLE_DEP = require_permission("finance.vendor_payments.settle_payable")
_SETTLEMENT_STATEMENT_CREATE_DEP = require_permission("finance.vendor_payments.generate_statement")


@router.post("", response_model=PayableResponse, status_code=status.HTTP_201_CREATED)
async def create_payable(
    request: PayableCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_CREATE_DEP),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """
    Create a Payable to a Vendor or Driver.
    """
    if bool(request.vendor_id) == bool(request.driver_id):
        raise HTTPException(status_code=400, detail="Specify exactly one of vendor_id or driver_id")
    await ensure_open_financial_period(
        db,
        current_org_user.organisation_id,
        datetime.datetime.now(datetime.timezone.utc),
        action="create a payable",
    )
    scope = await resolve_operational_scope(current_org_user, db)
    if scope.is_ou_restricted and not scope.operating_unit_ids:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You must be assigned to an Operating Unit before creating payables.",
        )

    if request.vendor_id:
        vendor_exists = await db.scalar(
            select(Vendor.id).where(
                Vendor.id == request.vendor_id,
                Vendor.organisation_id == current_org_user.organisation_id,
            )
        )
        if vendor_exists is None:
            raise HTTPException(status_code=404, detail="Vendor not found in organisation")
    else:
        driver_exists = await db.scalar(
            select(Driver.id).where(
                Driver.id == request.driver_id,
                Driver.organisation_id == current_org_user.organisation_id,
            )
        )
        if driver_exists is None:
            raise HTTPException(status_code=404, detail="Driver not found in organisation")

    if request.duty_id:
        duty_obj = (
            await db.execute(
                select(Duty).where(
                    Duty.id == request.duty_id,
                    Duty.organisation_id == current_org_user.organisation_id,
                )
            )
        ).scalars().first()
        if duty_obj is None:
            raise HTTPException(status_code=404, detail="Duty not found in organisation")
        await ensure_duty_access(current_org_user, db, duty_obj, scope=scope)
    elif scope.is_ou_restricted:
        from app.modules.operations.access_scope import _scoped_driver_ids_subquery, _scoped_vendor_ids_subquery

        if request.vendor_id:
            allowed_v = await db.scalar(
                select(Vendor.id).where(
                    Vendor.id == request.vendor_id,
                    Vendor.id.in_(_scoped_vendor_ids_subquery(scope, current_org_user.organisation_id)),
                )
            )
            if allowed_v is None:
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Vendor is outside your assigned Operating Unit scope.")
        elif request.driver_id:
            allowed_d = await db.scalar(
                select(Driver.id).where(
                    Driver.id == request.driver_id,
                    Driver.id.in_(_scoped_driver_ids_subquery(scope, current_org_user.organisation_id)),
                )
            )
            if allowed_d is None:
                raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Driver is outside your assigned Operating Unit scope.")
        
    payable = Payable(
        id=uuid.uuid4(),
        organisation_id=current_org_user.organisation_id,
        vendor_id=request.vendor_id,
        driver_id=request.driver_id,
        duty_id=request.duty_id,
        reference_number=request.reference_number,
        currency=request.currency,
        status=PayableStatus.DRAFT,
        notes=request.notes,
        created_by_user_id=current_user.id
    )
    
    subtotal = 0
    deductions = 0
    
    db_lines = []
    for line in request.lines:
        pl = PayableLine(
            description=line.description,
            amount=line.amount,
            is_deduction=line.is_deduction
        )
        if line.is_deduction:
            deductions += line.amount
        else:
            subtotal += line.amount
        db_lines.append(pl)
        
    payable.subtotal = subtotal
    payable.deductions = deductions
    payable.advances = 0 # Can be implemented later
    payable.grand_total = subtotal - deductions
    if payable.grand_total < 0:
        raise HTTPException(status_code=400, detail="Payable deductions cannot exceed subtotal")
    
    payable.lines = db_lines
    db.add(payable)
    record_financial_audit(
        db,
        current_org_user.organisation_id,
        entity_type="payable",
        entity_id=payable.id,
        action="CREATED",
        actor_id=current_user.id,
        new_values={
            "reference_number": payable.reference_number,
            "vendor_id": payable.vendor_id,
            "driver_id": payable.driver_id,
            "grand_total": payable.grand_total,
        },
    )
    await db.commit()
    await db.refresh(payable)
    await db.refresh(payable, ["lines"])
    
    return payable


async def _enrich_payables(db: AsyncSession, payables: List[Payable]) -> List[PayableResponse]:
    if not payables:
        return []
    vendor_ids = {p.vendor_id for p in payables if p.vendor_id}
    driver_ids = {p.driver_id for p in payables if p.driver_id}
    duty_ids = {p.duty_id for p in payables if p.duty_id}
    payable_ids = [p.id for p in payables]

    vendor_names = dict((await db.execute(select(Vendor.id, Vendor.name).where(Vendor.id.in_(vendor_ids)))).all()) if vendor_ids else {}
    driver_names = dict((await db.execute(select(Driver.id, Driver.full_name).where(Driver.id.in_(driver_ids)))).all()) if driver_ids else {}
    duty_numbers = dict((await db.execute(select(Duty.id, Duty.duty_number).where(Duty.id.in_(duty_ids)))).all()) if duty_ids else {}
    settled_rows = (
        await db.execute(
            select(Settlement.payable_id, func.coalesce(func.sum(Settlement.amount), 0))
            .where(Settlement.payable_id.in_(payable_ids))
            .group_by(Settlement.payable_id)
        )
    ).all()
    settled_by_payable = {pid: Decimal(str(total)) for pid, total in settled_rows}

    out: List[PayableResponse] = []
    for p in payables:
        item = PayableResponse.model_validate(p)
        item.vendor_name = vendor_names.get(p.vendor_id) if p.vendor_id else None
        item.driver_name = driver_names.get(p.driver_id) if p.driver_id else None
        item.duty_number = duty_numbers.get(p.duty_id) if p.duty_id else None
        item.settled_amount = settled_by_payable.get(p.id, Decimal("0.00"))
        out.append(item)
    return out


@router.get("", response_model=List[PayableResponse])
async def list_payables(
    skip: int = 0,
    limit: int = 100,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_VIEW_DEP),
):
    scope = await resolve_operational_scope(current_org_user, db)
    clause = payable_scope_clause(scope, current_org_user.organisation_id)
    filters = [Payable.organisation_id == current_org_user.organisation_id]
    if clause is not None:
        filters.append(clause)
    query = await db.execute(
        select(Payable)
        .options(selectinload(Payable.lines))
        .where(*filters)
        .order_by(Payable.created_at.desc(), Payable.id.desc())
        .offset(max(skip, 0))
        .limit(min(max(limit, 1), 500))
    )
    return await _enrich_payables(db, list(query.scalars().all()))


@router.get("/settlements/history", response_model=List[SettlementHistoryResponse])
async def list_settlement_history(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_VIEW_DEP),
):
    """List all vendor/driver payout settlements across the organisation."""
    scope = await resolve_operational_scope(current_org_user, db)
    clause = payable_scope_clause(scope, current_org_user.organisation_id)
    filters = [Payable.organisation_id == current_org_user.organisation_id]
    if clause is not None:
        filters.append(clause)
    rows = (
        await db.execute(
            select(Settlement, Payable, Vendor.name, Driver.full_name)
            .join(Payable, Payable.id == Settlement.payable_id)
            .outerjoin(Vendor, Vendor.id == Payable.vendor_id)
            .outerjoin(Driver, Driver.id == Payable.driver_id)
            .where(*filters)
            .order_by(Settlement.settlement_date.desc(), Settlement.created_at.desc())
            .offset(skip)
            .limit(limit)
        )
    ).all()
    return [
        SettlementHistoryResponse(
            id=s.id,
            payable_id=s.payable_id,
            amount=s.amount,
            settlement_date=s.settlement_date,
            payment_reference=s.payment_reference,
            notes=s.notes,
            created_at=s.created_at,
            payable_reference=p.reference_number,
            payee_name=vendor_name or driver_name,
            vendor_id=p.vendor_id,
            driver_id=p.driver_id,
            currency=p.currency,
        )
        for s, p, vendor_name, driver_name in rows
    ]


@router.get("/statements", response_model=List[VendorSettlementStatementResponse])
async def list_settlement_statements(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_VIEW_DEP),
):
    scope = await resolve_operational_scope(current_org_user, db)
    clause = settlement_statement_scope_clause(scope, current_org_user.organisation_id)
    filters = [VendorSettlementStatement.organisation_id == current_org_user.organisation_id]
    if clause is not None:
        filters.append(clause)
    rows = (
        await db.execute(
            select(VendorSettlementStatement, Vendor.name, Driver.full_name)
            .outerjoin(Vendor, Vendor.id == VendorSettlementStatement.vendor_id)
            .outerjoin(Driver, Driver.id == VendorSettlementStatement.driver_id)
            .where(*filters)
            .order_by(
                VendorSettlementStatement.statement_date.desc(),
                VendorSettlementStatement.created_at.desc(),
                VendorSettlementStatement.id.desc(),
            )
            .offset(skip)
            .limit(limit)
        )
    ).all()
    out: List[VendorSettlementStatementResponse] = []
    for stmt_row, v_name, d_name in rows:
        item = VendorSettlementStatementResponse.model_validate(stmt_row)
        item.vendor_name = v_name
        item.driver_name = d_name
        out.append(item)
    return out


@router.post("/statements", response_model=VendorSettlementStatementResponse, status_code=status.HTTP_201_CREATED)
async def create_settlement_statement(
    request: VendorSettlementStatementCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_SETTLEMENT_STATEMENT_CREATE_DEP),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """Aggregate APPROVED/SETTLED payables for a vendor or driver into a VendorSettlementStatement."""
    if bool(request.vendor_id) == bool(request.driver_id):
        raise HTTPException(status_code=400, detail="Specify exactly one of vendor_id or driver_id")
    if not request.period_start or not request.period_end:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Both period_start and period_end are required to prevent overlapping statements.",
        )
    await ensure_open_financial_period(
        db,
        current_org_user.organisation_id,
        request.statement_date,
        action="create a settlement statement",
    )

    vendor_name = None
    driver_name = None
    if request.vendor_id:
        vendor_name = await db.scalar(
            select(Vendor.name)
            .where(Vendor.id == request.vendor_id, Vendor.organisation_id == current_org_user.organisation_id)
            .with_for_update()
        )
        if vendor_name is None:
            raise HTTPException(status_code=404, detail="Vendor not found in organisation")
    else:
        driver_name = await db.scalar(
            select(Driver.full_name)
            .where(Driver.id == request.driver_id, Driver.organisation_id == current_org_user.organisation_id)
            .with_for_update()
        )
        if driver_name is None:
            raise HTTPException(status_code=404, detail="Driver not found in organisation")

    scope = await resolve_operational_scope(current_org_user, db)
    if scope.is_ou_restricted and not scope.operating_unit_ids:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You must be assigned to an Operating Unit before creating settlement statements.",
        )
    p_clause = payable_scope_clause(scope, current_org_user.organisation_id)
    p_stmt = select(Payable).where(
        Payable.organisation_id == current_org_user.organisation_id,
        Payable.status.in_([PayableStatus.APPROVED, PayableStatus.SETTLED]),
    )
    if p_clause is not None:
        p_stmt = p_stmt.where(p_clause)
    if request.vendor_id:
        p_stmt = p_stmt.where(Payable.vendor_id == request.vendor_id)
    else:
        p_stmt = p_stmt.where(Payable.driver_id == request.driver_id)

    period_start_dt = (
        datetime.datetime.combine(request.period_start, datetime.time.min, tzinfo=datetime.timezone.utc)
        if request.period_start
        else None
    )
    period_end_dt = (
        datetime.datetime.combine(request.period_end, datetime.time.max, tzinfo=datetime.timezone.utc)
        if request.period_end
        else None
    )
    if period_start_dt and period_end_dt:
        period_win = resolve_window(
            period_start_dt,
            period_end_dt,
            fill_default_end_if_missing=False,
            label="settlement statement period",
        )
        await assert_no_settlement_period_overlap(
            db,
            current_org_user.organisation_id,
            vendor_id=request.vendor_id,
            driver_id=request.driver_id,
            window=period_win,
        )
    if period_start_dt:
        p_stmt = p_stmt.where(Payable.created_at >= period_start_dt)
    if period_end_dt:
        p_stmt = p_stmt.where(Payable.created_at <= period_end_dt)

    payables = list((await db.execute(p_stmt)).scalars().all())
    if not payables:
        raise HTTPException(status_code=400, detail="No approved or settled payables found for the selected payee and period")

    gross = sum((p.subtotal for p in payables), Decimal("0.00"))
    deductions = sum((p.deductions for p in payables), Decimal("0.00"))
    advances = sum((p.advances for p in payables), Decimal("0.00"))
    net = sum((p.grand_total for p in payables), Decimal("0.00"))
    stmt_date_dt = datetime.datetime.combine(request.statement_date, datetime.time.min, tzinfo=datetime.timezone.utc)

    statement = VendorSettlementStatement(
        id=uuid.uuid4(),
        organisation_id=current_org_user.organisation_id,
        vendor_id=request.vendor_id,
        driver_id=request.driver_id,
        statement_number=f"VSS-{request.statement_date.year}-{uuid.uuid4().hex[:6].upper()}",
        statement_date=stmt_date_dt,
        period_start=period_start_dt,
        period_end=period_end_dt,
        gross_payable=gross,
        total_deductions=deductions,
        total_advances=advances,
        net_payable=net,
        currency=payables[0].currency,
        created_by_user_id=current_user.id,
    )
    db.add(statement)
    record_financial_audit(
        db,
        current_org_user.organisation_id,
        entity_type="settlement_statement",
        entity_id=statement.id,
        action="CREATED",
        actor_id=current_user.id,
        new_values={
            "statement_number": statement.statement_number,
            "net_payable": statement.net_payable,
            "payables_count": len(payables),
        },
    )
    await db.commit()
    await db.refresh(statement)

    resp = VendorSettlementStatementResponse.model_validate(statement)
    resp.vendor_name = vendor_name
    resp.driver_name = driver_name
    return resp


@router.post("/statements/{statement_id}/pdf")
async def generate_settlement_statement_pdf(
    statement_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_VIEW_DEP),
):
    statement = (
        await db.execute(
            select(VendorSettlementStatement).where(
                VendorSettlementStatement.id == statement_id,
                VendorSettlementStatement.organisation_id == current_org_user.organisation_id,
            )
        )
    ).scalar_one_or_none()
    if not statement:
        raise HTTPException(status_code=404, detail="Settlement statement not found")

    scope = await resolve_operational_scope(current_org_user, db)
    await ensure_scoped_entity(
        current_org_user,
        db,
        VendorSettlementStatement,
        statement.id,
        settlement_statement_scope_clause(scope, current_org_user.organisation_id),
        "settlement statement",
        scope=scope,
    )
    if statement.pdf_url:
        return {"pdf_url": statement.pdf_url}

    org = (await db.execute(select(Organisation).where(Organisation.id == current_org_user.organisation_id))).scalar_one_or_none()
    payee_name = "Unknown"
    if statement.vendor_id:
        payee_name = (
            await db.scalar(select(Vendor.name).where(Vendor.id == statement.vendor_id, Vendor.organisation_id == current_org_user.organisation_id))
        ) or payee_name
    elif statement.driver_id:
        payee_name = (
            await db.scalar(select(Driver.full_name).where(Driver.id == statement.driver_id, Driver.organisation_id == current_org_user.organisation_id))
        ) or payee_name

    p_stmt = select(Payable).where(
        Payable.organisation_id == current_org_user.organisation_id,
        Payable.status.in_([PayableStatus.APPROVED, PayableStatus.SETTLED]),
    )
    if statement.vendor_id:
        p_stmt = p_stmt.where(Payable.vendor_id == statement.vendor_id)
    elif statement.driver_id:
        p_stmt = p_stmt.where(Payable.driver_id == statement.driver_id)
    if statement.period_start:
        p_stmt = p_stmt.where(Payable.created_at >= statement.period_start)
    if statement.period_end:
        p_stmt = p_stmt.where(Payable.created_at <= statement.period_end)
    payables = list((await db.execute(p_stmt.order_by(Payable.created_at.asc()))).scalars().all())

    pdf_bytes = generate_settlement_statement_pdf_bytes(statement, org, payee_name, payables=payables)
    pdf_url = await upload_document_to_r2(
        file_bytes=pdf_bytes,
        file_name=f"{statement.statement_number}.pdf",
        content_type="application/pdf",
        folder=f"zolexora/{current_org_user.organisation_id}/settlement-statements",
    )
    statement.pdf_url = pdf_url
    await db.commit()
    return {"pdf_url": pdf_url}


@router.get("/{payable_id}", response_model=PayableResponse)
async def get_payable(
    payable_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_VIEW_DEP),
):
    query = await db.execute(
        select(Payable)
        .options(selectinload(Payable.lines))
        .where(Payable.id == payable_id, Payable.organisation_id == current_org_user.organisation_id)
    )
    payable = query.scalar_one_or_none()
    if not payable:
        raise HTTPException(status_code=404, detail="Payable not found")
    scope = await resolve_operational_scope(current_org_user, db)
    await ensure_scoped_entity(
        current_org_user,
        db,
        Payable,
        payable.id,
        payable_scope_clause(scope, current_org_user.organisation_id),
        "payable",
        scope=scope,
    )
    return (await _enrich_payables(db, [payable]))[0]


@router.post("/{payable_id}/approve")
async def approve_payable(
    payable_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_APPROVE_DEP),
):
    query = await db.execute(
        select(Payable)
        .where(Payable.id == payable_id, Payable.organisation_id == current_org_user.organisation_id)
        .with_for_update()
    )
    payable = query.scalar_one_or_none()
    
    if not payable:
        raise HTTPException(status_code=404, detail="Payable not found")
    scope = await resolve_operational_scope(current_org_user, db)
    await ensure_scoped_entity(
        current_org_user,
        db,
        Payable,
        payable.id,
        payable_scope_clause(scope, current_org_user.organisation_id),
        "payable",
        scope=scope,
    )
        
    if payable.status != PayableStatus.DRAFT:
        raise HTTPException(status_code=400, detail="Only DRAFT payables can be approved")

    await ensure_open_financial_period(
        db,
        current_org_user.organisation_id,
        payable.created_at,
        action="approve a payable",
    )
    payable.status = PayableStatus.APPROVED
    record_financial_audit(
        db,
        current_org_user.organisation_id,
        entity_type="payable",
        entity_id=payable.id,
        action="APPROVED",
        actor_id=getattr(current_org_user, "user_id", None),
        old_values={"status": PayableStatus.DRAFT.value},
        new_values={"status": PayableStatus.APPROVED.value},
    )
    await db.commit()
    return {"message": "Payable approved successfully"}


@router.post("/{payable_id}/cancel")
async def cancel_payable(
    payable_id: uuid.UUID,
    req: PayableCancelRequest | None = None,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_APPROVE_DEP),
):
    """Cancel an unsettled DRAFT or APPROVED payable."""
    payable = (
        await db.execute(
            select(Payable)
            .where(Payable.id == payable_id, Payable.organisation_id == current_org_user.organisation_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if not payable:
        raise HTTPException(status_code=404, detail="Payable not found")

    scope = await resolve_operational_scope(current_org_user, db)
    await ensure_scoped_entity(
        current_org_user,
        db,
        Payable,
        payable.id,
        payable_scope_clause(scope, current_org_user.organisation_id),
        "payable",
        scope=scope,
    )
    if payable.status in (PayableStatus.SETTLED, PayableStatus.CANCELLED):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot cancel a payable in status {payable.status.value}",
        )
    has_settlement = (
        await db.execute(select(Settlement.id).where(Settlement.payable_id == payable.id).limit(1))
    ).scalar_one_or_none()
    if has_settlement is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot cancel a payable that already has recorded settlements",
        )

    await ensure_open_financial_period(
        db,
        current_org_user.organisation_id,
        payable.created_at,
        action="cancel a payable",
    )
    prev_status = payable.status.value
    payable.status = PayableStatus.CANCELLED
    if req and req.reason:
        payable.notes = f"{payable.notes} | Cancelled: {req.reason}" if payable.notes else f"Cancelled: {req.reason}"
    record_financial_audit(
        db,
        current_org_user.organisation_id,
        entity_type="payable",
        entity_id=payable.id,
        action="CANCELLED",
        actor_id=getattr(current_org_user, "user_id", None),
        old_values={"status": prev_status},
        new_values={"status": PayableStatus.CANCELLED.value, "reason": req.reason if req else None},
    )
    await db.commit()
    return {"message": "Payable cancelled successfully"}


@router.post("/{payable_id}/settlements", response_model=SettlementResponse, status_code=status.HTTP_201_CREATED)
async def create_settlement(
    payable_id: uuid.UUID,
    request: SettlementCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_SETTLE_DEP),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """
    Record a payment made against an APPROVED payable.
    """
    query = await db.execute(
        select(Payable)
        .where(Payable.id == payable_id, Payable.organisation_id == current_org_user.organisation_id)
        .with_for_update()
    )
    payable = query.scalar_one_or_none()
    
    if not payable:
        raise HTTPException(status_code=404, detail="Payable not found")
    scope = await resolve_operational_scope(current_org_user, db)
    await ensure_scoped_entity(
        current_org_user,
        db,
        Payable,
        payable.id,
        payable_scope_clause(scope, current_org_user.organisation_id),
        "payable",
        scope=scope,
    )
        
    if payable.status != PayableStatus.APPROVED:
        raise HTTPException(status_code=400, detail="Cannot settle a payable that is not APPROVED")

    await ensure_open_financial_period(
        db,
        current_org_user.organisation_id,
        request.settlement_date,
        action="record a settlement",
    )
    settled_total = Decimal(
        str(
            await db.scalar(
                select(func.coalesce(func.sum(Settlement.amount), 0)).where(Settlement.payable_id == payable.id)
            )
            or 0
        )
    )
    remaining_balance = payable.grand_total - settled_total
    if request.amount > remaining_balance:
        raise HTTPException(
            status_code=400,
            detail=f"Settlement amount ({request.amount}) exceeds remaining payable balance ({max(Decimal('0.00'), remaining_balance)})",
        )

    settlement = Settlement(
        id=uuid.uuid4(),
        payable_id=payable.id,
        amount=request.amount,
        settlement_date=request.settlement_date,
        payment_reference=request.payment_reference,
        notes=request.notes,
        created_by_user_id=current_user.id
    )
    
    db.add(settlement)
    
    if settled_total + request.amount >= payable.grand_total:
        payable.status = PayableStatus.SETTLED

    record_financial_audit(
        db,
        current_org_user.organisation_id,
        entity_type="settlement",
        entity_id=settlement.id,
        action="CREATED",
        actor_id=current_user.id,
        new_values={
            "payable_id": payable.id,
            "amount": request.amount,
            "payable_status": payable.status.value,
        },
    )
    await db.commit()
    await db.refresh(settlement)
    
    return settlement


@router.get("/{payable_id}/settlements", response_model=List[SettlementResponse])
async def list_settlements_for_payable(
    payable_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_VIEW_DEP),
):
    # Verify ownership
    query = await db.execute(
        select(Payable).where(Payable.id == payable_id, Payable.organisation_id == current_org_user.organisation_id)
    )
    if not query.scalar_one_or_none():
        raise HTTPException(status_code=404, detail="Payable not found")
    scope = await resolve_operational_scope(current_org_user, db)
    await ensure_scoped_entity(
        current_org_user,
        db,
        Payable,
        payable_id,
        payable_scope_clause(scope, current_org_user.organisation_id),
        "payable",
        scope=scope,
    )
        
    s_query = await db.execute(
        select(Settlement)
        .where(Settlement.payable_id == payable_id)
        .order_by(Settlement.created_at.desc())
    )
    return s_query.scalars().all()


@router.post("/{payable_id}/pdf")
async def generate_payable_pdf(
    payable_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_VIEW_DEP),
):
    query = await db.execute(
        select(Payable).options(selectinload(Payable.lines))
        .where(Payable.id == payable_id, Payable.organisation_id == current_org_user.organisation_id)
    )
    payable = query.scalar_one_or_none()
    
    if not payable:
        raise HTTPException(status_code=404, detail="Payable not found")
    scope = await resolve_operational_scope(current_org_user, db)
    await ensure_scoped_entity(
        current_org_user,
        db,
        Payable,
        payable.id,
        payable_scope_clause(scope, current_org_user.organisation_id),
        "payable",
        scope=scope,
    )
        
    org_query = await db.execute(select(Organisation).where(Organisation.id == current_org_user.organisation_id))
    org = org_query.scalar_one_or_none()
    
    vendor = None
    if payable.vendor_id:
        v_query = await db.execute(
            select(Vendor).where(
                Vendor.id == payable.vendor_id,
                Vendor.organisation_id == current_org_user.organisation_id,
            )
        )
        vendor = v_query.scalar_one_or_none()
    elif payable.driver_id:
        # Fallback to driver
        d_query = await db.execute(
            select(Driver).where(
                Driver.id == payable.driver_id,
                Driver.organisation_id == current_org_user.organisation_id,
            )
        )
        driver = d_query.scalar_one_or_none()
        if driver:
            # The PDF only needs a payee name
            vendor = SimpleNamespace(name=driver.full_name)
            
    pdf_bytes = generate_vendor_payable_pdf_bytes(payable, org, vendor)
    
    filename = f"{payable.reference_number}.pdf"
    folder = f"zolexora/{current_org_user.organisation_id}/payables"
    
    pdf_url = await upload_document_to_r2(
        file_bytes=pdf_bytes,
        file_name=filename,
        content_type="application/pdf",
        folder=folder,
    )
    
    return {"pdf_url": pdf_url}
