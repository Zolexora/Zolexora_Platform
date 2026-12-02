import uuid
import pytest
from fastapi import HTTPException

from app.modules.operations.booking_field_schemas.formula_engine import (
    FormulaError,
    evaluate_formula,
    evaluate_formula_map,
    topological_sort_formulas,
    validate_formula_expression,
)
from app.modules.operations.booking_field_schemas.master_sheet import upsert_master_sheet
from app.modules.operations.booking_field_schemas.schemas import (
    CalculationFormula,
    CustomFieldDefinition,
    MasterSheetUpsert,
)


def test_formula_engine_supports_addition_percentages_conditionals_and_helpers():
    ctx = {
        "duty_start_time": "2026-12-02T09:00:00Z",
        "duty_end_time": "2026-12-02T12:30:00Z",
        "route_info": {
            "start_odometer": 1000,
            "end_odometer": 1045,
            "cargo_items": [{"weight_kg": 120}, {"weight_kg": 80}],
        },
        "custom_fields": {
            "base_fare": 1500,
            "toll_charge": 250,
        },
    }
    assert evaluate_formula("base_fare + toll_charge", ctx) == 1750.0
    assert evaluate_formula("SUM(base_fare, toll_charge)", ctx) == 1750.0
    assert evaluate_formula("2.4% * 1000", ctx) == 24.0
    assert evaluate_formula("PCT(base_fare + toll_charge, 2.4)", ctx) == 42.0
    assert evaluate_formula("route_info.end_odometer - route_info.start_odometer", ctx) == 45.0
    assert evaluate_formula("ARRAY_SUM(route_info.cargo_items[].weight_kg)", ctx) == 200.0
    assert evaluate_formula("HOURS_BETWEEN(duty_start_time, duty_end_time)", ctx) == 3.5
    assert evaluate_formula("IF(base_fare > 1000, base_fare * 1.1, base_fare)", ctx) == 1650.0


def test_formula_engine_evaluates_dependencies_topologically_and_rejects_cycles():
    ctx = {"custom_fields": {"base_amount": 1000, "extra_fee": 200}}
    computed = evaluate_formula_map(
        [
            ("grand_total", "subtotal + service_tax", 2, "number"),
            ("service_tax", "2.4% * subtotal", 2, "number"),
            ("subtotal", "base_amount + extra_fee", 2, "number"),
        ],
        ctx,
    )
    assert computed == {"subtotal": 1200.0, "service_tax": 28.8, "grand_total": 1228.8}

    with pytest.raises(FormulaError, match="Circular calculation dependency"):
        topological_sort_formulas({"col_a": "col_b + 1", "col_b": "col_a * 2"})

    with pytest.raises(FormulaError, match="cannot reference itself"):
        topological_sort_formulas({"col_a": "col_a + 1"})

    assert validate_formula_expression("ROUND(PCT(total_sell, 2.4) + base_fee, 2)") == {"total_sell", "base_fee"}


async def test_master_sheet_validates_rate_card_roles_and_formula_cycles():
    payload = MasterSheetUpsert(
        service_category="PASSENGER",
        database_columns=[],
        custom_columns=[
            CustomFieldDefinition(
                key="col_a",
                label="Col A",
                type="number",
                rate_card_role="CALCULATE_VALUE",
                calculation_formula=CalculationFormula(expression="col_b + 10"),
            ),
            CustomFieldDefinition(
                key="col_b",
                label="Col B",
                type="number",
                rate_card_role="CALCULATE_VALUE",
                calculation_formula=CalculationFormula(expression="col_a + 5"),
            ),
        ],
    )
    with pytest.raises(HTTPException, match="Circular calculation dependency"):
        await upsert_master_sheet(db=None, organisation_id=uuid.uuid4(), payload=payload)
