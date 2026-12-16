import csv
import datetime
import io
import uuid
from typing import List
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.db.session import get_db
from app.auth.dependencies import (
    AuthenticatedUser,
    get_current_user,
    require_any_permission,
    require_permission,
)
from app.modules.finance.payments.schemas import PaymentCreateRequest, PaymentResponse
from app.modules.finance.payments.models import Payment, PaymentAllocation, PaymentStatus
from app.modules.finance.invoices.models import Invoice, InvoiceStatus
from app.modules.operations.access_scope import (
    ensure_client_access,
    ensure_scoped_entity,
    invoice_scope_clause,
    payment_scope_clause,
    resolve_operational_scope,
)

router = APIRouter(prefix="/payments", tags=["Payments"])

MAX_BANK_STATEMENT_BYTES = 5 * 1024 * 1024
MAX_BANK_STATEMENT_ROWS = 10_000
_PAYMENT_VIEW_DEP = require_any_permission("finance.vendor_payments.view", "finance.billing.view", "reports.finance.view")
_PAYMENT_RECORD_DEP = require_permission("finance.vendor_payments.record_payment")
_PAYMENT_RECONCILE_DEP = require_permission("finance.vendor_payments.reconcile_statement")

@router.post("", response_model=PaymentResponse, status_code=status.HTTP_201_CREATED)
async def create_payment(
    request: PaymentCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYMENT_RECORD_DEP),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """
    Record an incoming payment and allocate it against one or more invoices.
    """
    invoice_ids = [alloc.invoice_id for alloc in request.allocations]
    if len(invoice_ids) != len(set(invoice_ids)):
        raise HTTPException(status_code=400, detail="Each invoice may appear only once in an allocation")

    total_allocated = sum(alloc.amount_allocated for alloc in request.allocations)
    if total_allocated > request.amount:
        raise HTTPException(status_code=400, detail="Total allocated amount cannot exceed payment amount")

    scope = await resolve_operational_scope(current_org_user, db)
    if scope.is_ou_restricted and not scope.operating_unit_ids:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You must be assigned to an Operating Unit before recording payments.",
        )
    if request.customer_id is not None and not invoice_ids:
        await ensure_client_access(current_org_user, db, request.customer_id, scope=scope)
        
    payment = Payment(
        organisation_id=current_org_user.organisation_id,
        customer_id=request.customer_id,
        provider=request.provider,
        provider_transaction_id=request.provider_transaction_id,
        payment_method=request.payment_method,
        amount=request.amount,
        unallocated_amount=request.amount - total_allocated,
        currency=request.currency,
        payment_date=request.payment_date,
        status=PaymentStatus.SUCCESS, # Assume success for manual entry
        notes=request.notes,
        metadata_={},
        created_by_user_id=current_user.id
    )
    db.add(payment)
    await db.flush() # Get payment.id
    
    invoice_by_id = {}
    if invoice_ids:
        invoice_query = await db.execute(
            select(Invoice).where(
                Invoice.id.in_(invoice_ids),
                Invoice.organisation_id == current_org_user.organisation_id,
            )
        )
        invoice_by_id = {invoice.id: invoice for invoice in invoice_query.scalars().all()}

    # Process allocations and update invoices without one query per allocation.
    inv_clause = invoice_scope_clause(scope, current_org_user.organisation_id)
    for alloc in request.allocations:
        invoice = invoice_by_id.get(alloc.invoice_id)
        if not invoice:
            raise HTTPException(status_code=404, detail=f"Invoice {alloc.invoice_id} not found")
        if inv_clause is not None:
            await ensure_scoped_entity(
                current_org_user, db, Invoice, invoice.id, inv_clause, "invoice", scope=scope
            )
            
        if payment.customer_id is None:
            payment.customer_id = invoice.customer_id
        elif invoice.customer_id != payment.customer_id:
            raise HTTPException(status_code=400, detail=f"Invoice {invoice.id} belongs to a different customer")

        if invoice.status not in [InvoiceStatus.FINALIZED, InvoiceStatus.PARTIALLY_PAID]:
            raise HTTPException(status_code=400, detail=f"Cannot allocate payment to invoice {invoice.id} because it is {invoice.status}")
            
        if alloc.amount_allocated > invoice.amount_due:
            raise HTTPException(status_code=400, detail=f"Allocation ({alloc.amount_allocated}) exceeds amount due ({invoice.amount_due}) for invoice {invoice.id}")
            
        pa = PaymentAllocation(
            payment_id=payment.id,
            invoice_id=invoice.id,
            amount_allocated=alloc.amount_allocated
        )
        db.add(pa)
        
        invoice.amount_paid += alloc.amount_allocated
        invoice.amount_due -= alloc.amount_allocated
        
        if invoice.amount_due == 0:
            invoice.status = InvoiceStatus.PAID
        elif invoice.amount_paid > 0:
            invoice.status = InvoiceStatus.PARTIALLY_PAID
            
    await db.commit()
    await db.refresh(payment)
    await db.refresh(payment, ["allocations"])
    return payment

