import uuid
from decimal import Decimal
from typing import List
from fastapi import APIRouter, Depends, HTTPException, status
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
from app.modules.finance.invoices.schemas import InvoiceCreateRequest, InvoiceResponse
from app.modules.finance.invoices.models import (
    FinancialAdjustmentNote,
    Invoice,
    InvoiceLine,
    InvoiceStatus,
    InvoiceTaxLine,
    NoteStatus,
)
from app.modules.finance.payments.models import PaymentAllocation
from app.modules.finance.billing.models import BillingRecord, BillingStatus, FinancialSnapshot
from app.modules.finance.pl.guards import ensure_open_financial_period, record_financial_audit
from app.modules.operations.duties.models import Duty
import datetime

from app.modules.finance.invoices.pdf_service import generate_invoice_pdf_bytes
from app.core.storage import upload_document_to_r2
from app.modules.crm.customers.models import Customer
from app.modules.finance.billing.engine import FinancialEngine
from app.modules.finance.billing.models import RateCard, RateCardVersion
from app.modules.operations.bookings.models import Booking
from app.modules.finance.payables.models import Payable, PayableLine, PayableStatus
from app.modules.fleet.vehicles.models import Vehicle
from app.modules.fleet.drivers.models import Driver
from app.modules.operations.access_scope import (
    billing_record_scope_clause,
    ensure_scoped_entity,
    invoice_scope_clause,
    resolve_operational_scope,
)


router = APIRouter(prefix="/invoices", tags=["Invoices"])

_BILLING_VIEW_DEP = require_any_permission("finance.billing.view", "reports.finance.view")
_INVOICE_CREATE_DEP = require_permission("finance.billing.generate")
_INVOICE_FINALIZE_DEP = require_permission("finance.billing.finalize")
_INVOICE_CANCEL_DEP = require_permission("finance.billing.cancel")

def _generate_invoice_number(db) -> str:
    # In a real app, use a sequence or robust generator. Using UUID prefix for simplicity.
    return f"INV-{uuid.uuid4().hex[:8].upper()}"


async def preload_trip_invoice_context(
    db: AsyncSession,
    org_id: uuid.UUID,
    duties: list,
    bookings: dict[uuid.UUID, Booking],
) -> dict:
    """Batch-loads finance lookup data shared by bulk duty completion."""
    duty_ids = {duty.id for duty in duties}
    vehicle_ids = {duty.vehicle_id for duty in duties if duty.vehicle_id}
    driver_ids = {duty.driver_id for duty in duties if duty.driver_id}
    version_ids = {
        booking.rate_card_version_id
        for duty in duties
        if (booking := bookings.get(duty.booking_id)) is not None and booking.rate_card_version_id
    }

    billing_records = {}
    payables_by_duty_vendor = {}
    if duty_ids:
        records = (await db.execute(
            select(BillingRecord).where(
                BillingRecord.organisation_id == org_id,
                BillingRecord.duty_id.in_(duty_ids),
            )
        )).scalars().all()
        billing_records = {record.duty_id: record for record in records}
        payables = (await db.execute(
            select(Payable).where(
                Payable.organisation_id == org_id,
                Payable.duty_id.in_(duty_ids),
            )
        )).scalars().all()
        payables_by_duty_vendor = {
            (payable.duty_id, payable.vendor_id): payable.id
            for payable in payables
            if payable.vendor_id
        }

    vehicle_data = {}
    if vehicle_ids:
        rows = (await db.execute(
            select(Vehicle.id, Vehicle.vendor_id, Vehicle.vehicle_type, Vehicle.custom_vehicle_type).where(
                Vehicle.organisation_id == org_id,
                Vehicle.id.in_(vehicle_ids),
            )
        )).all()
        vehicle_data = {vehicle_id: (vendor_id, vehicle_type, custom_type)
                        for vehicle_id, vendor_id, vehicle_type, custom_type in rows}

    driver_vendors = {}
    if driver_ids:
        rows = (await db.execute(
            select(Driver.id, Driver.vendor_id).where(
                Driver.organisation_id == org_id,
                Driver.id.in_(driver_ids),
            )
        )).all()
        driver_vendors = dict(rows)

    rate_cards_by_version = {}
    if version_ids:
        rows = (await db.execute(
            select(RateCard, RateCardVersion)
            .join(RateCardVersion, RateCardVersion.rate_card_id == RateCard.id)
            .options(selectinload(RateCardVersion.rules))
            .where(RateCardVersion.id.in_(version_ids), RateCard.organisation_id == org_id)
        )).all()
        expected_customers_by_version: dict[uuid.UUID, set[uuid.UUID]] = {}
        for booking in bookings.values():
            if booking.rate_card_version_id:
                expected_customers_by_version.setdefault(booking.rate_card_version_id, set()).add(booking.customer_id)
        rate_cards_by_version = {
            version.id: (card, version)
            for card, version in rows
            if card.customer_id in expected_customers_by_version.get(version.id, set())
        }

    return {
        "billing_records": billing_records,
        "bookings": bookings,
        "payables_by_duty_vendor": payables_by_duty_vendor,
        "vehicle_data": vehicle_data,
        "driver_vendors": driver_vendors,
        "rate_cards_by_version": rate_cards_by_version,
        "master_sheet_cache": {},
    }


