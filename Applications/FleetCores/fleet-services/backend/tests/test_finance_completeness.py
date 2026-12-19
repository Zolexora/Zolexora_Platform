"""Offline regression tests for Finance Completeness & Auditability (Stages 11–18)."""
from __future__ import annotations

import datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
import uuid

from fastapi import HTTPException
import pytest

from app.modules.finance.invoices import routes as invoice_routes
from app.modules.finance.invoices.enums import InvoiceStatus, NoteStatus, NoteType
from app.modules.finance.invoices.pdf_service import (
    generate_invoice_pdf_bytes,
    generate_settlement_statement_pdf_bytes,
)
from app.modules.finance.payables import routes as payable_routes
from app.modules.finance.payables.models import PayableStatus, VendorSettlementStatement
from app.modules.finance.payables.schemas import PayableCancelRequest
from app.modules.finance.payments import routes as payment_routes
from app.modules.finance.payments.models import PaymentStatus
from app.modules.finance.payments.schemas import (
    PaymentAllocateRequest,
    PaymentAllocationCreate,
    PaymentResponse,
)
from app.modules.finance.pl import routes as pl_routes
from app.modules.finance.pl.enums import PeriodStatus
from app.modules.finance.pl.models import FinancialAuditLog
from app.modules.finance.toll_statements import routes as toll_routes
from app.modules.operations.access_scope import OperationalScope


class _DummyResult:
    def __init__(self, value):
        self._value = value

    def scalar_one_or_none(self):
        return self._value

    def scalar(self):
        return self._value

    def scalars(self):
        return self

    def all(self):
        return self._value if isinstance(self._value, list) else ([] if self._value is None else [self._value])

    def first(self):
        if isinstance(self._value, list):
            return self._value[0] if self._value else None
        return self._value


def _user(org_id: uuid.UUID, user_id: uuid.UUID):
    return SimpleNamespace(
        organisation_id=org_id,
        id=user_id,
        user_id=user_id,
        is_commander=True,
        role_code="COMMANDER",
        has_permission=lambda _p: True,
    )


@pytest.mark.asyncio
async def test_mark_overdue_invoices_transitions_past_due_and_audits(monkeypatch):
    org_id = uuid.uuid4()
    user_id = uuid.uuid4()
    inv1 = SimpleNamespace(
        id=uuid.uuid4(),
        status=InvoiceStatus.FINALIZED,
        amount_due=Decimal("5000.00"),
        pdf_url="https://cdn.example/inv1.pdf",
    )
    inv2 = SimpleNamespace(
        id=uuid.uuid4(),
        status=InvoiceStatus.PARTIALLY_PAID,
        amount_due=Decimal("1200.00"),
        pdf_url="https://cdn.example/inv2.pdf",
    )

    db = AsyncMock()
    db.add = MagicMock()
    db.execute = AsyncMock(return_value=_DummyResult([inv1, inv2]))
    monkeypatch.setattr(invoice_routes, "resolve_operational_scope", AsyncMock(return_value=OperationalScope(is_unrestricted=True)))

    res = await invoice_routes.mark_overdue_invoices(db=db, current_org_user=_user(org_id, user_id))
    assert res["marked_overdue_count"] == 2
    assert inv1.status == InvoiceStatus.OVERDUE
    assert inv2.status == InvoiceStatus.OVERDUE
    assert inv1.pdf_url is None and inv2.pdf_url is None
    audit_rows = [c.args[0] for c in db.add.call_args_list if isinstance(c.args[0], FinancialAuditLog)]
    assert len(audit_rows) == 2
    assert all(a.action == "MARKED_OVERDUE" and a.entity_type == "invoice" for a in audit_rows)


