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
    VendorRateCardCreate,
    _validate_output_field_schedule_ownership,
    _validate_paired_rate_card_payload,
    _validate_unique_rule_combinations,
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


def test_rate_card_api_rejects_missing_customer_rules_before_database_access():
    with pytest.raises(HTTPException, match="at least one customer sell rule"):
        _validate_paired_rate_card_payload(RateCardCreate(
            name="Incomplete rate card",
            service_id=uuid.uuid4(),
            customer_id=uuid.uuid4(),
        ))


def test_rate_card_allows_client_rules_without_vendor_schedules():
    customer_rules = _validate_paired_rate_card_payload(RateCardCreate(
        name="Client only rate card",
        service_id=uuid.uuid4(),
        customer_id=uuid.uuid4(),
        initial_version={"customer_rules": [_rule("client_sell_amount")], "vendor_schedules": []},
    ))
    assert len(customer_rules) == 1

    rule = RateCardRule(
        id=uuid.uuid4(),
        rate_card_version_id=uuid.uuid4(),
        side="CUSTOMER",
        vendor_id=None,
        rule_type=RateRuleType.FIXED_TRIP,
        name="client_sell_amount",
        base_amount=Decimal("1000"),
        quantity_included=Decimal("0"),
        rate_per_unit=Decimal("0"),
        is_percentage=False,
        percentage_value=Decimal("0"),
        sequence=10,
        application_mode="STACK",
        conditions={"output_field_key": "client_sell_amount"},
    )
    result = FinancialEngine.evaluate_pair(SimpleNamespace(rules=[rule]), {})
    assert result["customer"]["calculated_fields"] == {"client_sell_amount": Decimal("1000.00")}
    assert result["vendors"] == []


def test_vendor_rate_card_requires_linked_rate_card_id():
    with pytest.raises(HTTPException, match="rate_card_id"):
        _validate_paired_rate_card_payload(RateCardCreate(
            side="VENDOR",
            vendor_id=uuid.uuid4(),
        ))

    linked_id = uuid.uuid4()
    assert _validate_paired_rate_card_payload(RateCardCreate(
        side="VENDOR",
        rate_card_id=linked_id,
    )) == []

    vendor_payload = VendorRateCardCreate(
        vendor_id=uuid.uuid4(),
        rules=[_rule("vendor_cost_amount")],
    )
    assert len(vendor_payload.rules) == 1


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

    sql = str(db.statement.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
    assert "rate_cards.customer_id =" in sql
    assert "rate_cards.customer_id IS NULL" not in sql
    assert "rate_cards.booking_type =" in sql
    assert "rate_card_versions.effective_from <=" in sql
    assert "rate_card_versions.effective_to >" in sql
    assert "'CUSTOMER'" in sql
    assert "'VENDOR'" not in sql

    await select_rate_card_version(
        db,
        organisation_id=uuid.uuid4(),
        customer_id=uuid.uuid4(),
        service_code="SPOT",
        effective_at=datetime.datetime(2026, 11, 30, tzinfo=datetime.timezone.utc),
        require_vendor=True,
    )
    sql_vendor = str(db.statement.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))
    assert "'VENDOR'" in sql_vendor


def test_all_declarative_models_are_registered_for_tests():
    required_tables = {
        "organisations",
        "bookings",
        "booking_duties",
        "booking_trips",
        "rate_cards",
        "rate_card_versions",
        "rate_card_rules",
        "financial_snapshots",
    }
    assert required_tables <= set(Base.metadata.tables)