async def build_invoice_from_records(
    db: AsyncSession,
    *,
    organisation_id: uuid.UUID,
    customer_id: uuid.UUID,
    records: List[BillingRecord],
    invoice_date: datetime.date | datetime.datetime,
    due_date: datetime.date | datetime.datetime,
    created_by_user_id: uuid.UUID | None,
    notes: str | None = None,
    terms: str | None = None,
) -> Invoice:
    """Build and persist a DRAFT Invoice from validated PENDING BillingRecords with snapshots."""
    invoice = Invoice(
        organisation_id=organisation_id,
        customer_id=customer_id,
        invoice_number=_generate_invoice_number(db),
        invoice_date=invoice_date,
        due_date=due_date,
        notes=notes,
        terms=terms,
        status=InvoiceStatus.DRAFT,
        created_by_user_id=created_by_user_id,
    )

    subtotal = Decimal("0.00")
    taxable_amount = Decimal("0.00")
    tax_amount = Decimal("0.00")
    discount_amount = Decimal("0.00")
    grand_total = Decimal("0.00")
    invoice_lines: List[InvoiceLine] = []
    tax_lines: List[InvoiceTaxLine] = []

    for r in records:
        snap: FinancialSnapshot = r.snapshot
        subtotal += snap.subtotal
        taxable_amount += snap.taxable_amount
        tax_amount += snap.tax_amount
        discount_amount += snap.discount_amount
        grand_total += snap.grand_total

        for s_line in snap.lines:
            if s_line.is_tax:
                tax_lines.append(
                    InvoiceTaxLine(
                        tax_name=s_line.description[:64],
                        tax_rate=s_line.unit_rate,
                        taxable_amount=snap.taxable_amount,
                        tax_amount=s_line.amount,
                    )
                )
            else:
                invoice_lines.append(
                    InvoiceLine(
                        billing_record_id=r.id,
                        description=s_line.description,
                        quantity=s_line.quantity,
                        unit=s_line.unit,
                        unit_rate=s_line.unit_rate,
                        amount=s_line.amount,
                    )
                )

    invoice.subtotal = subtotal
    invoice.taxable_amount = taxable_amount
    invoice.tax_amount = tax_amount
    invoice.discount_amount = discount_amount
    invoice.grand_total = grand_total
    invoice.amount_due = grand_total
    invoice.lines = invoice_lines
    invoice.tax_lines = tax_lines

    db.add(invoice)
    await db.flush()

    for r in records:
        r.status = BillingStatus.INVOICED
        r.invoice_id = invoice.id

    return invoice