def test_invoice_and_settlement_statement_pdfs_paginate_and_include_breakdown():
    now = datetime.datetime(2026, 12, 10, tzinfo=datetime.timezone.utc)
    lines = [
        SimpleNamespace(description=f"Trip Line Item #{i}", quantity=Decimal("1"), unit_rate=Decimal("100.00"), amount=Decimal("100.00"))
        for i in range(1, 46)
    ]
    invoice = SimpleNamespace(
        invoice_number="INV-PAG-001",
        status=InvoiceStatus.PARTIALLY_PAID,
        invoice_date=now,
        due_date=now + datetime.timedelta(days=14),
        subtotal=Decimal("4500.00"),
        discount_amount=Decimal("200.00"),
        taxable_amount=Decimal("4300.00"),
        grand_total=Decimal("4515.00"),
        amount_paid=Decimal("2000.00"),
        amount_due=Decimal("2315.00"),
        currency="INR",
        lines=lines,
        tax_lines=[SimpleNamespace(tax_name="GST", tax_rate=Decimal("5.0"), tax_amount=Decimal("215.00"))],
    )
    adjustments = [
        SimpleNamespace(
            note_number="CN-001",
            note_type=NoteType.CREDIT,
            status=NoteStatus.FINALIZED,
            reason="Wait charge waiver",
            grand_total=Decimal("200.00"),
        )
    ]
    org = SimpleNamespace(name="Zolexora Fleet Ops", address="Bengaluru")
    cust = SimpleNamespace(name="Acme Corp", billing_address="Indiranagar, Bengaluru")

    pdf_bytes = generate_invoice_pdf_bytes(invoice, org, cust, adjustments=adjustments)
    assert pdf_bytes.startswith(b"%PDF-")
    assert pdf_bytes.count(b"/Type /Page\n") >= 2

    stmt = SimpleNamespace(
        statement_number="VSS-2026-ABC123",
        statement_date=now,
        period_start=now - datetime.timedelta(days=30),
        period_end=now,
        gross_payable=Decimal("10000.00"),
        total_deductions=Decimal("500.00"),
        total_advances=Decimal("1000.00"),
        net_payable=Decimal("8500.00"),
        currency="INR",
    )
    payables = [
        SimpleNamespace(
            reference_number=f"PAY-00{i}",
            status=PayableStatus.APPROVED,
            deductions=Decimal("50.00"),
            grand_total=Decimal("950.00"),
        )
        for i in range(1, 5)
    ]
    vss_pdf = generate_settlement_statement_pdf_bytes(stmt, org, "Sri Sai Travels", payables=payables)
    assert vss_pdf.startswith(b"%PDF-")


