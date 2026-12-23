"""Regression tests for Batch 3: rate-card immutability, duty lock, FinancialEngine, and scoping."""
from __future__ import annotations

import datetime
import io
import uuid
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import HTTPException, UploadFile

from app.modules.finance.billing.engine import FinancialEngine
from app.modules.finance.billing.enums import RateRuleType
from app.modules.finance.billing.models import RateCardRule
from app.modules.finance.billing.routes import RuleIn, VersionIn, _CSV_OPTIONAL_CONDITION_FIELDS
from app.modules.finance.payments.models import Payment, PaymentStatus
from app.modules.finance.payments.routes import reconcile_bank_statement
from app.modules.integrations.fastag.routes import get_trip_fastag_reconciliation
from app.modules.operations.access_scope import (
    OperationalScope,
    expense_scope_clause,
    payable_scope_clause,
)
from app.modules.operations.bookings.enums import BookingStatus
from app.modules.operations.duties import service as duties_service
from app.modules.operations.duties.schemas import DutyStatus, DutyUpdateRequest


def test_financial_engine_ist_weekday_slab_exclusive_and_discount_cap():
    # 2026-12-16T20:00:00Z == 2026-12-17 01:30:00 IST (Thursday: weekday == 3)
    utc_dt = datetime.datetime(2026, 12, 16, 20, 0, 0, tzinfo=datetime.timezone.utc)
    duty = SimpleNamespace(id=uuid.uuid4())
    trip = SimpleNamespace(
        id=uuid.uuid4(),
        total_distance_km=Decimal("10.00"),
        start_timestamp=None,
        end_timestamp=None,
        waiting_minutes=Decimal("0"),
        toll_amount=Decimal("0"),
        parking_amount=Decimal("0"),
        fuel_amount=Decimal("0"),
    )
    booking = SimpleNamespace(
        customer_id=uuid.uuid4(),
        booking_type="SPOT",
        service_type="PASSENGER",
        duty_start_time=utc_dt,
        duty_end_time=utc_dt + datetime.timedelta(hours=2),
        vehicle_requirements={"vehicle_type": "SEDAN"},
        driver_requirements={},
        route_info={},
        operational_instructions=None,
        eway_bill_number=None,
        escort_required=False,
        source="MANUAL",
        stops=[],
        custom_fields={},
    )
    facts = FinancialEngine.extract_operational_facts(duty, trip, booking)
    assert facts["weekday"] == 3  # Thursday in IST, not Wednesday UTC (2)

    low_slab = RateCardRule(
        id=uuid.uuid4(),
        rate_card_version_id=uuid.uuid4(),
        side="CUSTOMER",
        rule_type=RateRuleType.SLAB_KM,
        name="0-50km Slab",
        base_amount=Decimal("500.00"),
        quantity_included=Decimal("0"),
        rate_per_unit=Decimal("10.00"),
        is_percentage=False,
        percentage_value=Decimal("0"),
        sequence=1,
        application_mode="EXCLUSIVE",
        conflict_group="SLAB",
        priority=0,
        conditions={"slab_min_km": 0, "slab_max_km": 50, "time_from": "00:00", "time_to": "05:00"},
    )
    high_slab = RateCardRule(
        id=uuid.uuid4(),
        rate_card_version_id=low_slab.rate_card_version_id,
        side="CUSTOMER",
        rule_type=RateRuleType.SLAB_KM,
        name="50-100km Slab",
        base_amount=Decimal("0"),
        quantity_included=Decimal("0"),
        rate_per_unit=Decimal("8.00"),
        is_percentage=False,
        percentage_value=Decimal("0"),
        sequence=2,
        application_mode="EXCLUSIVE",
        conflict_group="SLAB",
        priority=0,
        conditions={"slab_min_km": 50, "slab_max_km": 100, "weekday": [3], "vehicle_type": ["sedan"]},
    )
    disc_1 = RateCardRule(
        id=uuid.uuid4(),
        rate_card_version_id=low_slab.rate_card_version_id,
        side="CUSTOMER",
        rule_type=RateRuleType.PERCENTAGE_DISCOUNT,
        name="Disc 60%",
        base_amount=Decimal("0"),
        quantity_included=Decimal("0"),
        rate_per_unit=Decimal("0"),
        is_percentage=True,
        percentage_value=Decimal("60"),
        sequence=10,
        application_mode="STACK",
        conflict_group=None,
        priority=0,
        conditions={},
    )
    disc_2 = RateCardRule(
        id=uuid.uuid4(),
        rate_card_version_id=low_slab.rate_card_version_id,
        side="CUSTOMER",
        rule_type=RateRuleType.PERCENTAGE_DISCOUNT,
        name="Disc 60% extra",
        base_amount=Decimal("0"),
        quantity_included=Decimal("0"),
        rate_per_unit=Decimal("0"),
        is_percentage=True,
        percentage_value=Decimal("60"),
        sequence=11,
        application_mode="STACK",
        conflict_group=None,
        priority=0,
        conditions={},
    )
    custom_pct = RateCardRule(
        id=uuid.uuid4(),
        rate_card_version_id=low_slab.rate_card_version_id,
        side="CUSTOMER",
        rule_type=RateRuleType.CUSTOM_ADJUSTMENT,
        name="Promo Pct",
        base_amount=Decimal("0"),
        quantity_included=Decimal("0"),
        rate_per_unit=Decimal("0"),
        is_percentage=True,
        percentage_value=Decimal("10"),
        sequence=20,
        application_mode="STACK",
        conflict_group=None,
        priority=0,
        conditions={},
    )

    selected = FinancialEngine.resolve_rule_conflicts([low_slab, high_slab], facts)
    assert [r.name for r in selected] == ["0-50km Slab"]

    totals = FinancialEngine._calculate_totals([low_slab, disc_1, disc_2, custom_pct], facts)
    assert totals["taxable_amount"] >= Decimal("0.00")
    assert totals["grand_total"] >= Decimal("0.00")
    pct_line = next(line for line in totals["lines"] if line["description"] == "Promo Pct")
    assert pct_line["unit_rate"] == Decimal("10")

    # Rate-card RuleIn & CSV accept vehicle_type condition.
    rule_in = RuleIn(
        rule_type=RateRuleType.FIXED_TRIP,
        name="Sedan",
        base_amount=Decimal("100"),
        conditions={"vehicle_type": "SEDAN"},
    )
    assert rule_in.conditions["vehicle_type"] == "SEDAN"
    assert "vehicle_type" in _CSV_OPTIONAL_CONDITION_FIELDS
    assert VersionIn().is_immutable is True


