import uuid
import datetime
from decimal import Decimal, ROUND_HALF_UP
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import case, func, select

from app.db.session import get_db
from app.auth.dependencies import AuthenticatedUser, require_any_permission
from app.modules.finance.pl.schemas import PnLSummaryResponse

from app.modules.finance.invoices.enums import NoteStatus, NoteType
from app.modules.finance.invoices.models import FinancialAdjustmentNote, Invoice, InvoiceStatus
from app.modules.finance.payables.models import Payable, PayableStatus
from app.modules.finance.expenses.models import Expense
from app.modules.finance.pl.guards import record_financial_audit
from app.modules.finance.pl.models import FinancialAuditLog, FinancialPeriod, PeriodStatus
from app.modules.operations.access_scope import (
    expense_scope_clause,
    invoice_scope_clause,
    payable_scope_clause,
    resolve_operational_scope,
)

router = APIRouter(prefix="/pl", tags=["Profit & Loss"])

def _round(value: float | Decimal | None) -> Decimal:
    if value is None:
        return Decimal("0.00")
    return Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

@router.get("/summary", response_model=PnLSummaryResponse)
async def get_pnl_summary(
    start_date: Optional[datetime.date] = Query(None, description="Filter from this date"),
    end_date: Optional[datetime.date] = Query(None, description="Filter to this date"),
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(require_any_permission("reports.finance.view", "finance.billing.view")),
):
    """
    Calculate high-level P&L metrics based on recognized financial documents.
    Revenue: FINALIZED, PARTIALLY_PAID, PAID, and OVERDUE invoices plus finalized Credit/Debit notes.
    Costs: APPROVED, SETTLED payables + all captured Expenses.
    """
    scope = await resolve_operational_scope(current_org_user, db)
    inv_clause = invoice_scope_clause(scope, current_org_user.organisation_id)
    pay_clause = payable_scope_clause(scope, current_org_user.organisation_id)
    exp_clause = expense_scope_clause(scope, current_org_user.organisation_id)
    start_dt = (
        datetime.datetime.combine(start_date, datetime.time.min, tzinfo=datetime.timezone.utc)
        if start_date
        else None
    )
    end_dt = (
        datetime.datetime.combine(end_date, datetime.time.max, tzinfo=datetime.timezone.utc)
        if end_date
        else None
    )
    recognized_invoice_statuses = [
        InvoiceStatus.FINALIZED,
        InvoiceStatus.PARTIALLY_PAID,
        InvoiceStatus.PAID,
        InvoiceStatus.OVERDUE,
    ]

    # 1. Revenue Calculation (recognized invoices + finalized Credit/Debit Notes)
    inv_filters = [
        Invoice.organisation_id == current_org_user.organisation_id,
        Invoice.status.in_(recognized_invoice_statuses),
    ]
    if inv_clause is not None:
        inv_filters.append(inv_clause)
    if start_dt is not None:
        inv_filters.append(Invoice.invoice_date >= start_dt)
    if end_dt is not None:
        inv_filters.append(Invoice.invoice_date <= end_dt)

    inv_row = (
        await db.execute(
            select(
                func.sum(Invoice.grand_total).label("gross"),
                func.sum(Invoice.taxable_amount).label("net"),
                func.sum(Invoice.tax_amount).label("taxes"),
            ).where(*inv_filters)
        )
    ).one()

    note_sign = case(
        (FinancialAdjustmentNote.note_type == NoteType.CREDIT, -1),
        else_=1,
    )
    adj_filters = [
        FinancialAdjustmentNote.organisation_id == current_org_user.organisation_id,
        FinancialAdjustmentNote.status == NoteStatus.FINALIZED,
        Invoice.organisation_id == current_org_user.organisation_id,
        Invoice.status.in_(recognized_invoice_statuses),
    ]
    if inv_clause is not None:
        adj_filters.append(inv_clause)
    if start_dt is not None:
        adj_filters.append(FinancialAdjustmentNote.note_date >= start_dt)
    if end_dt is not None:
        adj_filters.append(FinancialAdjustmentNote.note_date <= end_dt)

    adj_row = (
        await db.execute(
            select(
                func.coalesce(func.sum(note_sign * FinancialAdjustmentNote.grand_total), 0).label("gross"),
                func.coalesce(func.sum(note_sign * FinancialAdjustmentNote.subtotal), 0).label("net"),
                func.coalesce(func.sum(note_sign * FinancialAdjustmentNote.tax_amount), 0).label("taxes"),
            )
            .join(Invoice, Invoice.id == FinancialAdjustmentNote.invoice_id)
            .where(*adj_filters)
        )
    ).one()

    rev_gross = _round((inv_row.gross or Decimal("0.00")) + Decimal(str(adj_row.gross or 0)))
    rev_net = _round((inv_row.net or Decimal("0.00")) + Decimal(str(adj_row.net or 0)))
    taxes_coll = _round((inv_row.taxes or Decimal("0.00")) + Decimal(str(adj_row.taxes or 0)))

    # 2. Payables Calculation
    pay_filters = [
        Payable.organisation_id == current_org_user.organisation_id,
        Payable.status.in_([PayableStatus.APPROVED, PayableStatus.SETTLED]),
    ]
    if pay_clause is not None:
        pay_filters.append(pay_clause)
    if start_dt is not None:
        pay_filters.append(Payable.created_at >= start_dt)
    if end_dt is not None:
        pay_filters.append(Payable.created_at <= end_dt)

    pay_res = await db.execute(select(func.sum(Payable.grand_total)).where(*pay_filters))
    payables_total = _round(pay_res.scalar())

    # 3. Expenses Calculation
    exp_filters = [Expense.organisation_id == current_org_user.organisation_id]
    if exp_clause is not None:
        exp_filters.append(exp_clause)
    if start_dt is not None:
        exp_filters.append(Expense.expense_date >= start_dt)
    if end_dt is not None:
        exp_filters.append(Expense.expense_date <= end_dt)

    exp_res = await db.execute(select(func.sum(Expense.amount)).where(*exp_filters))
    expenses_total = _round(exp_res.scalar())
    
    # Aggregation
    total_direct_costs = payables_total + expenses_total
    gross_profit = rev_net - total_direct_costs
    
    margin_pct = Decimal("0.00")
    if rev_net > 0:
        margin_pct = _round((gross_profit / rev_net) * Decimal("100.0"))
        
    return PnLSummaryResponse(
        organisation_id=str(current_org_user.organisation_id),
        start_date=start_date,
        end_date=end_date,
        total_revenue_gross=rev_gross,
        total_revenue_net=rev_net,
        total_taxes_collected=taxes_coll,
        total_vendor_driver_payables=payables_total,
        total_operational_expenses=expenses_total,
        total_direct_costs=total_direct_costs,
        gross_profit=gross_profit,
        gross_margin_percentage=margin_pct
    )