async def auto_generate_trip_invoice(
    db: AsyncSession,
    org_id: uuid.UUID,
    duty,
    trip,
    actor_id: uuid.UUID,
    *,
    strict: bool = False,
    commit: bool = True,
    preloaded: dict | None = None,
) -> None:
    """Create finance drafts for a completed duty; optionally require success before completion."""
    import logging
    log = logging.getLogger("zolexora.invoices")
    target_id = str(trip.id if trip else duty.id)
    try:
        if preloaded is None and isinstance(duty, Duty):
            await db.execute(
                select(Duty.id)
                .where(Duty.id == duty.id, Duty.organisation_id == org_id)
                .with_for_update()
            )
        existing = preloaded["billing_records"].get(duty.id) if preloaded is not None else (
            await db.execute(
                select(BillingRecord).where(
                    BillingRecord.duty_id == duty.id,
                    BillingRecord.organisation_id == org_id,
                )
            )
        ).scalars().first()
        if existing:
            if strict:
                if not existing.invoice_id:
                    raise HTTPException(status_code=422, detail="The duty has a billing record without an invoice.")
                vehicle_vendor_id = None
                if duty.vehicle_id:
                    vehicle_vendor_id = preloaded["vehicle_data"].get(duty.vehicle_id, (None, None, None))[0] if preloaded is not None else (await db.execute(
                        select(Vehicle.vendor_id).where(
                            Vehicle.id == duty.vehicle_id,
                            Vehicle.organisation_id == org_id,
                        )
                    )).scalar_one_or_none()
                driver_vendor_id = None
                if duty.driver_id:
                    driver_vendor_id = preloaded["driver_vendors"].get(duty.driver_id) if preloaded is not None else (await db.execute(
                        select(Driver.vendor_id).where(
                            Driver.id == duty.driver_id,
                            Driver.organisation_id == org_id,
                        )
                    )).scalar_one_or_none()
                vendor_id = vehicle_vendor_id or driver_vendor_id
                if vendor_id:
                    payable = preloaded["payables_by_duty_vendor"].get((duty.id, vendor_id)) if preloaded is not None else (await db.execute(
                        select(Payable.id).where(
                            Payable.duty_id == duty.id,
                            Payable.organisation_id == org_id,
                            Payable.vendor_id == vendor_id,
                        )
                    )).scalar_one_or_none()
                    if not payable:
                        raise HTTPException(status_code=422, detail="A vendor payable is required before completing this vendor duty.")
            return

        booking = preloaded["bookings"].get(duty.booking_id) if preloaded is not None else (
            await db.execute(select(Booking).where(Booking.id == duty.booking_id))
        ).scalars().first()
        if not booking or not booking.customer_id:
            if strict:
                raise HTTPException(status_code=422, detail="A customer booking is required before finance can be prepared.")
            return

        rate_card = None
        rate_version = None
        if preloaded is not None:
            pinned_pair = preloaded["rate_cards_by_version"].get(booking.rate_card_version_id)
        else:
            pinned = await db.execute(
                select(RateCard, RateCardVersion)
                .join(RateCardVersion, RateCardVersion.rate_card_id == RateCard.id)
                .options(selectinload(RateCardVersion.rules))
                .where(
                    RateCardVersion.id == booking.rate_card_version_id,
                    RateCard.organisation_id == org_id,
                    RateCard.customer_id == booking.customer_id,
                )
            )
            pinned_pair = pinned.first()
        if pinned_pair:
            rate_card, rate_version = pinned_pair

        if not rate_version:
            log.warning("No paired rate card found for completed booking %s", booking.booking_number)
            if strict:
                raise HTTPException(status_code=422, detail="The booking's locked rate card is unavailable for finance.")
            return

        vehicle_vendor_id = None
        vehicle_type = None
        if duty.vehicle_id and preloaded is not None:
            vehicle_data = preloaded["vehicle_data"].get(duty.vehicle_id)
            if vehicle_data:
                vehicle_vendor_id, vehicle_enum, custom_type = vehicle_data
                vehicle_type = custom_type or str(getattr(vehicle_enum, "value", vehicle_enum))
        elif duty.vehicle_id:
            vehicle_row = await db.execute(
                select(Vehicle.vendor_id, Vehicle.vehicle_type, Vehicle.custom_vehicle_type)
                .where(Vehicle.id == duty.vehicle_id, Vehicle.organisation_id == org_id)
            )
            vehicle_data = vehicle_row.first()
            if vehicle_data:
                vehicle_vendor_id = vehicle_data.vendor_id
                vehicle_type = vehicle_data.custom_vehicle_type or str(
                    getattr(vehicle_data.vehicle_type, "value", vehicle_data.vehicle_type)
                )
        driver_vendor_id = None
        if duty.driver_id and preloaded is not None:
            driver_vendor_id = preloaded["driver_vendors"].get(duty.driver_id)
        elif duty.driver_id:
            driver_vendor_id = (await db.execute(
                select(Driver.vendor_id).where(Driver.id == duty.driver_id, Driver.organisation_id == org_id)
            )).scalar_one_or_none()
        vendor_id = vehicle_vendor_id or driver_vendor_id
        pricing_run_id = uuid.uuid4()

        customer_snapshot = await FinancialEngine.calculate_snapshot(
            db=db,
            duty=duty,
            trip=trip,
            rate_card_version=rate_version,
            user_id=actor_id,
            side="CUSTOMER",
            booking=booking,
            currency=rate_card.currency,
            vehicle_type=vehicle_type,
            pricing_run_id=pricing_run_id,
            master_sheet_cache=preloaded["master_sheet_cache"] if preloaded is not None else None,
        )

        record = BillingRecord(
            id=uuid.uuid4(),
            organisation_id=org_id,
            customer_id=booking.customer_id,
            duty_id=duty.id,
            status=BillingStatus.PENDING,
            snapshot_id=customer_snapshot.id,
        )
        db.add(record)
        await db.flush()
        record.snapshot = customer_snapshot

        if vendor_id:
            try:
                vendor_snapshot = await FinancialEngine.calculate_snapshot(
                    db=db,
                    duty=duty,
                    trip=trip,
                    rate_card_version=rate_version,
                    user_id=actor_id,
                    side="VENDOR",
                    vendor_id=vendor_id,
                    booking=booking,
                    currency=rate_card.currency,
                    vehicle_type=vehicle_type,
                    pricing_run_id=pricing_run_id,
                    master_sheet_cache=preloaded["master_sheet_cache"] if preloaded is not None else None,
                )
            except HTTPException as exc:
                if exc.status_code != status.HTTP_422_UNPROCESSABLE_CONTENT:
                    raise
                if strict:
                    raise HTTPException(
                        status_code=422,
                        detail="A vendor rate schedule is required before completing this vendor duty.",
                    ) from exc
                log.warning("No vendor rate schedule for vendor %s on rate card %s", vendor_id, rate_card.id)
            else:
                payable_lines = [
                    PayableLine(
                        description=line.description,
                        amount=abs(line.amount),
                        is_deduction=line.rule_type == "PERCENTAGE_DISCOUNT",
                    )
                    for line in vendor_snapshot.lines
                ]
                gross_margin = customer_snapshot.grand_total - vendor_snapshot.grand_total
                margin_percent = (
                    (gross_margin / customer_snapshot.grand_total * Decimal("100"))
                    if customer_snapshot.grand_total else Decimal("0")
                )
                db.add(Payable(
                    organisation_id=org_id,
                    vendor_id=vendor_id,
                    duty_id=duty.id,
                    financial_snapshot_id=vendor_snapshot.id,
                    reference_number=f"PAY-{duty.duty_number}",
                    subtotal=vendor_snapshot.subtotal + vendor_snapshot.surcharge_amount,
                    deductions=vendor_snapshot.discount_amount,
                    advances=Decimal("0"),
                    grand_total=vendor_snapshot.grand_total,
                    currency=vendor_snapshot.currency,
                    status=PayableStatus.DRAFT,
                    notes=(
                        f"Generated from rate card {rate_card.id}, version {rate_version.version_number}; "
                        f"pricing run {pricing_run_id}; gross margin {gross_margin} {rate_card.currency} "
                        f"({margin_percent.quantize(Decimal('0.01'))}%)"
                    ),
                    created_by_user_id=actor_id,
                    lines=payable_lines,
                ))

        now = datetime.datetime.now(datetime.timezone.utc)
        await ensure_open_financial_period(db, org_id, now, action="auto-generate billing drafts")
        custom_summary = ""
        if getattr(booking, "custom_fields", None):
            pairs = ", ".join(f"{k}={v}" for k, v in booking.custom_fields.items())
            if pairs:
                schema_tag = f"[{booking.schema_name}] " if getattr(booking, "schema_name", None) else ""
                custom_summary = f" | {schema_tag}{pairs}"
        trip_label = f" after trip {trip.trip_number}" if trip else " without a trip record"
        await build_invoice_from_records(
            db,
            organisation_id=org_id,
            customer_id=booking.customer_id,
            records=[record],
            invoice_date=now,
            due_date=now + datetime.timedelta(days=14),
            created_by_user_id=actor_id,
            notes=f"Auto-generated on completion of duty {duty.duty_number}{trip_label}; pricing run {pricing_run_id}{custom_summary}",
        )

        await db.flush()
        if commit:
            await db.commit()
    except Exception as exc:
        if commit:
            await db.rollback()
        if strict:
            if isinstance(exc, HTTPException):
                raise
            raise HTTPException(
                status_code=503,
                detail="Finance drafts could not be prepared. The duty remains incomplete; retry after resolving finance setup.",
            ) from exc
        log.warning("Auto invoice generation skipped for %s: %s", target_id, exc)