@pytest.mark.asyncio
async def test_update_duty_blocks_confirmed_booking_pricing_fields(monkeypatch):
    org_id = uuid.uuid4()
    booking_id = uuid.uuid4()
    duty = SimpleNamespace(
        id=uuid.uuid4(),
        duty_number="DTY-1",
        organisation_id=org_id,
        booking_id=booking_id,
        status=DutyStatus.ASSIGNED,
        scheduled_start_time=datetime.datetime(2026, 12, 16, 10, 0, tzinfo=datetime.timezone.utc),
        scheduled_end_time=datetime.datetime(2026, 12, 16, 12, 0, tzinfo=datetime.timezone.utc),
        vehicle_id=uuid.uuid4(),
        driver_id=uuid.uuid4(),
    )
    confirmed_booking = SimpleNamespace(
        id=booking_id,
        service_provider_id=org_id,
        customer_id=uuid.uuid4(),
        status=BookingStatus.CONFIRMED,
    )

    async def fake_scope(_ctx, _db):
        return OperationalScope(is_unrestricted=True)

    async def fake_get(_ctx, _id, *, scope=None, lock=False):
        return duty

    db = MagicMock()
    bk_res = MagicMock()
    bk_res.scalars.return_value.first.return_value = confirmed_booking
    db.execute = AsyncMock(return_value=bk_res)

    monkeypatch.setattr(duties_service, "resolve_operational_scope", fake_scope)
    monkeypatch.setattr(duties_service, "_get", fake_get)
    ctx = SimpleNamespace(organisation_id=org_id, user_id=uuid.uuid4(), is_commander=True, db=db)

    with pytest.raises(HTTPException) as exc:
        await duties_service.update_duty(
            ctx,
            duty.id,
            DutyUpdateRequest(custom_fields={"department": "FINANCE"}),
        )
    assert exc.value.status_code == 409