@pytest.mark.asyncio
async def test_allocate_payment_splits_balance_and_blocks_excess(monkeypatch):
    org_id = uuid.uuid4()
    user_id = uuid.uuid4()
    cust_id = uuid.uuid4()
    pay_id = uuid.uuid4()
    inv1_id = uuid.uuid4()
    inv2_id = uuid.uuid4()
    now = datetime.datetime.now(datetime.timezone.utc)

    payment = SimpleNamespace(
        id=pay_id,
        organisation_id=org_id,
        customer_id=cust_id,
        provider="BANK",
        provider_transaction_id="UTR-123",
        payment_method="BANK_TRANSFER",
        amount=Decimal("1000.00"),
        unallocated_amount=Decimal("1000.00"),
        currency="INR",
        payment_date=now,
        status=PaymentStatus.SUCCESS,
        notes=None,
        reconciled_at=now,
        allocations=[],
    )
    resp = PaymentResponse.model_validate(payment)
    assert resp.reconciled_at == now

    inv1 = SimpleNamespace(
        id=inv1_id,
        organisation_id=org_id,
        customer_id=cust_id,
        currency="INR",
        status=InvoiceStatus.FINALIZED,
        amount_paid=Decimal("0.00"),
        amount_due=Decimal("600.00"),
        pdf_url="https://cdn.example/inv1.pdf",
    )
    inv2 = SimpleNamespace(
        id=inv2_id,
        organisation_id=org_id,
        customer_id=cust_id,
        currency="INR",
        status=InvoiceStatus.OVERDUE,
        amount_paid=Decimal("0.00"),
        amount_due=Decimal("500.00"),
        pdf_url="https://cdn.example/inv2.pdf",
    )

    monkeypatch.setattr(payment_routes, "resolve_operational_scope", AsyncMock(return_value=OperationalScope(is_unrestricted=True)))
    monkeypatch.setattr(payment_routes, "ensure_scoped_entity", AsyncMock())
    monkeypatch.setattr(payment_routes, "ensure_open_financial_period", AsyncMock())

    # Over-allocation exceeds unallocated_amount -> 400
    db_over = AsyncMock()
    db_over.execute = AsyncMock(return_value=_DummyResult(payment))
    with pytest.raises(HTTPException) as exc_over:
        await payment_routes.allocate_payment(
            pay_id,
            PaymentAllocateRequest(allocations=[PaymentAllocationCreate(invoice_id=inv1_id, amount_allocated=Decimal("1200.00"))]),
            db=db_over,
            current_org_user=_user(org_id, user_id),
        )
    assert exc_over.value.status_code == 400

    # Valid split allocation across inv1 (600) + inv2 (300)
    db = AsyncMock()
    db.add = MagicMock()
    db.execute = AsyncMock(side_effect=[_DummyResult(payment), _DummyResult([inv1, inv2])])
    result = await payment_routes.allocate_payment(
        pay_id,
        PaymentAllocateRequest(
            allocations=[
                PaymentAllocationCreate(invoice_id=inv1_id, amount_allocated=Decimal("600.00")),
                PaymentAllocationCreate(invoice_id=inv2_id, amount_allocated=Decimal("300.00")),
            ]
        ),
        db=db,
        current_org_user=_user(org_id, user_id),
    )
    assert result.unallocated_amount == Decimal("100.00")
    assert inv1.status == InvoiceStatus.PAID and inv1.amount_due == Decimal("0.00")
    assert inv2.status == InvoiceStatus.PARTIALLY_PAID and inv2.amount_due == Decimal("200.00")
    assert inv1.pdf_url is None and inv2.pdf_url is None
    audit_rows = [c.args[0] for c in db.add.call_args_list if isinstance(c.args[0], FinancialAuditLog)]
    assert any(a.entity_type == "payment" and a.action == "ALLOCATED" for a in audit_rows)