@router.post("", response_model=InvoiceResponse, status_code=status.HTTP_201_CREATED)
async def create_invoice(
    request: InvoiceCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_INVOICE_CREATE_DEP),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """
    Generate a DRAFT invoice from one or more pending BillingRecords.
    """
    if not request.billing_record_ids:
        raise HTTPException(status_code=400, detail="At least one billing record must be provided")
    if len(set(request.billing_record_ids)) != len(request.billing_record_ids):
        raise HTTPException(status_code=400, detail="Duplicate billing record IDs are not allowed")

    await ensure_open_financial_period(
        db, current_org_user.organisation_id, request.invoice_date, action="create an invoice"
    )
    scope = await resolve_operational_scope(current_org_user, db)
    br_clause = billing_record_scope_clause(scope, current_org_user.organisation_id)

    # Fetch and lock billing records
    br_filters = [
        BillingRecord.id.in_(request.billing_record_ids),
        BillingRecord.organisation_id == current_org_user.organisation_id,
        BillingRecord.customer_id == request.customer_id,
    ]
    if br_clause is not None:
        br_filters.append(br_clause)
    br_query = await db.execute(
        select(BillingRecord)
        .options(
            selectinload(BillingRecord.snapshot).selectinload(FinancialSnapshot.lines)
        )
        .where(*br_filters)
        .order_by(BillingRecord.id)
        .with_for_update()
    )
    records = br_query.scalars().all()
    
    if len(records) != len(request.billing_record_ids):
        raise HTTPException(status_code=400, detail="One or more billing records not found or belong to a different customer/org")
        
    for r in records:
        if r.status != BillingStatus.PENDING:
            raise HTTPException(status_code=400, detail=f"Billing record {r.id} is not PENDING")
        if not r.snapshot:
            raise HTTPException(status_code=400, detail=f"Billing record {r.id} has no snapshot")

    invoice = await build_invoice_from_records(
        db,
        organisation_id=current_org_user.organisation_id,
        customer_id=request.customer_id,
        records=list(records),
        invoice_date=request.invoice_date,
        due_date=request.due_date,
        created_by_user_id=current_user.id,
        notes=request.notes,
        terms=request.terms,
    )
    record_financial_audit(
        db,
        current_org_user.organisation_id,
        entity_type="invoice",
        entity_id=invoice.id,
        action="CREATED",
        actor_id=current_user.id,
        new_values={"invoice_number": invoice.invoice_number, "grand_total": invoice.grand_total, "status": invoice.status},
    )

    await db.commit()
    await db.refresh(invoice)
    
    return invoice


