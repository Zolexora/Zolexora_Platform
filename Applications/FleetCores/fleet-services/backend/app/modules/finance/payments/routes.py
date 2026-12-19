import csv
import datetime
import io
import uuid
from decimal import Decimal, InvalidOperation
from typing import List
from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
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
from app.modules.finance.payments.schemas import (
    PaymentAllocateRequest,
    PaymentAllocationCreate,
    PaymentCreateRequest,
    PaymentResponse,
)
from app.modules.finance.payments.models import Payment, PaymentAllocation, PaymentStatus
from app.modules.finance.invoices.models import Invoice, InvoiceStatus
from app.modules.finance.pl.guards import ensure_open_financial_period, record_financial_audit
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

async def _apply_payment_allocations(
    db: AsyncSession,
    current_org_user: AuthenticatedUser,
    scope,
    payment: Payment,
    allocations: List[PaymentAllocationCreate],
) -> None:
    invoice_ids = [alloc.invoice_id for alloc in allocations]
    if not invoice_ids:
        return
    invoice_query = await db.execute(
        select(Invoice)
        .where(
            Invoice.id.in_(invoice_ids),
            Invoice.organisation_id == current_org_user.organisation_id,
        )
        .order_by(Invoice.id)
        .with_for_update()
    )
    invoice_by_id = {invoice.id: invoice for invoice in invoice_query.scalars().all()}
    inv_clause = invoice_scope_clause(scope, current_org_user.organisation_id)

    for alloc in allocations:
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

        if invoice.status not in [InvoiceStatus.FINALIZED, InvoiceStatus.PARTIALLY_PAID, InvoiceStatus.OVERDUE]:
            raise HTTPException(status_code=400, detail=f"Cannot allocate payment to invoice {invoice.id} because it is {invoice.status}")
        if invoice.currency != payment.currency:
            raise HTTPException(status_code=400, detail=f"Payment currency ({payment.currency}) does not match invoice currency ({invoice.currency})")
        if alloc.amount_allocated > invoice.amount_due:
            raise HTTPException(status_code=400, detail=f"Allocation ({alloc.amount_allocated}) exceeds amount due ({invoice.amount_due}) for invoice {invoice.id}")

        db.add(
            PaymentAllocation(
                payment_id=payment.id,
                invoice_id=invoice.id,
                amount_allocated=alloc.amount_allocated,
            )
        )
        invoice.amount_paid += alloc.amount_allocated
        invoice.amount_due -= alloc.amount_allocated
        invoice.pdf_url = None
        if invoice.amount_due == 0:
            invoice.status = InvoiceStatus.PAID
        elif invoice.amount_paid > 0:
            invoice.status = InvoiceStatus.PARTIALLY_PAID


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

    await ensure_open_financial_period(
        db, current_org_user.organisation_id, request.payment_date, action="record a payment"
    )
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

    await _apply_payment_allocations(db, current_org_user, scope, payment, request.allocations)
    record_financial_audit(
        db,
        current_org_user.organisation_id,
        entity_type="payment",
        entity_id=payment.id,
        action="CREATED",
        actor_id=current_user.id,
        new_values={
            "amount": payment.amount,
            "unallocated_amount": payment.unallocated_amount,
            "customer_id": payment.customer_id,
            "allocations": len(request.allocations),
        },
    )

    await db.commit()
    await db.refresh(payment)
    await db.refresh(payment, ["allocations"])
    return payment

