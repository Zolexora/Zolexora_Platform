import uuid
from types import SimpleNamespace
import pytest
from fastapi import HTTPException

from app.modules.operations.operating_units.schemas import (
    OperatingUnitCreate,
    OperatingUnitUpdate,
)
from app.modules.operations.operating_units.service import OperatingUnitService


@pytest.mark.asyncio
async def test_sub_operating_unit_creation_and_hierarchy_validation():
    org_id = uuid.uuid4()
    parent_id = uuid.uuid4()
    sub_id = uuid.uuid4()
    grandchild_id = uuid.uuid4()

    store = {
        parent_id: SimpleNamespace(
            id=parent_id,
            organisation_id=org_id,
            code="MUM-HQ",
            name="Mumbai HQ",
            status="ACTIVE",
            parent_operating_unit_id=None,
        ),
        sub_id: SimpleNamespace(
            id=sub_id,
            organisation_id=org_id,
            code="MUM-SUB-1",
            name="Mumbai Airport",
            status="ACTIVE",
            parent_operating_unit_id=parent_id,
        ),
        grandchild_id: SimpleNamespace(
            id=grandchild_id,
            organisation_id=org_id,
            code="MUM-T2",
            name="Terminal 2 Desk",
            status="ACTIVE",
            parent_operating_unit_id=sub_id,
        ),
    }

    class _FakeOuRepo:
        async def get_by_id(self, ou_id):
            return store.get(ou_id)

        async def create(self, **kwargs):
            new_id = uuid.uuid4()
            obj = SimpleNamespace(id=new_id, organisation_id=org_id, **kwargs)
            store[new_id] = obj
            return obj

        async def update(self, ou_id, **kwargs):
            obj = store.get(ou_id)
            if not obj:
                return None
            for k, v in kwargs.items():
                setattr(obj, k, v)
            return obj

        async def list_units(self, parent_operating_unit_id=None, limit=500):
            items = list(store.values())
            if parent_operating_unit_id is not None:
                items = [
                    u for u in items if u.parent_operating_unit_id == parent_operating_unit_id
                ]
            return items[:limit]

    service = OperatingUnitService.__new__(OperatingUnitService)
    service.ou_repo = _FakeOuRepo()

    # Valid sub operating unit creation
    created = await service.create_operating_unit(
        OperatingUnitCreate(
            code="MUM-SUB-2",
            name="Mumbai BKC",
            parent_operating_unit_id=parent_id,
        )
    )
    assert created.parent_operating_unit_id == parent_id

    # Filter list by parent_operating_unit_id
    children = await service.list_operating_units(parent_operating_unit_id=parent_id)
    assert {c.code for c in children} == {"MUM-SUB-1", "MUM-SUB-2"}

    # Missing parent returns 404
    with pytest.raises(HTTPException) as missing_exc:
        await service.create_operating_unit(
            OperatingUnitCreate(
                code="ORPHAN",
                name="Orphan Sub Unit",
                parent_operating_unit_id=uuid.uuid4(),
            )
        )
    assert missing_exc.value.status_code == 404

    # Self-parenting returns 400
    with pytest.raises(HTTPException) as self_exc:
        await service.update_operating_unit(
            parent_id,
            OperatingUnitUpdate(parent_operating_unit_id=parent_id),
        )
    assert self_exc.value.status_code == 400

    # Circular hierarchy (setting parent_id's parent to grandchild_id) returns 400
    with pytest.raises(HTTPException) as cycle_exc:
        await service.update_operating_unit(
            parent_id,
            OperatingUnitUpdate(parent_operating_unit_id=grandchild_id),
        )
    assert cycle_exc.value.status_code == 400

    # Clearing parent promotes sub-unit back to top-level
    promoted = await service.update_operating_unit(
        sub_id,
        OperatingUnitUpdate(parent_operating_unit_id=None),
    )
    assert promoted.parent_operating_unit_id is None


def test_finance_scope_clauses_compile_and_lock_unassigned_staff():
    from sqlalchemy import select
    from sqlalchemy.dialects import postgresql

    from app.modules.finance.billing.models import BillingRecord
    from app.modules.finance.expenses.models import Expense
    from app.modules.finance.invoices.models import Invoice
    from app.modules.finance.payables.models import Payable, VendorSettlementStatement
    from app.modules.finance.payments.models import Payment
    from app.modules.operations.access_scope import (
        OperationalScope,
        billing_record_scope_clause,
        expense_scope_clause,
        invoice_scope_clause,
        payable_scope_clause,
        payment_scope_clause,
        settlement_statement_scope_clause,
    )

    org_id = uuid.uuid4()
    ou_id = uuid.uuid4()
    dialect = postgresql.dialect()

    unrestricted = OperationalScope(is_unrestricted=True)
    for builder in (
        billing_record_scope_clause,
        invoice_scope_clause,
        payment_scope_clause,
        payable_scope_clause,
        settlement_statement_scope_clause,
        expense_scope_clause,
    ):
        assert builder(unrestricted, org_id) is None

    unassigned_staff = OperationalScope(is_unrestricted=False, is_ou_restricted=True, operating_unit_ids=frozenset())
    for model, builder in (
        (BillingRecord, billing_record_scope_clause),
        (Invoice, invoice_scope_clause),
        (Payment, payment_scope_clause),
        (Payable, payable_scope_clause),
        (VendorSettlementStatement, settlement_statement_scope_clause),
        (Expense, expense_scope_clause),
    ):
        clause = builder(unassigned_staff, org_id)
        assert clause is not None
        sql_str = str(select(model.id).where(clause).compile(dialect=dialect))
        assert "IS NULL" in sql_str

    assigned_staff = OperationalScope(is_unrestricted=False, is_ou_restricted=True, operating_unit_ids=frozenset({ou_id}))
    for model, builder in (
        (BillingRecord, billing_record_scope_clause),
        (Invoice, invoice_scope_clause),
        (Payment, payment_scope_clause),
        (Payable, payable_scope_clause),
        (VendorSettlementStatement, settlement_statement_scope_clause),
        (Expense, expense_scope_clause),
    ):
        clause = builder(assigned_staff, org_id)
        assert clause is not None
        sql_str = str(select(model.id).where(clause).compile(dialect=dialect))
        assert "operating_unit_id" in sql_str


@pytest.mark.asyncio
async def test_roster_generate_duties_requires_vehicle():
    from app.modules.operations.rosters import routes as roster_routes

    org_id = uuid.uuid4()
    roster = SimpleNamespace(
        id=uuid.uuid4(),
        service_provider_id=org_id,
        customer_id=uuid.uuid4(),
        operating_unit_id=uuid.uuid4(),
        booking_type="ETS",
        active=True,
        shift_time="09:00",
        weekdays=[0, 1, 2, 3, 4],
        duration_minutes=120,
        route_info={},
        route_code="RT1",
        default_vehicle_id=None,
        default_driver_id=None,
        stops=[],
        escort_required=False,
    )

    class _FakeScalar:
        def first(self):
            return roster

    class _FakeRes:
        def scalars(self):
            return _FakeScalar()

    class _FakeDb:
        async def execute(self, _stmt):
            return _FakeRes()

    ctx = SimpleNamespace(organisation_id=org_id, user_id=uuid.uuid4(), is_commander=True, db=_FakeDb())
    with pytest.raises(HTTPException) as exc:
        await roster_routes.generate_duties_from_roster(
            roster.id, roster_routes.GenerateDutiesRequest(), ctx=ctx
        )
    assert exc.value.status_code == 422