@pytest.mark.asyncio
async def test_fastag_reconciliation_passes_duty_model_and_scopes(monkeypatch):
    from app.modules.integrations.fastag import routes as fastag_routes

    org_id = uuid.uuid4()
    duty_id = uuid.uuid4()
    trip_id = uuid.uuid4()
    trip = SimpleNamespace(id=trip_id, duty_id=duty_id, trip_number="TR-1", toll_amount=Decimal("100.00"))
    duty = SimpleNamespace(id=duty_id, organisation_id=org_id)

    trip_res = MagicMock()
    trip_res.scalars.return_value.first.return_value = trip
    duty_res = MagicMock()
    duty_res.scalars.return_value.first.return_value = duty
    tx_res = MagicMock()
    tx_res.scalars.return_value.all.return_value = []

    db = MagicMock()
    db.execute = AsyncMock(side_effect=[trip_res, duty_res, tx_res])

    seen = {}

    async def fake_ensure_duty_access(ctx_arg, db_arg, duty_arg):
        seen["duty_arg"] = duty_arg

    monkeypatch.setattr(fastag_routes, "ensure_duty_access", fake_ensure_duty_access)
    ctx = SimpleNamespace(organisation_id=org_id, user_id=uuid.uuid4(), is_commander=False, db=db)

    res = await get_trip_fastag_reconciliation(trip_id, ctx=ctx)
    assert seen["duty_arg"] is duty
    assert res.trip_number == "TR-1"


@pytest.mark.asyncio
async def test_per_plaza_tolls_in_fastag_and_billing_engine(monkeypatch):
    from app.modules.finance.billing.models import RateRuleType
    from app.modules.integrations.fastag import routes as fastag_routes

    org_id = uuid.uuid4()
    duty_id = uuid.uuid4()
    trip_id = uuid.uuid4()
    now = datetime.datetime.now(datetime.timezone.utc)
    trip = SimpleNamespace(
        id=trip_id,
        duty_id=duty_id,
        trip_number="TR-PLAZA-1",
        toll_amount=Decimal("180.00"),
        tolls=[
            {"toll_name": "Kherki Daula", "amount": "100.00"},
            {"toll_name": "Manesar Plaza", "amount": "80.00"},
        ],
        total_distance_km=Decimal("40.0"),
        start_odometer=Decimal("100.0"),
        end_odometer=Decimal("140.0"),
        start_timestamp=now,
        end_timestamp=now + datetime.timedelta(hours=1),
        waiting_minutes=0,
        parking_amount=Decimal("0.00"),
        fuel_amount=Decimal("0.00"),
    )
    duty = SimpleNamespace(id=duty_id, organisation_id=org_id)
    tx1 = SimpleNamespace(
        id=uuid.uuid4(),
        vehicle_id=uuid.uuid4(),
        trip_id=trip_id,
        transaction_ref="TX-1",
        plaza_name="kherki  daula",
        amount=Decimal("100.00"),
        transacted_at=now,
        duplicate_flag=False,
        reconciled=False,
    )
    tx2 = SimpleNamespace(
        id=uuid.uuid4(),
        vehicle_id=uuid.uuid4(),
        trip_id=trip_id,
        transaction_ref="TX-2",
        plaza_name="Extra Plaza",
        amount=Decimal("50.00"),
        transacted_at=now,
        duplicate_flag=False,
        reconciled=False,
    )

    trip_res = MagicMock()
    trip_res.scalars.return_value.first.return_value = trip
    duty_res = MagicMock()
    duty_res.scalars.return_value.first.return_value = duty
    tx_res = MagicMock()
    tx_res.scalars.return_value.all.return_value = [tx1, tx2]

    db = MagicMock()
    db.execute = AsyncMock(side_effect=[trip_res, duty_res, tx_res])

    async def fake_ensure_duty_access(ctx_arg, db_arg, duty_arg):
        return None

    monkeypatch.setattr(fastag_routes, "ensure_duty_access", fake_ensure_duty_access)
    ctx = SimpleNamespace(organisation_id=org_id, user_id=uuid.uuid4(), is_commander=False, db=db)

    recon = await get_trip_fastag_reconciliation(trip_id, ctx=ctx)
    assert len(recon.driver_tolls) == 2
    by_plaza = {item.plaza_name.casefold(): item for item in recon.plaza_comparisons}
    assert by_plaza["kherki daula"].matched is True
    assert by_plaza["kherki daula"].variance == Decimal("0.00")
    assert by_plaza["manesar plaza"].matched is False
    assert by_plaza["manesar plaza"].variance == Decimal("80.00")
    assert by_plaza["extra plaza"].matched is False
    assert by_plaza["extra plaza"].variance == Decimal("-50.00")

    facts = BillingEngine.extract_operational_facts(duty, trip)
    assert len(facts["tolls"]) == 2
    toll_rule = SimpleNamespace(
        id=uuid.uuid4(),
        name="Toll Reimbursement",
        rule_type=RateRuleType.TOLL,
        base_amount=Decimal("0.00"),
        rate_per_unit=Decimal("0.00"),
        quantity_included=Decimal("0.00"),
        percentage_value=Decimal("0.00"),
        is_percentage=False,
        conditions={},
    )
    totals = BillingEngine._calculate_totals([toll_rule], facts)
    assert totals["lines"][0]["amount"] == Decimal("180.00")
    assert "Kherki Daula: ₹100.00" in totals["lines"][0]["description"]
    assert "Manesar Plaza: ₹80.00" in totals["lines"][0]["description"]