@router.get("", response_model=List[InvoiceResponse])
async def list_invoices(
    skip: int = 0,
    limit: int = 100,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_BILLING_VIEW_DEP),
):
    scope = await resolve_operational_scope(current_org_user, db)
    clause = invoice_scope_clause(scope, current_org_user.organisation_id)
    filters = [Invoice.organisation_id == current_org_user.organisation_id]
    if clause is not None:
        filters.append(clause)
    query = await db.execute(
        select(Invoice)
        .where(*filters)
        .order_by(Invoice.created_at.desc(), Invoice.id.desc())
        .offset(max(skip, 0))
        .limit(min(max(limit, 1), 500))
    )
    return query.scalars().all()


@router.get("/{invoice_id}", response_model=InvoiceResponse)
async def get_invoice(
    invoice_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_BILLING_VIEW_DEP),
):
    query = await db.execute(
        select(Invoice)
        .options(selectinload(Invoice.lines), selectinload(Invoice.tax_lines))
        .where(Invoice.id == invoice_id, Invoice.organisation_id == current_org_user.organisation_id)
    )
    invoice = query.scalar_one_or_none()
    if not invoice:
        raise HTTPException(status_code=404, detail="Invoice not found")
    scope = await resolve_operational_scope(current_org_user, db)
    await ensure_scoped_entity(
        current_org_user,
        db,
        Invoice,
        invoice.id,
        invoice_scope_clause(scope, current_org_user.organisation_id),
        "invoice",
        scope=scope,
    )
    return invoice