@router.get("", response_model=List[PaymentResponse])
async def list_payments(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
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


@router.post("/{payment_id}/allocate", response_model=PaymentResponse)
async def allocate_payment(
    payment_id: uuid.UUID,
    request: PaymentAllocateRequest,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYMENT_RECORD_DEP),
):
    """Allocate a previously recorded payment's unallocated balance to one or more invoices."""
    invoice_ids = [alloc.invoice_id for alloc in request.allocations]
    if len(invoice_ids) != len(set(invoice_ids)):
        raise HTTPException(status_code=400, detail="Each invoice may appear only once in an allocation")

    payment = (
        await db.execute(
            select(Payment)
            .where(Payment.id == payment_id, Payment.organisation_id == current_org_user.organisation_id)
            .with_for_update()
        )
    ).scalar_one_or_none()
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
    if payment.status != PaymentStatus.SUCCESS:
        raise HTTPException(status_code=400, detail=f"Cannot allocate payment in status {payment.status}")

    await ensure_open_financial_period(
        db, current_org_user.organisation_id, payment.payment_date, action="allocate a payment"
    )
    total_allocated = sum((alloc.amount_allocated for alloc in request.allocations), Decimal("0.00"))
    if total_allocated > payment.unallocated_amount:
        raise HTTPException(
            status_code=400,
            detail=f"Allocation total ({total_allocated}) exceeds unallocated balance ({payment.unallocated_amount})",
        )

    prev_unallocated = payment.unallocated_amount
    await _apply_payment_allocations(db, current_org_user, scope, payment, request.allocations)
    payment.unallocated_amount -= total_allocated
    record_financial_audit(
        db,
        current_org_user.organisation_id,
        entity_type="payment",
        entity_id=payment.id,
        action="ALLOCATED",
        actor_id=getattr(current_org_user, "user_id", None),
        old_values={"unallocated_amount": prev_unallocated},
        new_values={
            "unallocated_amount": payment.unallocated_amount,
            "allocated_amount": total_allocated,
            "invoice_ids": invoice_ids,
        },
    )
    await db.commit()
    await db.refresh(payment)
    await db.refresh(payment, ["allocations"])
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
    if not file.filename or not file.filename.lower().endswith(".csv"):
        raise HTTPException(status_code=400, detail="Only CSV files are supported")
        
    contents = await file.read(MAX_BANK_STATEMENT_BYTES + 1)
    if len(contents) > MAX_BANK_STATEMENT_BYTES:
        raise HTTPException(status_code=413, detail="Bank statement exceeds the 5 MB limit")
    try:
        decoded = contents.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise HTTPException(status_code=400, detail="Bank statement must be UTF-8 encoded CSV") from exc
    reader = csv.DictReader(io.StringIO(decoded))
    parsed_rows = list(reader)
    if len(parsed_rows) > MAX_BANK_STATEMENT_ROWS:
        raise HTTPException(status_code=413, detail="Bank statement contains too many rows")

    references = {
        (row.get("reference_number") or "").strip()
        for row in parsed_rows
        if (row.get("reference_number") or "").strip()
    }
    pending_by_reference = {}
    if references:
        scope = await resolve_operational_scope(current_org_user, db)
        p_clause = payment_scope_clause(scope, current_org_user.organisation_id)
        p_filters = [
            Payment.provider_transaction_id.in_(references),
            Payment.organisation_id == current_org_user.organisation_id,
            Payment.status == PaymentStatus.SUCCESS,
            Payment.reconciled_at.is_(None),
        ]
        if p_clause is not None:
            p_filters.append(p_clause)
        pending_query = await db.execute(
            select(Payment).where(*p_filters).order_by(Payment.id).with_for_update()
        )
        pending_by_reference = {}
        for payment in pending_query.scalars().all():
            if payment.provider_transaction_id:
                pending_by_reference.setdefault(payment.provider_transaction_id, []).append(payment)
    
    matched_count = 0
    unmatched_count = 0
    errors = []
    
    for row_idx, row in enumerate(parsed_rows, start=2):
        ref_num = (row.get("reference_number") or "").strip()
        if not ref_num:
            unmatched_count += 1
            errors.append(f"Row {row_idx}: Missing reference_number")
            continue

        candidates = pending_by_reference.get(ref_num) or []
        raw_amount = (row.get("amount") or "").strip()
        csv_amount: Decimal | None = None
        if raw_amount:
            try:
                csv_amount = Decimal(raw_amount)
            except InvalidOperation:
                unmatched_count += 1
                errors.append(f"Row {row_idx}: Invalid amount '{raw_amount}' for reference {ref_num}")
                continue

        match_idx = None
        for idx, candidate in enumerate(candidates):
            if csv_amount is None or Decimal(str(candidate.amount)) == csv_amount:
                match_idx = idx
                break

        if match_idx is not None:
            payment = candidates.pop(match_idx)
            payment.reconciled_at = datetime.datetime.now(datetime.timezone.utc)
            record_financial_audit(
                db,
                current_org_user.organisation_id,
                entity_type="payment",
                entity_id=payment.id,
                action="RECONCILED",
                actor_id=getattr(current_org_user, "user_id", None),
                new_values={"reconciled_at": payment.reconciled_at, "reference_number": ref_num},
            )
            matched_count += 1
        else:
            unmatched_count += 1
            errors.append(f"Row {row_idx}: No matching pending payment found for reference {ref_num}")
            
    await db.commit()
    
    return {
        "status": "success",
        "message": "Bank statement processed",
        "matched_payments": matched_count,
        "unmatched_rows": unmatched_count,
        "errors": errors[:10] # Return up to 10 errors for brevity
    }