@pytest.mark.asyncio
async def test_cancel_payable_and_settlement_statement_pdf(monkeypatch):
    org_id = uuid.uuid4()
    user_id = uuid.uuid4()
    now = datetime.datetime.now(datetime.timezone.utc)

    monkeypatch.setattr(payable_routes, "resolve_operational_scope", AsyncMock(return_value=OperationalScope(is_unrestricted=True)))
    monkeypatch.setattr(payable_routes, "ensure_scoped_entity", AsyncMock())
    monkeypatch.setattr(payable_routes, "ensure_open_financial_period", AsyncMock())

    # Settled payable -> 409
    settled_payable = SimpleNamespace(id=uuid.uuid4(), status=PayableStatus.SETTLED, created_at=now, notes=None)
    db_settled = AsyncMock()
    db_settled.execute = AsyncMock(return_value=_DummyResult(settled_payable))
    with pytest.raises(HTTPException) as exc1:
        await payable_routes.cancel_payable(settled_payable.id, None, db=db_settled, current_org_user=_user(org_id, user_id))
    assert exc1.value.status_code == 409

    # Approved payable WITH existing settlement row -> 409
    part_payable = SimpleNamespace(id=uuid.uuid4(), status=PayableStatus.APPROVED, created_at=now, notes=None)
    db_has_settlement = AsyncMock()
    db_has_settlement.execute = AsyncMock(side_effect=[_DummyResult(part_payable), _DummyResult(uuid.uuid4())])
    with pytest.raises(HTTPException) as exc2:
        await payable_routes.cancel_payable(part_payable.id, None, db=db_has_settlement, current_org_user=_user(org_id, user_id))
    assert exc2.value.status_code == 409

    # Approved payable with NO settlements -> CANCELLED + audit log
    clean_payable = SimpleNamespace(id=uuid.uuid4(), status=PayableStatus.APPROVED, created_at=now, notes=None)
    db_ok = AsyncMock()
    db_ok.add = MagicMock()
    db_ok.execute = AsyncMock(side_effect=[_DummyResult(clean_payable), _DummyResult(None)])
    res = await payable_routes.cancel_payable(
        clean_payable.id,
        PayableCancelRequest(reason="Duplicate entry"),
        db=db_ok,
        current_org_user=_user(org_id, user_id),
    )
    assert "cancelled" in res["message"].lower()
    assert clean_payable.status == PayableStatus.CANCELLED
    assert any(isinstance(c.args[0], FinancialAuditLog) and c.args[0].action == "CANCELLED" for c in db_ok.add.call_args_list)

    # Settlement statement PDF generation caches URL
    statement = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=org_id,
        vendor_id=uuid.uuid4(),
        statement_number="VSS-2026-PDF1",
        statement_date=now,
        period_start=now - datetime.timedelta(days=7),
        period_end=now,
        gross_payable=Decimal("5000.00"),
        total_deductions=Decimal("0.00"),
        total_advances=Decimal("0.00"),
        net_payable=Decimal("5000.00"),
        currency="INR",
        pdf_url=None,
    )
    upload_spy = AsyncMock(return_value="https://r2.example/vss.pdf")
    monkeypatch.setattr(payable_routes, "upload_document_to_r2", upload_spy)
    db_pdf = AsyncMock()
    db_pdf.add = MagicMock()
    db_pdf.execute = AsyncMock(
        side_effect=[
            _DummyResult(statement),
            _DummyResult(SimpleNamespace(name="Zolexora", address="BLR")),
            _DummyResult([]),
        ]
    )
    db_pdf.scalar = AsyncMock(return_value="Vendor A")
    pdf_res = await payable_routes.generate_settlement_statement_pdf(statement.id, db=db_pdf, current_org_user=_user(org_id, user_id))
    assert pdf_res["pdf_url"] == "https://r2.example/vss.pdf"
    assert statement.pdf_url == "https://r2.example/vss.pdf"
    assert upload_spy.await_count == 1
    pdf_audits = [
        call.args[0]
        for call in db_pdf.add.call_args_list
        if isinstance(call.args[0], FinancialAuditLog)
    ]
    assert len(pdf_audits) == 1
    assert pdf_audits[0].action == "PDF_GENERATED"
    assert pdf_audits[0].new_values == {
        "pdf_generated": True,
        "file_name": "VSS-2026-PDF1.pdf",
    }


@pytest.mark.asyncio
async def test_vendor_settlement_creation_audits_full_snapshot(monkeypatch):
    org_id = uuid.uuid4()
    user_id = uuid.uuid4()
    vendor_id = uuid.uuid4()
    now = datetime.datetime(2026, 12, 10, tzinfo=datetime.timezone.utc)
    payable = SimpleNamespace(
        subtotal=Decimal("5000.00"),
        deductions=Decimal("250.00"),
        advances=Decimal("100.00"),
        grand_total=Decimal("4650.00"),
        currency="INR",
    )

    monkeypatch.setattr(
        payable_routes,
        "resolve_operational_scope",
        AsyncMock(return_value=OperationalScope(is_unrestricted=True)),
    )
    monkeypatch.setattr(payable_routes, "ensure_open_financial_period", AsyncMock())
    monkeypatch.setattr(payable_routes, "assert_no_settlement_period_overlap", AsyncMock())

    added = []
    db = AsyncMock()
    db.scalar = AsyncMock(return_value="Vendor Audit Test")
    db.execute = AsyncMock(return_value=_DummyResult([payable]))
    db.commit = AsyncMock()
    db.refresh = AsyncMock()

    def add_row(row):
        added.append(row)
        if isinstance(row, VendorSettlementStatement):
            row.created_at = now

    db.add = MagicMock(side_effect=add_row)
    request = SimpleNamespace(
        vendor_id=vendor_id,
        statement_date=now.date(),
        period_start=now.date() - datetime.timedelta(days=7),
        period_end=now.date(),
    )

    response = await payable_routes.create_settlement_statement(
        request,
        db=db,
        current_org_user=_user(org_id, user_id),
        current_user=_user(org_id, user_id),
    )

    audit = next(row for row in added if isinstance(row, FinancialAuditLog))
    assert response.vendor_id == vendor_id
    assert audit.action == "CREATED"
    assert audit.old_values is None
    assert audit.new_values == {
        "vendor_id": str(vendor_id),
        "vendor_name": "Vendor Audit Test",
        "statement_number": response.statement_number,
        "statement_date": now.isoformat(),
        "period_start": datetime.datetime.combine(
            request.period_start, datetime.time.min, tzinfo=datetime.timezone.utc
        ).isoformat(),
        "period_end": datetime.datetime.combine(
            request.period_end, datetime.time.max, tzinfo=datetime.timezone.utc
        ).isoformat(),
        "gross_payable": "5000.00",
        "total_deductions": "250.00",
        "total_advances": "100.00",
        "net_payable": "4650.00",
        "currency": "INR",
        "payables_count": 1,
    }