@router.post("/{invoice_id}/finalize")
async def finalize_invoice(
    invoice_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_INVOICE_FINALIZE_DEP),
):
    query = await db.execute(
        select(Invoice)
        .where(Invoice.id == invoice_id, Invoice.organisation_id == current_org_user.organisation_id)
        .with_for_update()
    )
    invoice = query.scalar_one_or_none()
    
    if not invoice:
        raise HTTPException(status_code=404, detail="Invoice not found")
    scope = await resolve_operational_scope(current_org_user, db)
    await ensure_scoped_entity(
        current_org_user,
        db,
        Invoice,
        invoice.id,
        invoice_scope_clause(scope, current_org_user.organisation_id),
        "invoice",
        scope=scope,
    )
        
    if invoice.status != InvoiceStatus.DRAFT:
        raise HTTPException(status_code=400, detail="Only DRAFT invoices can be finalized")

    await ensure_open_financial_period(
        db, current_org_user.organisation_id, invoice.invoice_date, action="finalize an invoice"
    )
    invoice.status = InvoiceStatus.FINALIZED
    invoice.finalized_at = datetime.datetime.now(datetime.timezone.utc)
    
    # Lock snapshots (if not already locked)
    br_query = await db.execute(
        select(BillingRecord)
        .options(selectinload(BillingRecord.snapshot))
        .where(BillingRecord.invoice_id == invoice.id)
    )
    for br in br_query.scalars().all():
        if br.snapshot:
            br.snapshot.is_finalized = True

    record_financial_audit(
        db,
        current_org_user.organisation_id,
        entity_type="invoice",
        entity_id=invoice.id,
        action="FINALIZED",
        actor_id=getattr(current_org_user, "user_id", None),
        old_values={"status": InvoiceStatus.DRAFT.value},
        new_values={"status": InvoiceStatus.FINALIZED.value, "grand_total": invoice.grand_total},
    )
    await db.commit()
    return {"message": "Invoice finalized successfully"}


@router.post("/mark-overdue")
async def mark_overdue_invoices(
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_INVOICE_FINALIZE_DEP),
):
    """Transition finalized or partially paid invoices past due_date to OVERDUE."""
    today_start = datetime.datetime.combine(datetime.date.today(), datetime.time.min, tzinfo=datetime.timezone.utc)
    scope = await resolve_operational_scope(current_org_user, db)
    clause = invoice_scope_clause(scope, current_org_user.organisation_id)
    filters = [
        Invoice.organisation_id == current_org_user.organisation_id,
        Invoice.status.in_([InvoiceStatus.FINALIZED, InvoiceStatus.PARTIALLY_PAID]),
        Invoice.amount_due > 0,
        Invoice.due_date < today_start,
    ]
    if clause is not None:
        filters.append(clause)

    due_invoices = list((await db.execute(select(Invoice).where(*filters).order_by(Invoice.id).with_for_update())).scalars().all())
    marked_ids: list[str] = []
    for inv in due_invoices:
        prev_status = inv.status.value
        inv.status = InvoiceStatus.OVERDUE
        inv.pdf_url = None
        marked_ids.append(str(inv.id))
        record_financial_audit(
            db,
            current_org_user.organisation_id,
            entity_type="invoice",
            entity_id=inv.id,
            action="MARKED_OVERDUE",
            actor_id=getattr(current_org_user, "user_id", None),
            old_values={"status": prev_status},
            new_values={"status": InvoiceStatus.OVERDUE.value, "amount_due": inv.amount_due},
        )
    if due_invoices:
        await db.commit()
    return {"marked_overdue_count": len(marked_ids), "invoice_ids": marked_ids}


