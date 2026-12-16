import uuid
import datetime
from decimal import Decimal
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select

from app.db.session import get_db
from app.auth.dependencies import (
    AuthenticatedUser,
    get_current_user,
    require_any_permission,
    require_permission,
)
from app.modules.finance.invoices.models import (
    FinancialAdjustmentNote,
    FinancialAdjustmentNoteLine,
    FinancialAdjustmentNoteTaxLine,
    Invoice,
    InvoiceStatus,
    NoteStatus,
    NoteType,
)
from app.modules.finance.invoices.adjustment_schemas import AdjustmentNoteCreateRequest, AdjustmentNoteResponse
from app.modules.finance.pl.guards import ensure_open_financial_period, record_financial_audit
from app.modules.operations.access_scope import invoice_scope_clause, resolve_operational_scope

router = APIRouter(prefix="/adjustments", tags=["Adjustments"])

_ADJUSTMENT_VIEW_DEP = require_any_permission("finance.billing.view", "reports.finance.view")
_ADJUSTMENT_WRITE_DEP = require_permission("finance.billing.adjust")

def _generate_note_number(note_type: NoteType) -> str:
    prefix = "CN" if note_type == NoteType.CREDIT else "DN"
    return f"{prefix}-{uuid.uuid4().hex[:8].upper()}"

@router.post("", response_model=AdjustmentNoteResponse, status_code=status.HTTP_201_CREATED)
async def create_adjustment_note(
    request: AdjustmentNoteCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_ADJUSTMENT_WRITE_DEP),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    # Verify invoice & enforce caller scope
    scope = await resolve_operational_scope(current_org_user, db)
    if scope.is_persona_scoped:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Adjustment notes are restricted to internal staff")
    inv_clause = invoice_scope_clause(scope, current_org_user.organisation_id)
    inv_stmt = (
        select(Invoice)
        .where(
            Invoice.id == request.invoice_id,
            Invoice.organisation_id == current_org_user.organisation_id,
        )
        .with_for_update()
    )
    if inv_clause is not None:
        inv_stmt = inv_stmt.where(inv_clause)
    invoice_query = await db.execute(inv_stmt)
    invoice = invoice_query.scalar_one_or_none()
    if not invoice:
        raise HTTPException(status_code=404, detail="Invoice not found")
    if invoice.status in (InvoiceStatus.DRAFT, InvoiceStatus.CANCELLED, InvoiceStatus.VOID):
        raise HTTPException(status_code=400, detail=f"Cannot issue adjustment note for a {invoice.status.value} invoice")
    if invoice.customer_id != request.customer_id:
        raise HTTPException(status_code=400, detail="Adjustment customer must match the invoice customer")

    await ensure_open_financial_period(
        db, current_org_user.organisation_id, request.note_date, action="issue an adjustment note"
    )
    note = FinancialAdjustmentNote(
        id=uuid.uuid4(),
        organisation_id=current_org_user.organisation_id,
        customer_id=request.customer_id,
        invoice_id=request.invoice_id,
        note_type=request.note_type,
        note_number=_generate_note_number(request.note_type),
        note_date=request.note_date,
        reason=request.reason,
        currency=invoice.currency,
        status=NoteStatus.FINALIZED,  # Auto-finalize for simplicity, but could be DRAFT
        created_by_user_id=current_user.id,
        finalized_at=datetime.datetime.now(datetime.timezone.utc)
    )
    
    subtotal = Decimal("0.0")
    for line in request.lines:
        subtotal += line.amount
        note.lines.append(FinancialAdjustmentNoteLine(description=line.description, amount=line.amount))
        
    tax_amount = Decimal("0.0")
    for tl in request.tax_lines:
        tax_amount += tl.tax_amount
        note.tax_lines.append(FinancialAdjustmentNoteTaxLine(tax_name=tl.tax_name, tax_amount=tl.tax_amount))
        
    note.subtotal = subtotal
    note.tax_amount = tax_amount
    note.grand_total = subtotal + tax_amount

    if note.note_type == NoteType.CREDIT:
        if note.grand_total > invoice.amount_due:
            raise HTTPException(
                status_code=400,
                detail="Credit note total cannot exceed the invoice's remaining amount due",
            )
        invoice.amount_due = invoice.amount_due - note.grand_total
        if invoice.amount_due == 0 and invoice.status in (
            InvoiceStatus.FINALIZED,
            InvoiceStatus.PARTIALLY_PAID,
            InvoiceStatus.OVERDUE,
        ):
            invoice.status = InvoiceStatus.PAID
    elif note.note_type == NoteType.DEBIT:
        invoice.amount_due += note.grand_total
        if invoice.status == InvoiceStatus.PAID and invoice.amount_due > 0:
            invoice.status = InvoiceStatus.PARTIALLY_PAID if invoice.amount_paid > 0 else InvoiceStatus.FINALIZED
    invoice.pdf_url = None

    db.add(note)
    record_financial_audit(
        db,
        current_org_user.organisation_id,
        entity_type="adjustment_note",
        entity_id=note.id,
        action="CREATED",
        actor_id=current_user.id,
        new_values={
            "note_number": note.note_number,
            "note_type": note.note_type.value,
            "invoice_id": invoice.id,
            "grand_total": note.grand_total,
            "invoice_amount_due": invoice.amount_due,
        },
    )
    await db.commit()
    await db.refresh(note)
    return note

@router.get("", response_model=List[AdjustmentNoteResponse])
async def list_adjustment_notes(
    note_type: Optional[NoteType] = None,
    invoice_id: Optional[uuid.UUID] = None,
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_ADJUSTMENT_VIEW_DEP),
):
    stmt = select(FinancialAdjustmentNote).where(FinancialAdjustmentNote.organisation_id == current_org_user.organisation_id)
    scope = await resolve_operational_scope(current_org_user, db)
    inv_clause = invoice_scope_clause(scope, current_org_user.organisation_id)
    if inv_clause is not None:
        scoped_invoices = select(Invoice.id).where(
            Invoice.organisation_id == current_org_user.organisation_id,
            inv_clause,
        )
        stmt = stmt.where(FinancialAdjustmentNote.invoice_id.in_(scoped_invoices))
    if note_type:
        stmt = stmt.where(FinancialAdjustmentNote.note_type == note_type)
    if invoice_id:
        stmt = stmt.where(FinancialAdjustmentNote.invoice_id == invoice_id)
        
    query = await db.execute(
        stmt.order_by(FinancialAdjustmentNote.created_at.desc(), FinancialAdjustmentNote.id.desc())
        .offset(skip)
        .limit(limit)
    )
    return query.scalars().all()
