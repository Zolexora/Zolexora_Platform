"""Integration tests for Batch 1 finance fixes: closed financial periods, P&L accuracy, and OVERDUE invoices."""
from __future__ import annotations

import datetime
import uuid
from decimal import Decimal

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import update

from app.db.session import AsyncSessionLocal, rls_bypass
from app.main import app
from app.modules.finance.billing.enums import BillingStatus, RateRuleType
from app.modules.finance.billing.models import BillingRecord, FinancialSnapshot, FinancialSnapshotLine
from app.modules.finance.invoices.enums import InvoiceStatus
from app.modules.finance.invoices.models import Invoice
from app.modules.operations.bookings.enums import BookingServiceType, BookingStatus
from app.modules.operations.bookings.models import Booking
from app.modules.operations.duties.schemas import DutyStatus
from app.modules.operations.duties.models import Duty
from auth_support import token as make_test_token


@pytest.mark.asyncio
async def test_closed_period_enforcement_pnl_and_overdue_payments():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        user_id = uuid.uuid4()
        headers = {"Authorization": f"Bearer {make_test_token(user_id, 'fin-batch1@test.com')}"}

        onb = await client.post(
            "/api/v1/onboarding",
            json={"name": "Batch1 Finance Org", "organisation_type": "Private Limited Company"},
            headers=headers,
        )
        assert onb.status_code == 201, onb.text
        org_id = uuid.UUID(onb.json()["organisation"]["id"])

        client_res = await client.post(
            "/api/v1/crm/clients",
            json={"name": "Acme Logistics"},
            headers=headers,
        )
        assert client_res.status_code == 201, client_res.text
        customer_id = uuid.UUID(client_res.json()["id"])

        vendor_res = await client.post(
            "/api/v1/vendors",
            json={"name": "Prime Fleet Vendor", "phone": "9999988888"},
            headers=headers,
        )
        assert vendor_res.status_code == 201, vendor_res.text
        vendor_id = uuid.UUID(vendor_res.json()["id"])

        # Seed two pending BillingRecords (each linked to a Duty) so we can create finalized & overdue invoices cleanly.
        br_closed_id = uuid.uuid4()
        br_open_id = uuid.uuid4()
        now = datetime.datetime.now(datetime.timezone.utc)
        async with AsyncSessionLocal() as db, rls_bypass(db):
            booking_id = uuid.uuid4()
            db.add(
                Booking(
                    id=booking_id,
                    booking_number=f"BK-{uuid.uuid4().hex[:8].upper()}",
                    service_provider_id=org_id,
                    customer_id=customer_id,
                    booking_type="SPOT",
                    service_type=BookingServiceType.PASSENGER,
                    status=BookingStatus.CONFIRMED,
                    duty_start_time=now,
                    duty_end_time=now + datetime.timedelta(hours=2),
                )
            )
            await db.flush()
            for idx, (br_id, total) in enumerate(((br_closed_id, Decimal("1000.00")), (br_open_id, Decimal("2000.00"))), start=1):
                duty_id = uuid.uuid4()
                db.add(
                    Duty(
                        id=duty_id,
                        duty_number=f"DTY-{uuid.uuid4().hex[:8].upper()}-{idx}",
                        organisation_id=org_id,
                        booking_id=booking_id,
                        scheduled_start_time=now,
                        scheduled_end_time=now + datetime.timedelta(hours=2),
                        status=DutyStatus.DUTY_COMPLETED,
                    )
                )
                await db.flush()
                snap = FinancialSnapshot(
                    id=uuid.uuid4(),
                    organisation_id=org_id,
                    duty_id=duty_id,
                    subtotal=total,
                    taxable_amount=total,
                    tax_amount=Decimal("100.00"),
                    discount_amount=Decimal("0.00"),
                    surcharge_amount=Decimal("0.00"),
                    grand_total=total + Decimal("100.00"),
                    currency="INR",
                    is_finalized=False,
                    lines=[
                        FinancialSnapshotLine(
                            description="Base Trip",
                            rule_type=RateRuleType.FIXED_TRIP.value,
                            quantity=Decimal("1.00"),
                            unit="TRIP",
                            unit_rate=total,
                            amount=total,
                            is_tax=False,
                        ),
                        FinancialSnapshotLine(
                            description="GST 10%",
                            rule_type=RateRuleType.TAX_IGST.value,
                            quantity=Decimal("1.00"),
                            unit="%",
                            unit_rate=Decimal("10.00"),
                            amount=Decimal("100.00"),
                            is_tax=True,
                        ),
                    ],
                )
                db.add(snap)
                await db.flush()
                db.add(
                    BillingRecord(
                        id=br_id,
                        organisation_id=org_id,
                        customer_id=customer_id,
                        duty_id=duty_id,
                        status=BillingStatus.PENDING,
                        snapshot_id=snap.id,
                    )
                )
            await db.commit()

        # 1. Period validation: inverted range rejected; valid range opened; duplicate & overlap rejected.
        bad_period = await client.post(
            "/api/v1/pl/periods",
            json={"period_name": "Invalid", "start_date": "2026-10-31", "end_date": "2026-10-01"},
            headers=headers,
        )
        assert bad_period.status_code == 422

        p1 = await client.post(
            "/api/v1/pl/periods",
            json={"period_name": "FY26-Oct", "start_date": "2026-10-01", "end_date": "2026-10-31"},
            headers=headers,
        )
        assert p1.status_code == 200, p1.text
        p1_id = p1.json()["id"]

        dup = await client.post(
            "/api/v1/pl/periods",
            json={"period_name": "FY26-Oct", "start_date": "2026-11-01", "end_date": "2026-11-30"},
            headers=headers,
        )
        assert dup.status_code == 409

        overlap = await client.post(
            "/api/v1/pl/periods",
            json={"period_name": "FY26-Oct-Overlap", "start_date": "2026-10-15", "end_date": "2026-11-05"},
            headers=headers,
        )
        assert overlap.status_code == 409

        # Close Oct period; re-close must fail 400.
        close_res = await client.post(f"/api/v1/pl/periods/{p1_id}/close", headers=headers)
        assert close_res.status_code == 200
        reclose_res = await client.post(f"/api/v1/pl/periods/{p1_id}/close", headers=headers)
        assert reclose_res.status_code == 400

        # 2. Closed period blocks backdated writes in October, allows November writes.
        blocked_inv = await client.post(
            "/api/v1/invoices",
            json={
                "customer_id": str(customer_id),
                "billing_record_ids": [str(br_closed_id)],
                "invoice_date": "2026-10-15",
                "due_date": "2026-10-30",
            },
            headers=headers,
        )
        assert blocked_inv.status_code == 409

        blocked_exp = await client.post(
            "/api/v1/expenses",
            json={"category": "FUEL", "amount": "150.00", "expense_date": "2026-10-20", "notes": "Backdated fuel"},
            headers=headers,
        )
        assert blocked_exp.status_code == 409

        # Create finalized invoice on 2026-11-15, then set non-midnight UTC timestamp and OVERDUE status.
        inv_res = await client.post(
            "/api/v1/invoices",
            json={
                "customer_id": str(customer_id),
                "billing_record_ids": [str(br_open_id)],
                "invoice_date": "2026-11-15",
                "due_date": "2026-11-20",
            },
            headers=headers,
        )
        assert inv_res.status_code == 201, inv_res.text
        inv_id = uuid.UUID(inv_res.json()["id"])

        fin_res = await client.post(f"/api/v1/invoices/{inv_id}/finalize", headers=headers)
        assert fin_res.status_code == 200

        # Mark invoice OVERDUE with 18:30 UTC invoice_date to verify end_date inclusivity, ageing, P&L, and payment.
        async with AsyncSessionLocal() as db, rls_bypass(db):
            await db.execute(
                update(Invoice)
                .where(Invoice.id == inv_id)
                .values(
                    status=InvoiceStatus.OVERDUE,
                    invoice_date=datetime.datetime(2026, 11, 15, 18, 30, tzinfo=datetime.timezone.utc),
                )
            )
            await db.commit()

        # Issue a Credit Note on 2026-11-15 reducing net revenue by 200 and tax by 20;
        # also verify closed-period note_date is blocked (409).
        blocked_cn = await client.post(
            "/api/v1/adjustments",
            json={
                "customer_id": str(customer_id),
                "invoice_id": str(inv_id),
                "note_type": "CREDIT",
                "note_date": "2026-10-25",
                "reason": "Backdated credit",
                "lines": [{"description": "Waiver", "amount": "50.00"}],
                "tax_lines": [],
            },
            headers=headers,
        )
        assert blocked_cn.status_code == 409

        cn_res = await client.post(
            "/api/v1/adjustments",
            json={
                "customer_id": str(customer_id),
                "invoice_id": str(inv_id),
                "note_type": "CREDIT",
                "note_date": "2026-11-15",
                "reason": "Delay waiver",
                "lines": [{"description": "Wait waiver", "amount": "200.00"}],
                "tax_lines": [{"tax_name": "IGST", "tax_amount": "20.00"}],
            },
            headers=headers,
        )
        assert cn_res.status_code == 201, cn_res.text

        # Same-day expense on 2026-11-15; verify P&L includes invoice, CN reduction, and expense.
        exp_res = await client.post(
            "/api/v1/expenses",
            json={"category": "TOLL", "amount": "300.00", "expense_date": "2026-11-15", "notes": "Highway toll"},
            headers=headers,
        )
        assert exp_res.status_code == 201, exp_res.text

        # Approve a payable of 500.00.
        pay_doc = await client.post(
            "/api/v1/payables",
            json={
                "vendor_id": str(vendor_id),
                "reference_number": f"PAY-{uuid.uuid4().hex[:6]}",
                "lines": [{"description": "Trip payout", "amount": "500.00", "is_deduction": False}],
            },
            headers=headers,
        )
        assert pay_doc.status_code == 201, pay_doc.text
        payable_id = pay_doc.json()["id"]
        assert (await client.post(f"/api/v1/payables/{payable_id}/approve", headers=headers)).status_code == 200

        # Blocked settlement inside closed Oct period; allowed in Nov.
        blocked_settle = await client.post(
            f"/api/v1/payables/{payable_id}/settlements",
            json={"amount": "100.00", "settlement_date": "2026-10-20", "payment_reference": "UTR-OLD"},
            headers=headers,
        )
        assert blocked_settle.status_code == 409

        # Receivables ageing must include the OVERDUE invoice balance (2100 - 220 = 1880).
        ageing = await client.get("/api/v1/invoices/reports/receivables-ageing", headers=headers)
        assert ageing.status_code == 200
        assert Decimal(str(ageing.json()["total_outstanding"])) == Decimal("1880.00")

        # P&L filtered strictly to [2026-11-15, 2026-11-15] must NOT drop 18:30Z invoice or CN!
        # Net revenue = 2000 - 200 = 1800, Taxes = 100 - 20 = 80, Gross = 2100 - 220 = 1880, Expense = 300.
        pnl_day = await client.get(
            "/api/v1/pl/summary?start_date=2026-11-15&end_date=2026-11-15",
            headers=headers,
        )
        assert pnl_day.status_code == 200, pnl_day.text
        pnl_json = pnl_day.json()
        assert Decimal(str(pnl_json["total_revenue_net"])) == Decimal("1800.00")
        assert Decimal(str(pnl_json["total_taxes_collected"])) == Decimal("80.00")
        assert Decimal(str(pnl_json["total_revenue_gross"])) == Decimal("1880.00")
        assert Decimal(str(pnl_json["total_operational_expenses"])) == Decimal("300.00")

        # Customer payment against OVERDUE invoice must succeed (201) and blocked in closed Oct period (409).
        blocked_pmt = await client.post(
            "/api/v1/payments",
            json={
                "provider": "MANUAL",
                "amount": "1880.00",
                "payment_method": "NEFT",
                "payment_date": "2026-10-18",
                "allocations": [{"invoice_id": str(inv_id), "amount_allocated": "1880.00"}],
            },
            headers=headers,
        )
        assert blocked_pmt.status_code == 409

        ok_pmt = await client.post(
            "/api/v1/payments",
            json={
                "provider": "MANUAL",
                "amount": "1880.00",
                "payment_method": "NEFT",
                "payment_date": "2026-11-21",
                "allocations": [{"invoice_id": str(inv_id), "amount_allocated": "1880.00"}],
            },
            headers=headers,
        )
        assert ok_pmt.status_code == 201, ok_pmt.text
        inv_after = await client.get(f"/api/v1/invoices/{inv_id}", headers=headers)
        assert inv_after.status_code == 200
        assert inv_after.json()["status"] == "PAID"
        assert Decimal(str(inv_after.json()["amount_due"])) == Decimal("0.00")