class PeriodCreateSchema(BaseModel):
    period_name: str
    start_date: datetime.date
    end_date: datetime.date

@router.post("/periods")
async def create_financial_period(
    req: PeriodCreateSchema,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(require_any_permission("reports.finance.export")),
):
    period_name = req.period_name.strip()
    if not period_name:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="period_name is required")
    if req.end_date < req.start_date:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="end_date cannot precede start_date")

    start_dt = datetime.datetime.combine(req.start_date, datetime.time.min, tzinfo=datetime.timezone.utc)
    end_dt = datetime.datetime.combine(req.end_date, datetime.time.max, tzinfo=datetime.timezone.utc)

    duplicate = (
        await db.execute(
            select(FinancialPeriod.id).where(
                FinancialPeriod.organisation_id == current_org_user.organisation_id,
                FinancialPeriod.period_name == period_name,
            )
        )
    ).scalar_one_or_none()
    if duplicate:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Financial period '{period_name}' already exists")

    overlapping = (
        await db.execute(
            select(FinancialPeriod.period_name).where(
                FinancialPeriod.organisation_id == current_org_user.organisation_id,
                FinancialPeriod.start_date <= end_dt,
                FinancialPeriod.end_date >= start_dt,
            ).limit(1)
        )
    ).scalar_one_or_none()
    if overlapping:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Financial period dates overlap existing period '{overlapping}'",
        )

    period = FinancialPeriod(
        id=uuid.uuid4(),
        organisation_id=current_org_user.organisation_id,
        period_name=period_name,
        start_date=start_dt,
        end_date=end_dt,
        status=PeriodStatus.OPEN,
        opened_at=datetime.datetime.now(datetime.timezone.utc),
    )
    db.add(period)
    record_financial_audit(
        db,
        current_org_user.organisation_id,
        entity_type="financial_period",
        entity_id=period.id,
        action="CREATED",
        actor_id=getattr(current_org_user, "user_id", None),
        new_values={"period_name": period_name, "start_date": req.start_date, "end_date": req.end_date, "status": "OPEN"},
    )
    await db.commit()
    await db.refresh(period)
    return period

@router.post("/periods/{period_id}/close")
async def close_financial_period(
    period_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(require_any_permission("reports.finance.export")),
):
    query = await db.execute(select(FinancialPeriod).where(FinancialPeriod.id == period_id, FinancialPeriod.organisation_id == current_org_user.organisation_id))
    period = query.scalar_one_or_none()
    if not period:
        raise HTTPException(404, "Period not found")
    if period.status == PeriodStatus.CLOSED:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Financial period is already closed")

    period.status = PeriodStatus.CLOSED
    period.closed_at = datetime.datetime.now(datetime.timezone.utc)
    period.closed_by_user_id = current_org_user.user_id
    record_financial_audit(
        db,
        current_org_user.organisation_id,
        entity_type="financial_period",
        entity_id=period.id,
        action="CLOSED",
        actor_id=getattr(current_org_user, "user_id", None),
        old_values={"status": PeriodStatus.OPEN.value},
        new_values={"status": PeriodStatus.CLOSED.value, "period_name": period.period_name},
    )

    await db.commit()
    return {"message": "Period closed"}

@router.get("/periods")
async def list_financial_periods(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(require_any_permission("reports.finance.view", "finance.billing.view")),
):
    query = await db.execute(
        select(FinancialPeriod)
        .where(FinancialPeriod.organisation_id == current_org_user.organisation_id)
        .order_by(FinancialPeriod.start_date.desc())
        .offset(skip)
        .limit(limit)
    )
    return query.scalars().all()


@router.get("/audit-logs")
async def list_financial_audit_logs(
    entity_type: Optional[str] = Query(None),
    entity_id: Optional[str] = Query(None),
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(require_any_permission("reports.finance.view", "finance.billing.view")),
):
    filters = [FinancialAuditLog.organisation_id == current_org_user.organisation_id]
    if entity_type:
        filters.append(FinancialAuditLog.entity_type == entity_type)
    if entity_id:
        filters.append(FinancialAuditLog.entity_id == entity_id)
    rows = (
        await db.execute(
            select(FinancialAuditLog)
            .where(*filters)
            .order_by(FinancialAuditLog.timestamp.desc(), FinancialAuditLog.id.desc())
            .offset(skip)
            .limit(limit)
        )
    ).scalars().all()
    return rows
