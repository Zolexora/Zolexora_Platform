import datetime
import uuid
from decimal import Decimal
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from sqlalchemy.dialects import postgresql

from app.db.base import Base
from app.modules.finance.billing.engine import FinancialEngine
from app.modules.finance.billing.enums import RateRuleType
from app.modules.finance.billing.models import RateCardRule
from app.modules.finance.billing.routes import (
    RateCardCreate,
    RuleIn,
    _validate_output_field_schedule_ownership,
    _validate_paired_rate_card_payload,
)
from app.modules.finance.billing.selection import select_rate_card_version


def _rule(output_field_key: str) -> RuleIn:
    return RuleIn(
        rule_type="FIXED_TRIP",
        name="Fixed rate",
        base_amount=100,
        conditions={"output_field_key": output_field_key},
    )


def test_calculated_field_can_be_shared_within_one_schedule():
    _validate_output_field_schedule_ownership([
        ("client sell schedule", [_rule("client_sell_amount"), _rule("client_sell_amount")]),
    ])


def test_calculated_field_cannot_be_shared_across_client_and_vendor_schedules():
    with pytest.raises(HTTPException, match="separate calculated field"):
        _validate_output_field_schedule_ownership([
            ("client sell schedule", [_rule("trip_amount")]),
            (f"vendor cost schedule {uuid.uuid4()}", [_rule("trip_amount")]),
        ])


def test_client_and_vendor_calculated_fields_remain_separate():
    vendor_id = uuid.uuid4()

    def engine_rule(side: str, output_field_key: str, amount: str, *, vendor: uuid.UUID | None = None) -> RateCardRule:
        return RateCardRule(
            id=uuid.uuid4(),
            rate_card_version_id=uuid.uuid4(),
            side=side,
            vendor_id=vendor,
            rule_type=RateRuleType.FIXED_TRIP,
            name=output_field_key,
            base_amount=Decimal(amount),
            quantity_included=Decimal("0"),
            rate_per_unit=Decimal("0"),
            is_percentage=False,
            percentage_value=Decimal("0"),
            sequence=10,
            application_mode="STACK",
            conditions={"output_field_key": output_field_key},
        )

    result = FinancialEngine.evaluate_pair(
        SimpleNamespace(rules=[
            engine_rule("CUSTOMER", "client_sell_amount", "1000"),
            engine_rule("CUSTOMER", "client_sell_amount", "200"),
            engine_rule("VENDOR", "vendor_cost_amount", "750", vendor=vendor_id),
        ]),
        {},
    )

    assert result["customer"]["calculated_fields"] == {"client_sell_amount": Decimal("1200.00")}
    assert result["vendors"][0]["cost"]["calculated_fields"] == {"vendor_cost_amount": Decimal("750.00")}


def test_paired_rate_card_api_rejects_an_unpaired_payload_before_database_access():
    with pytest.raises(HTTPException, match="customer rules, and at least one vendor schedule"):
        _validate_paired_rate_card_payload(RateCardCreate(
            name="Incomplete rate card",
            service_id=uuid.uuid4(),
            customer_id=uuid.uuid4(),
        ))


@pytest.mark.asyncio
async def test_rate_card_selection_uses_exact_client_service_and_effective_time():
    class EmptyResult:
        def first(self):
            return None

    class RecordingDb:
        statement = None

        async def execute(self, statement):
            self.statement = statement
            return EmptyResult()

    db = RecordingDb()
    assert await select_rate_card_version(
        db,
        organisation_id=uuid.uuid4(),
        customer_id=uuid.uuid4(),
        service_code="SPOT",
        effective_at=datetime.datetime(2026, 11, 30, tzinfo=datetime.timezone.utc),
    ) is None

    sql = str(db.statement.compile(dialect=postgresql.dialect()))
    assert "rate_cards.customer_id =" in sql
    assert "rate_cards.customer_id IS NULL" not in sql
    assert "rate_cards.booking_type =" in sql
    assert "rate_card_versions.effective_from <=" in sql
    assert "rate_card_versions.effective_to >" in sql


def test_all_declarative_models_are_registered_for_tests():
    required_tables = {
        "organisations",
        "bookings",
        "duties",
        "trips",
        "rate_cards",
        "rate_card_versions",
        "rate_card_rules",
        "financial_snapshots",
    }
    assert required_tables <= set(Base.metadata.tables)
