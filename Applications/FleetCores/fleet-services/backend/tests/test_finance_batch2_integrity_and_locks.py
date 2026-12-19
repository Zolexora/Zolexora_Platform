"""Integration & concurrency tests for Batch 2 data integrity and row locks."""
from __future__ import annotations

import asyncio
import datetime
import uuid
from decimal import Decimal

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select

from app.db.session import AsyncSessionLocal, rls_bypass
from app.main import app
from app.modules.finance.billing.enums import BillingStatus, RateRuleType
from app.modules.finance.billing.models import BillingRecord, FinancialSnapshot, FinancialSnapshotLine
from app.modules.operations.bookings.enums import BookingServiceType, BookingStatus
from app.modules.operations.bookings.models import Booking
from app.modules.operations.duties.models import Duty
from app.modules.operations.duties.schemas import DutyStatus
from auth_support import token as make_test_token


@pytest.mark.asyncio
async def test_batch2_invoice_cancel_adjustment_payable_and_concurrency_guards():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        user_id = uuid.uuid4()
        headers = {"Authorization": f"Bearer {make_test_token(user_id, 'fin-batch2@test.com')}"}

        onb = await client.post(
            "/api/v1/onboarding",
            json={"name": "Batch2 Finance Org", "organisation_type": "Private Limited Company"},
            headers=headers,
        )
        assert onb.status_code == 201, onb.text
        org_id = uuid.UUID(onb.json()["organisation"]["id"])

        cust = await client.post("/api/v1/crm/clients", json={"name": "Integrity Client"}, headers=headers)
        assert cust.status_code == 201
        customer_id = uuid.UUID(cust.json()["id"])

        vend = await client.post(
            "/api/v1/vendors",
            json={"name": "Integrity Vendor", "phone": "9999977777"},
            headers=headers,
        )
        assert vend.status_code == 201
        vendor_id = uuid.UUID(vend.json()["id"])

        # Seed 3 BillingRecords for separate invoice scenarios.
        br_cancel_id = uuid.uuid4()
        br_adj_id = uuid.uuid4()
        br_race_id = uuid.uuid4()
        snap_cancel_id = uuid.uuid4()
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
            for idx, (br_id, snap_id) in enumerate(
                ((br_cancel_id, snap_cancel_id), (br_adj_id, uuid.uuid4()), (br_race_id, uuid.uuid4())), start=1
            ):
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
                db.add(
                    FinancialSnapshot(
                        id=snap_id,
                        organisation_id=org_id,
                        duty_id=duty_id,
                        subtotal=Decimal("1000.00"),
                        taxable_amount=Decimal("1000.00"),
                        tax_amount=Decimal("0.00"),
                        discount_amount=Decimal("0.00"),
                        surcharge_amount=Decimal("0.00"),
                        grand_total=Decimal("1000.00"),
                        currency="INR",
                        is_finalized=False,
                        lines=[
                            FinancialSnapshotLine(
                                description="Trip Base",
                                rule_type=RateRuleType.FIXED_TRIP.value,
                                quantity=Decimal("1.00"),
                                unit="TRIP",
                                unit_rate=Decimal("1000.00"),
                                amount=Decimal("1000.00"),
                                is_tax=False,
                            )
                        ],
                    )
                )
                await db.flush()
                db.add(
                    BillingRecord(
                        id=br_id,
                        organisation_id=org_id,
                        customer_id=customer_id,
                        duty_id=duty_id,
                        status=BillingStatus.PENDING,
                        snapshot_id=snap_id,
                    )
                )
            await db.commit()

        # 1. Duplicate billing record IDs rejected; unpaid finalized invoice can cancel & unlock snapshot.
        dup_inv = await client.post(
            "/api/v1/invoices",
            json={
                "customer_id": str(customer_id),
                "billing_record_ids": [str(br_cancel_id), str(br_cancel_id)],
                "invoice_date": "2026-12-01",
                "due_date": "2026-12-15",
            },
            headers=headers,
        )
        assert dup_inv.status_code == 400

        inv_cancel = await client.post(
            "/api/v1/invoices",
            json={
                "customer_id": str(customer_id),
                "billing_record_ids": [str(br_cancel_id)],
                "invoice_date": "2026-12-01",
                "due_date": "2026-12-15",
            },
            headers=headers,
        )
        assert inv_cancel.status_code == 201
        inv_cancel_id = inv_cancel.json()["id"]
        assert (await client.post(f"/api/v1/invoices/{inv_cancel_id}/finalize", headers=headers)).status_code == 200
        assert (
            await client.post(f"/api/v1/invoices/{inv_cancel_id}/cancel?reason=Regroup", headers=headers)
        ).status_code == 200
        # Cancelled invoice blocks PDF generation.
        assert (await client.post(f"/api/v1/invoices/{inv_cancel_id}/pdf", headers=headers)).status_code == 400

        async with AsyncSessionLocal() as db, rls_bypass(db):
            snap_row = (
                await db.execute(select(FinancialSnapshot).where(FinancialSnapshot.id == snap_cancel_id))
            ).scalar_one()
            assert snap_row.is_finalized is False

        # 2. Adjustment bounds + cannot cancel invoice with payments or adjustments.
        inv_adj = await client.post(
            "/api/v1/invoices",
            json={
                "customer_id": str(customer_id),
                "billing_record_ids": [str(br_adj_id)],
                "invoice_date": "2026-12-02",
                "due_date": "2026-12-16",
            },
            headers=headers,
        )
        assert inv_adj.status_code == 201
        inv_adj_id = inv_adj.json()["id"]
        assert (await client.post(f"/api/v1/invoices/{inv_adj_id}/finalize", headers=headers)).status_code == 200

        neg_cn = await client.post(
            "/api/v1/adjustments",
            json={
                "customer_id": str(customer_id),
                "invoice_id": inv_adj_id,
                "note_type": "CREDIT",
                "note_date": "2026-12-03",
                "reason": "Invalid negative",
                "lines": [{"description": "Bad", "amount": "-50.00"}],
                "tax_lines": [],
            },
            headers=headers,
        )
        assert neg_cn.status_code == 422

        over_cn = await client.post(
            "/api/v1/adjustments",
            json={
                "customer_id": str(customer_id),
                "invoice_id": inv_adj_id,
                "note_type": "CREDIT",
                "note_date": "2026-12-03",
                "reason": "Too big",
                "lines": [{"description": "Over credit", "amount": "1500.00"}],
                "tax_lines": [],
            },
            headers=headers,
        )
        assert over_cn.status_code == 400

        ok_cn = await client.post(
            "/api/v1/adjustments",
            json={
                "customer_id": str(customer_id),
                "invoice_id": inv_adj_id,
                "note_type": "CREDIT",
                "note_date": "2026-12-03",
                "reason": "Valid credit",
                "lines": [{"description": "Discount", "amount": "200.00"}],
                "tax_lines": [],
            },
            headers=headers,
        )
        assert ok_cn.status_code == 201

        # Cannot cancel invoice with adjustment note.
        assert (
            await client.post(f"/api/v1/invoices/{inv_adj_id}/cancel?reason=Nope", headers=headers)
        ).status_code == 409

        # Partial payment -> cannot cancel PARTIALLY_PAID invoice.
        pmt = await client.post(
            "/api/v1/payments",
            json={
                "provider": "MANUAL",
                "amount": "300.00",
                "payment_method": "UPI",
                "payment_date": "2026-12-04",
                "allocations": [{"invoice_id": inv_adj_id, "amount_allocated": "300.00"}],
            },
            headers=headers,
        )
        assert pmt.status_code == 201
        assert (
            await client.post(f"/api/v1/invoices/{inv_adj_id}/cancel?reason=Paid", headers=headers)
        ).status_code == 400

        # 3. Payable validation, overpayment rejection, SETTLED rejection & VSS period requirement.
        neg_pay = await client.post(
            "/api/v1/payables",
            json={
                "vendor_id": str(vendor_id),
                "reference_number": f"PAY-{uuid.uuid4().hex[:6]}",
                "lines": [
                    {"description": "Trip", "amount": "100.00", "is_deduction": False},
                    {"description": "Penalty", "amount": "250.00", "is_deduction": True},
                ],
            },
            headers=headers,
        )
        assert neg_pay.status_code == 400

        pay_res = await client.post(
            "/api/v1/payables",
            json={
                "vendor_id": str(vendor_id),
                "reference_number": f"PAY-{uuid.uuid4().hex[:6]}",
                "lines": [{"description": "Trip Payout", "amount": "500.00", "is_deduction": False}],
            },
            headers=headers,
        )
        assert pay_res.status_code == 201
        payable_id = pay_res.json()["id"]
        assert (await client.post(f"/api/v1/payables/{payable_id}/approve", headers=headers)).status_code == 200

        over_settle = await client.post(
            f"/api/v1/payables/{payable_id}/settlements",
            json={"amount": "600.00", "settlement_date": "2026-12-05", "payment_reference": "OVER"},
            headers=headers,
        )
        assert over_settle.status_code == 400

        unbounded_vss = await client.post(
            "/api/v1/payables/statements",
            json={"vendor_id": str(vendor_id), "statement_date": "2026-12-06"},
            headers=headers,
        )
        assert unbounded_vss.status_code == 422

        driver_statement = await client.post(
            "/api/v1/payables/statements",
            json={
                "driver_id": str(uuid.uuid4()),
                "period_start": "2026-12-01",
                "period_end": "2026-12-06",
            },
            headers=headers,
        )
        assert driver_statement.status_code == 422

        # 4. Concurrent settlement race on the 500 payable: two 400 payouts -> only one succeeds!
        r1, r2 = await asyncio.gather(
            client.post(
                f"/api/v1/payables/{payable_id}/settlements",
                json={"amount": "400.00", "settlement_date": "2026-12-05", "payment_reference": "UTR-1"},
                headers=headers,
            ),
            client.post(
                f"/api/v1/payables/{payable_id}/settlements",
                json={"amount": "400.00", "settlement_date": "2026-12-05", "payment_reference": "UTR-2"},
                headers=headers,
            ),
        )
        assert sorted([r1.status_code, r2.status_code]) == [201, 400]

        # Settle exact remaining 100 -> SETTLED -> further settlement rejected.
        assert (
            await client.post(
                f"/api/v1/payables/{payable_id}/settlements",
                json={"amount": "100.00", "settlement_date": "2026-12-05", "payment_reference": "UTR-3"},
                headers=headers,
            )
        ).status_code == 201
        assert (
            await client.post(
                f"/api/v1/payables/{payable_id}/settlements",
                json={"amount": "10.00", "settlement_date": "2026-12-05", "payment_reference": "UTR-4"},
                headers=headers,
            )
        ).status_code == 400

        # 5. Concurrent payment allocation race on an invoice of 1000.00.
        inv_race = await client.post(
            "/api/v1/invoices",
            json={
                "customer_id": str(customer_id),
                "billing_record_ids": [str(br_race_id)],
                "invoice_date": "2026-12-05",
                "due_date": "2026-12-20",
            },
            headers=headers,
        )
        assert inv_race.status_code == 201
        inv_race_id = inv_race.json()["id"]
        assert (await client.post(f"/api/v1/invoices/{inv_race_id}/finalize", headers=headers)).status_code == 200

        p1, p2 = await asyncio.gather(
            client.post(
                "/api/v1/payments",
                json={
                    "provider": "MANUAL",
                    "amount": "800.00",
                    "payment_date": "2026-12-06",
                    "allocations": [{"invoice_id": inv_race_id, "amount_allocated": "800.00"}],
                },
                headers=headers,
            ),
            client.post(
                "/api/v1/payments",
                json={
                    "provider": "MANUAL",
                    "amount": "800.00",
                    "payment_date": "2026-12-06",
                    "allocations": [{"invoice_id": inv_race_id, "amount_allocated": "800.00"}],
                },
                headers=headers,
            ),
        )
        assert sorted([p1.status_code, p2.status_code]) == [201, 400]
        inv_final = (await client.get(f"/api/v1/invoices/{inv_race_id}", headers=headers)).json()
        assert Decimal(str(inv_final["amount_paid"])) == Decimal("800.00")
        assert Decimal(str(inv_final["amount_due"])) == Decimal("200.00")