@router.post("/{invoice_id}/pdf")
async def generate_invoice_pdf(
    invoice_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_BILLING_VIEW_DEP),
):
    query = await db.execute(
        select(Invoice).options(selectinload(Invoice.lines), selectinload(Invoice.tax_lines))
        .where(Invoice.id == invoice_id, Invoice.organisation_id == current_org_user.organisation_id)
    )
    invoice = query.scalar_one_or_none()
    
    if not invoice:
        raise HTTPException(status_code=404, detail="Invoice not found")
    scope = await resolve_operational_scope(current_org_user, db)
    await ensure_scoped_entity(
        current_org_user,
        db,
        Invoice,
        invoice.id,
        invoice_scope_clause(scope, current_org_user.organisation_id),
        "invoice",
        scope=scope,
    )
        
    if invoice.status in (InvoiceStatus.DRAFT, InvoiceStatus.CANCELLED, InvoiceStatus.VOID):
        raise HTTPException(status_code=400, detail=f"Cannot generate PDF for {invoice.status.value} invoice")
        
    if invoice.pdf_url:
        return {"pdf_url": invoice.pdf_url}
        
    # Get organization and customer details
    from app.modules.identity.organisations.models import Organisation
    org_query = await db.execute(select(Organisation).where(Organisation.id == current_org_user.organisation_id))
    org = org_query.scalar_one_or_none()
    
    cust_query = await db.execute(select(Customer).where(Customer.id == invoice.customer_id))
    customer = cust_query.scalar_one_or_none()

    adj_query = await db.execute(
        select(FinancialAdjustmentNote)
        .where(
            FinancialAdjustmentNote.invoice_id == invoice.id,
            FinancialAdjustmentNote.organisation_id == current_org_user.organisation_id,
            FinancialAdjustmentNote.status == NoteStatus.FINALIZED,
        )
        .order_by(FinancialAdjustmentNote.note_date.asc(), FinancialAdjustmentNote.id.asc())
    )
    adjustments = list(adj_query.scalars().all())

    pdf_bytes = generate_invoice_pdf_bytes(invoice, org, customer, adjustments=adjustments)
    
    filename = f"{invoice.invoice_number}.pdf"
    folder = f"zolexora/{current_org_user.organisation_id}/invoices"
    
    # Upload to R2
    pdf_url = await upload_document_to_r2(
        file_bytes=pdf_bytes,
        file_name=filename,
        content_type="application/pdf",
        folder=folder,
    )
    
    invoice.pdf_url = pdf_url
    await db.commit()
    return {"pdf_url": invoice.pdf_url}


