from types import SimpleNamespace
import uuid
from typing import List
from fastapi import APIRouter, Depends, HTTPException, status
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
    PayableCreateRequest, PayableResponse,
    SettlementCreateRequest, SettlementResponse
)
from app.modules.finance.payables.models import Payable, PayableLine, PayableStatus, Settlement

from app.modules.finance.invoices.pdf_service import generate_vendor_payable_pdf_bytes
from app.core.storage import upload_document_to_r2
from app.modules.identity.organisations.models import Organisation
from app.modules.crm.vendors.models import Vendor
from app.modules.fleet.drivers.models import Driver
from app.modules.operations.duties.models import Duty


router = APIRouter(prefix="/payables", tags=["Payables"])

_PAYABLE_VIEW_DEP = require_any_permission("finance.vendor_payments.view", "reports.finance.view")
_PAYABLE_WRITE_DEP = require_permission("finance.vendor_payments.process")


@router.post("", response_model=PayableResponse, status_code=status.HTTP_201_CREATED)
async def create_payable(
    request: PayableCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_WRITE_DEP),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """
    Create a Payable to a Vendor or Driver.
    """
    if bool(request.vendor_id) == bool(request.driver_id):
        raise HTTPException(status_code=400, detail="Specify exactly one of vendor_id or driver_id")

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
        duty_exists = await db.scalar(
            select(Duty.id).where(
                Duty.id == request.duty_id,
                Duty.organisation_id == current_org_user.organisation_id,
            )
        )
        if duty_exists is None:
            raise HTTPException(status_code=404, detail="Duty not found in organisation")
        
    payable = Payable(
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
    
    payable.lines = db_lines
    db.add(payable)
    await db.commit()
    await db.refresh(payable)
    await db.refresh(payable, ["lines"])
    
    return payable


@router.get("", response_model=List[PayableResponse])
async def list_payables(
    skip: int = 0,
    limit: int = 100,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_VIEW_DEP),
):
    query = await db.execute(
        select(Payable)
        .options(selectinload(Payable.lines))
        .where(Payable.organisation_id == current_org_user.organisation_id)
        .order_by(Payable.created_at.desc())
        .offset(max(skip, 0))
        .limit(min(max(limit, 1), 500))
    )
    return query.scalars().all()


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
    return payable


@router.post("/{payable_id}/approve")
async def approve_payable(
    payable_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_WRITE_DEP),
):
    query = await db.execute(
        select(Payable).where(Payable.id == payable_id, Payable.organisation_id == current_org_user.organisation_id)
    )
    payable = query.scalar_one_or_none()
    
    if not payable:
        raise HTTPException(status_code=404, detail="Payable not found")
        
    if payable.status != PayableStatus.DRAFT:
        raise HTTPException(status_code=400, detail="Only DRAFT payables can be approved")
        
    payable.status = PayableStatus.APPROVED
    await db.commit()
    return {"message": "Payable approved successfully"}


@router.post("/{payable_id}/settlements", response_model=SettlementResponse, status_code=status.HTTP_201_CREATED)
async def create_settlement(
    payable_id: uuid.UUID,
    request: SettlementCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_PAYABLE_WRITE_DEP),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """
    Record a payment made against an APPROVED payable.
    """
    query = await db.execute(
        select(Payable).where(Payable.id == payable_id, Payable.organisation_id == current_org_user.organisation_id)
    )
    payable = query.scalar_one_or_none()
    
    if not payable:
        raise HTTPException(status_code=404, detail="Payable not found")
        
    if payable.status not in [PayableStatus.APPROVED, PayableStatus.SETTLED]:
        raise HTTPException(status_code=400, detail="Cannot settle a payable that is not APPROVED")
        
    settlement = Settlement(
        payable_id=payable.id,
        amount=request.amount,
        settlement_date=request.settlement_date,
        payment_reference=request.payment_reference,
        notes=request.notes,
        created_by_user_id=current_user.id
    )
    
    db.add(settlement)
    
    # Auto-update payable status if fully settled
    settled_total = await db.scalar(
        select(func.coalesce(func.sum(Settlement.amount), 0)).where(Settlement.payable_id == payable.id)
    )
    total_settled = (settled_total or 0) + request.amount
    if total_settled >= payable.grand_total:
        payable.status = PayableStatus.SETTLED
        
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
            vendor = SimpleNamespace(name=f"{driver.first_name} {driver.last_name}")
            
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