@router.get("", response_model=List[PaymentResponse])
async def list_payments(
    skip: int = 0,
    limit: int = 100,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYMENT_VIEW_DEP),
):
    scope = await resolve_operational_scope(current_org_user, db)
    clause = payment_scope_clause(scope, current_org_user.organisation_id)
    filters = [Payment.organisation_id == current_org_user.organisation_id]
    if clause is not None:
        filters.append(clause)
    query = await db.execute(
        select(Payment)
        .options(selectinload(Payment.allocations))
        .where(*filters)
        .order_by(Payment.created_at.desc(), Payment.id.desc())
        .offset(max(skip, 0))
        .limit(min(max(limit, 1), 500))
    )
    return query.scalars().all()

@router.get("/{payment_id}", response_model=PaymentResponse)
async def get_payment(
    payment_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYMENT_VIEW_DEP),
):
    query = await db.execute(
        select(Payment)
        .options(selectinload(Payment.allocations))
        .where(Payment.id == payment_id, Payment.organisation_id == current_org_user.organisation_id)
    )
    payment = query.scalar_one_or_none()
    if not payment:
        raise HTTPException(status_code=404, detail="Payment not found")
    scope = await resolve_operational_scope(current_org_user, db)
    await ensure_scoped_entity(
        current_org_user,
        db,
        Payment,
        payment.id,
        payment_scope_clause(scope, current_org_user.organisation_id),
        "payment",
        scope=scope,
    )
    return payment

@router.post("/reconcile-statement")
async def reconcile_bank_statement(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYMENT_RECONCILE_DEP),
):
    """
    Upload a CSV bank statement to automatically reconcile payments.
    Expected CSV columns: date, amount, reference_number
    """
    if not file.filename.endswith(".csv"):
        raise HTTPException(status_code=400, detail="Only CSV files are supported")
        
    contents = await file.read(MAX_BANK_STATEMENT_BYTES + 1)
    if len(contents) > MAX_BANK_STATEMENT_BYTES:
        raise HTTPException(status_code=413, detail="Bank statement exceeds the 5 MB limit")
    try:
        decoded = contents.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(status_code=400, detail="Bank statement must be UTF-8 encoded CSV") from exc
    reader = csv.DictReader(io.StringIO(decoded))
    parsed_rows = list(reader)
    if len(parsed_rows) > MAX_BANK_STATEMENT_ROWS:
        raise HTTPException(status_code=413, detail="Bank statement contains too many rows")

    references = {
        row.get("reference_number", "").strip()
        for row in parsed_rows
        if row.get("reference_number", "").strip()
    }
    pending_by_reference = {}
    if references:
        scope = await resolve_operational_scope(current_org_user, db)
        p_clause = payment_scope_clause(scope, current_org_user.organisation_id)
        p_filters = [
            Payment.provider_transaction_id.in_(references),
            Payment.organisation_id == current_org_user.organisation_id,
            Payment.reconciled_at.is_(None),
        ]
        if p_clause is not None:
            p_filters.append(p_clause)
        pending_query = await db.execute(select(Payment).where(*p_filters))
        pending_by_reference = {
            payment.provider_transaction_id: payment
            for payment in pending_query.scalars().all()
            if payment.provider_transaction_id
        }
    
    matched_count = 0
    unmatched_count = 0
    errors = []
    
    for row_idx, row in enumerate(parsed_rows, start=2):
        ref_num = row.get("reference_number", "").strip()
        if not ref_num:
            unmatched_count += 1
            errors.append(f"Row {row_idx}: Missing reference_number")
            continue
            
        # Consume a matching pending payment once; all references were loaded in
        # one query above instead of issuing one query per CSV row.
        payment = pending_by_reference.pop(ref_num, None)
        
        if payment:
            # We found a match, reconcile it
            payment.reconciled_at = datetime.datetime.now(datetime.timezone.utc)
            matched_count += 1
        else:
            unmatched_count += 1
            errors.append(f"Row {row_idx}: No pending payment found for reference {ref_num}")
            
    await db.commit()
    
    return {
        "status": "success",
        "message": "Bank statement processed",
        "matched_payments": matched_count,
        "unmatched_rows": unmatched_count,
        "errors": errors[:10] # Return up to 10 errors for brevity
    }