def test_multiple_calculated_fields_on_same_deciding_factors_allowed_and_evaluated():
    deciding = {"zone": "North", "cab_type": "Sedan"}
    trip_rule = RuleIn(
        rule_type="FIXED_TRIP",
        name="trip_amount",
        base_amount=1200,
        application_mode="EXCLUSIVE",
        conflict_group="BASE_RATE:trip_amount",
        conditions={"custom_fields": deciding, "output_field_key": "trip_amount"},
    )
    guard_rule = RuleIn(
        rule_type="FIXED_TRIP",
        name="guard_rate",
        base_amount=300,
        application_mode="EXCLUSIVE",
        conflict_group="BASE_RATE:guard_rate",
        conditions={"custom_fields": deciding, "output_field_key": "guard_rate"},
    )
    _validate_unique_rule_combinations([("Client sell rate", [trip_rule, guard_rule])])
    with pytest.raises(HTTPException, match="same calculated column"):
        _validate_unique_rule_combinations([("Client sell rate", [trip_rule, trip_rule])])

    result = FinancialEngine.evaluate_pair(
        SimpleNamespace(rules=[
            RateCardRule(
                id=uuid.uuid4(),
                rate_card_version_id=uuid.uuid4(),
                side="CUSTOMER",
                vendor_id=None,
                rule_type=RateRuleType.FIXED_TRIP,
                name="Trip Amount",
                base_amount=Decimal("1200"),
                quantity_included=Decimal("0"),
                rate_per_unit=Decimal("0"),
                is_percentage=False,
                percentage_value=Decimal("0"),
                sequence=10,
                application_mode="EXCLUSIVE",
                conflict_group="BASE_RATE",
                conditions={"custom_fields": deciding, "output_field_key": "trip_amount"},
            ),
            RateCardRule(
                id=uuid.uuid4(),
                rate_card_version_id=uuid.uuid4(),
                side="CUSTOMER",
                vendor_id=None,
                rule_type=RateRuleType.FIXED_TRIP,
                name="Guard Rate",
                base_amount=Decimal("300"),
                quantity_included=Decimal("0"),
                rate_per_unit=Decimal("0"),
                is_percentage=False,
                percentage_value=Decimal("0"),
                sequence=20,
                application_mode="EXCLUSIVE",
                conflict_group="BASE_RATE",
                conditions={"custom_fields": deciding, "output_field_key": "guard_rate"},
            ),
        ]),
        {"custom_fields": deciding},
    )
    assert result["customer"]["calculated_fields"] == {
        "trip_amount": Decimal("1200.00"),
        "guard_rate": Decimal("300.00"),
    }


@pytest.mark.asyncio
async def test_read_rate_card_csv_rows_skips_blank_lines_and_rejects_extra_cells():
    from app.modules.finance.billing.routes import _read_rate_card_csv_rows

    class _FakeUpload:
        def __init__(self, filename: str, payload: bytes):
            self.filename = filename
            self._payload = payload

        async def read(self, size: int = -1) -> bytes:
            self.read_size = size
            return self._payload if size < 0 else self._payload[:size]

    csv_with_blanks = (
        "rate_card_name,client_id,service_id,vendor_code,calculated_value_column,base_amount\n"
        f"RC,{uuid.uuid4()},{uuid.uuid4()},VND-01,vendor_cost,900\n"
        ",,,,\n"
    ).encode("utf-8")
    rows = await _read_rate_card_csv_rows(_FakeUpload("vendor.csv", csv_with_blanks), "VENDOR")
    assert len(rows) == 1
    assert rows[0]["vendor_code"] == "VND-01"

    csv_with_extra_cell = (
        "rate_card_name,client_id,service_id,calculated_value_column,base_amount\n"
        f"RC,{uuid.uuid4()},{uuid.uuid4()},trip_amount,1200,EXTRA_STRAY_VALUE\n"
    ).encode("utf-8")
    with pytest.raises(HTTPException, match="extra column"):
        await _read_rate_card_csv_rows(_FakeUpload("client.csv", csv_with_extra_cell), "CUSTOMER")

    oversized_upload = _FakeUpload("client.csv", b"x" * 1_000_010)
    with pytest.raises(HTTPException, match="between 1 byte and 1 MB"):
        await _read_rate_card_csv_rows(oversized_upload, "CUSTOMER")
    assert oversized_upload.read_size == 1_000_001


def test_financial_engine_matches_jsonb_deciding_factor_from_booking_record():
    rule = RateCardRule(
        id=uuid.uuid4(),
        rate_card_version_id=uuid.uuid4(),
        side="CUSTOMER",
        vendor_id=None,
        rule_type=RateRuleType.FIXED_TRIP,
        name="trip_amount",
        base_amount=Decimal("1500"),
        quantity_included=Decimal("0"),
        rate_per_unit=Decimal("0"),
        is_percentage=False,
        percentage_value=Decimal("0"),
        sequence=10,
        application_mode="EXCLUSIVE",
        conflict_group="BASE_RATE:trip_amount",
        conditions={
            "custom_fields": {"vehicle_requirements.vehicle_type": "SUV"},
            "output_field_key": "trip_amount",
        },
    )
    facts = {
        "custom_fields": {},
        "booking_record": {
            "vehicle_requirements": {"vehicle_type": "SUV"},
            "escort_required": True,
        },
    }
    assert FinancialEngine.rule_matches(rule, facts) is True