@pytest.mark.asyncio
async def test_toll_statement_csv_reconciliation():
    org_id = uuid.uuid4()
    user_id = uuid.uuid4()
    veh_id = uuid.uuid4()
    trip_id = uuid.uuid4()
    ctx = SimpleNamespace(organisation_id=org_id, user_id=user_id, db=AsyncMock())
    ctx.db.add = MagicMock()
    scope = OperationalScope(is_unrestricted=True)

    stmt = SimpleNamespace(id=uuid.uuid4(), reconciliation_status="PENDING")
    vehicle = SimpleNamespace(id=veh_id, organisation_id=org_id, registration_number="KA01AB1234", fastag_id="TAG-1")
    trip = SimpleNamespace(id=trip_id, organisation_id=org_id, vehicle_id=veh_id)

    csv_ok = (
        "transaction_id,transaction_date,transaction_time,toll_plaza,vehicle_registration,tag_id,amount\n"
        "TXN-100,2026-12-14,08:30:00,Electronic City Plaza,KA01AB1234,TAG-1,125.50\n"
    ).encode()
    ctx.db.execute = AsyncMock(
        side_effect=[
            _DummyResult(vehicle),
            _DummyResult(trip),
            _DummyResult(None),  # no existing FastagTransaction
            _DummyResult(None),  # no 15-min duplicate
        ]
    )
    res_ok = await toll_routes._reconcile_toll_csv(ctx, scope, stmt, csv_ok)
    assert res_ok.reconciliation_status == "LINKED"
    assert res_ok.matched_rows == 1 and res_ok.synced_rows == 1 and res_ok.unmatched_rows == 0

    # Unmatched row -> REVIEW_REQUIRED
    stmt2 = SimpleNamespace(id=uuid.uuid4(), reconciliation_status="PENDING")
    ctx.db.execute = AsyncMock(return_value=_DummyResult(None))
    csv_miss = (
        "transaction_id,transaction_date,transaction_time,toll_plaza,vehicle_registration,amount\n"
        "TXN-999,2026-12-14,08:30:00,Plaza X,UNKNOWN99,50.00\n"
    ).encode()
    res_miss = await toll_routes._reconcile_toll_csv(ctx, scope, stmt2, csv_miss)
    assert res_miss.reconciliation_status == "REVIEW_REQUIRED"
    assert res_miss.unmatched_rows == 1


@pytest.mark.asyncio
async def test_financial_period_close_writes_audit_log():
    org_id = uuid.uuid4()
    user_id = uuid.uuid4()
    period = SimpleNamespace(id=uuid.uuid4(), period_name="DEC-2026", status=PeriodStatus.OPEN)
    db = AsyncMock()
    db.add = MagicMock()
    db.execute = AsyncMock(return_value=_DummyResult(period))

    res = await pl_routes.close_financial_period(period.id, db=db, current_org_user=_user(org_id, user_id))
    assert res["message"] == "Period closed"
    assert period.status == PeriodStatus.CLOSED
    audit_rows = [c.args[0] for c in db.add.call_args_list if isinstance(c.args[0], FinancialAuditLog)]
    assert len(audit_rows) == 1
    assert audit_rows[0].entity_type == "financial_period" and audit_rows[0].action == "CLOSED"