@router.post("/{invoice_id}/cancel")
async def cancel_invoice(
    invoice_id: uuid.UUID,
    reason: str,
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_INVOICE_CANCEL_DEP),
):
    query = await db.execute(
        select(Invoice)
        .where(Invoice.id == invoice_id, Invoice.organisation_id == current_org_user.organisation_id)
        .with_for_update()
    )
    invoice = query.scalar_one_or_none()
    
    if not invoice:
        raise HTTPException(status_code=404, detail="Invoice not found")
    scope = await resolve_operational_scope(current_org_user, db)
    await ensure_scoped_entity(
        current_org_user,
        db,
        Invoice,
        invoice.id,
        invoice_scope_clause(scope, current_org_user.organisation_id),
        "invoice",
        scope=scope,
    )
        
    if invoice.status in (InvoiceStatus.CANCELLED, InvoiceStatus.VOID, InvoiceStatus.PAID, InvoiceStatus.PARTIALLY_PAID):
        raise HTTPException(status_code=400, detail=f"Cannot cancel a {invoice.status.value} invoice")
    if invoice.amount_paid > 0:
        raise HTTPException(status_code=409, detail="Cannot cancel an invoice with recorded payments")

    has_allocations = (
        await db.execute(
            select(PaymentAllocation.id).where(PaymentAllocation.invoice_id == invoice.id).limit(1)
        )
    ).scalar_one_or_none()
    if has_allocations is not None:
        raise HTTPException(status_code=409, detail="Cannot cancel an invoice with payment allocations")

    has_adjustments = (
        await db.execute(
            select(FinancialAdjustmentNote.id)
            .where(
                FinancialAdjustmentNote.invoice_id == invoice.id,
                FinancialAdjustmentNote.status != NoteStatus.CANCELLED,
            )
            .limit(1)
        )
    ).scalar_one_or_none()
    if has_adjustments is not None:
        raise HTTPException(status_code=409, detail="Cannot cancel an invoice that has adjustment notes")

    await ensure_open_financial_period(
        db, current_org_user.organisation_id, invoice.invoice_date, action="cancel an invoice"
    )
    prev_status = invoice.status.value
    invoice.status = InvoiceStatus.CANCELLED
    invoice.cancellation_reason = reason[:512]
    invoice.pdf_url = None
    
    # Lock and return linked BillingRecords to PENDING and unlock snapshots
    br_query = await db.execute(
        select(BillingRecord)
        .options(selectinload(BillingRecord.snapshot))
        .where(BillingRecord.invoice_id == invoice.id)
        .order_by(BillingRecord.id)
        .with_for_update()
    )
    for br in br_query.scalars().all():
        if br.snapshot:
            br.snapshot.is_finalized = False
        # Optional: unlink the billing record or set its status back to PENDING?
        br.status = BillingStatus.PENDING
        br.invoice_id = None

    record_financial_audit(
        db,
        current_org_user.organisation_id,
        entity_type="invoice",
        entity_id=invoice.id,
        action="CANCELLED",
        actor_id=getattr(current_org_user, "user_id", None),
        old_values={"status": prev_status},
        new_values={"status": InvoiceStatus.CANCELLED.value, "reason": invoice.cancellation_reason},
    )
    await db.commit()
    return {"message": "Invoice cancelled successfully"}

@router.get("/reports/receivables-ageing")
async def get_receivables_ageing(
    db: AsyncSession = Depends(get_db),
    current_org_user: AuthenticatedUser = Depends(_BILLING_VIEW_DEP),
):
    """
    Calculate Receivables Ageing Buckets for outstanding invoices using SQL aggregation.
    """
    today = datetime.date.today()
    scope = await resolve_operational_scope(current_org_user, db)
    inv_clause = invoice_scope_clause(scope, current_org_user.organisation_id)
    inv_filters = [
        Invoice.organisation_id == current_org_user.organisation_id,
        Invoice.status.in_([InvoiceStatus.FINALIZED, InvoiceStatus.PARTIALLY_PAID, InvoiceStatus.OVERDUE]),
        Invoice.amount_due > 0,
    ]
    if inv_clause is not None:
        inv_filters.append(inv_clause)
    row = (
        await db.execute(
            select(
                Invoice.due_date,
                Invoice.amount_due,
            ).where(*inv_filters)
        )
    ).all()

    buckets = {
        "current": Decimal("0.0"),
        "1_30_days": Decimal("0.0"),
        "31_60_days": Decimal("0.0"),
        "61_90_days": Decimal("0.0"),
        "over_90_days": Decimal("0.0"),
        "total_outstanding": Decimal("0.0"),
    }

    for due_date, due_amount in row:
        buckets["total_outstanding"] += due_amount
        days_overdue = (today - due_date.date()).days
        if days_overdue <= 0:
            buckets["current"] += due_amount
        elif days_overdue <= 30:
            buckets["1_30_days"] += due_amount
        elif days_overdue <= 60:
            buckets["31_60_days"] += due_amount
        elif days_overdue <= 90:
            buckets["61_90_days"] += due_amount
        else:
            buckets["over_90_days"] += due_amount

    return buckets