@pytest.mark.asyncio
async def test_reconcile_bank_statement_bom_amount_and_status(monkeypatch):
    from app.modules.finance.payments import routes as payments_routes

    org_id = uuid.uuid4()
    good_pmt = Payment(
        id=uuid.uuid4(),
        organisation_id=org_id,
        provider="BANK",
        provider_transaction_id="UTR-OK",
        amount=Decimal("500.00"),
        unallocated_amount=Decimal("0.00"),
        status=PaymentStatus.SUCCESS,
        payment_date=datetime.datetime.now(datetime.timezone.utc),
    )
    mismatch_pmt = Payment(
        id=uuid.uuid4(),
        organisation_id=org_id,
        provider="BANK",
        provider_transaction_id="UTR-BADAMT",
        amount=Decimal("300.00"),
        unallocated_amount=Decimal("0.00"),
        status=PaymentStatus.SUCCESS,
        payment_date=datetime.datetime.now(datetime.timezone.utc),
    )

    pmt_res = MagicMock()
    pmt_res.scalars.return_value.all.return_value = [good_pmt, mismatch_pmt]
    db = MagicMock()
    db.execute = AsyncMock(return_value=pmt_res)
    db.commit = AsyncMock()

    async def fake_scope(_u, _d):
        return OperationalScope(is_unrestricted=True)

    monkeypatch.setattr(payments_routes, "resolve_operational_scope", fake_scope)

    csv_bytes = (
        "\ufeffreference_number,amount,date\n"
        "UTR-OK,500.00,2026-12-16\n"
        "UTR-BADAMT,999.00,2026-12-16\n"
    ).encode("utf-8")
    upload = UploadFile(filename="STATEMENT.CSV", file=io.BytesIO(csv_bytes))
    ctx_user = SimpleNamespace(organisation_id=org_id, is_commander=True)

    result = await reconcile_bank_statement(file=upload, db=db, current_org_user=ctx_user)
    assert result["matched_payments"] == 1
    assert result["unmatched_rows"] == 1
    assert good_pmt.reconciled_at is not None
    assert mismatch_pmt.reconciled_at is None


def test_scope_clauses_include_trip_expenses_and_cap_payables():
    org_id = uuid.uuid4()
    ou_scope = OperationalScope(
        is_unrestricted=False,
        is_ou_restricted=True,
        operating_unit_ids=frozenset({uuid.uuid4()}),
    )
    exp_sql = str(expense_scope_clause(ou_scope, org_id))
    assert "expenses.trip_id" in exp_sql

    from sqlalchemy.dialects import postgresql

    pay_sql = str(
        payable_scope_clause(ou_scope, org_id).compile(
            dialect=postgresql.dialect(),
            compile_kwargs={"literal_binds": True},
        )
    )
    assert "CAP-" in pay_sql
    assert "ride_requests" in pay_sql
