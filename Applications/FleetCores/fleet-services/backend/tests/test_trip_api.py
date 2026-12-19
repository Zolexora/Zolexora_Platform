import uuid
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.auth.dependencies import get_current_active_organisation
from app.db.session import get_db
from app.modules.operations.trips import routes as trips_routes
from app.modules.operations.trips.enums import TripStatus
from app.modules.operations.trips import share_routes


@pytest.mark.asyncio
async def test_trip_list_validates_status_and_pagination(monkeypatch):
    app = FastAPI()
    app.include_router(trips_routes.router)
    app.dependency_overrides[get_current_active_organisation] = lambda: SimpleNamespace(
        organisation_id=uuid.uuid4()
    )

    async def fake_db():
        yield object()

    app.dependency_overrides[get_db] = fake_db
    observed = {}

    async def fake_list_trips(**kwargs):
        observed.update(kwargs)
        return []

    monkeypatch.setattr(trips_routes.service, "list_trips", fake_list_trips)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        invalid_status = await client.get("/api/v1/trips?status=NOT_A_STATUS")
        oversized_limit = await client.get("/api/v1/trips?limit=501")
        negative_offset = await client.get("/api/v1/trips?offset=-1")
        valid = await client.get("/api/v1/trips?status=IN_TRANSIT&limit=500&offset=0")

    assert invalid_status.status_code == 422
    assert oversized_limit.status_code == 422
    assert negative_offset.status_code == 422
    assert valid.status_code == 200
    assert observed["status_filter"] is TripStatus.IN_TRANSIT
    assert observed["limit"] == 500
    assert observed["offset"] == 0


@pytest.mark.asyncio
async def test_completed_trip_cannot_issue_or_renew_tracking_link(monkeypatch):
    trip = SimpleNamespace(
        id=uuid.uuid4(),
        organisation_id=uuid.uuid4(),
        status=TripStatus.TRIP_COMPLETED,
    )

    class _Result:
        def scalars(self):
            return self

        def first(self):
            return trip

    class _FakeDb:
        async def execute(self, _stmt):
            return _Result()

    async def _allow_access(*_args):
        return None

    monkeypatch.setattr(share_routes, "ensure_trip_share_access", _allow_access)
    ctx = SimpleNamespace(organisation_id=trip.organisation_id, user_id=uuid.uuid4())

    from fastapi import HTTPException

    with pytest.raises(HTTPException) as exc:
        await share_routes.create_share_link(trip.id, ctx, _FakeDb())

    assert exc.value.status_code == 409


@pytest.mark.asyncio
async def test_trip_events_and_finance_compliance_list_routes_bound_pagination():
    from app.auth.dependencies import get_current_user
    from app.modules.core.compliance import routes as compliance_routes
    from app.modules.finance.expenses import routes as expenses_routes
    from app.modules.finance.invoices import routes as invoices_routes
    from app.modules.finance.payables import routes as payables_routes
    from app.modules.finance.payments import routes as payments_routes

    app = FastAPI()
    for mod in (trips_routes, invoices_routes, payables_routes, payments_routes, expenses_routes, compliance_routes):
        app.include_router(mod.router)

    fake_user = SimpleNamespace(
        organisation_id=uuid.uuid4(),
        id=uuid.uuid4(),
        is_commander=True,
        is_business_session=True,
        permissions=set(),
        member_id=None,
        has_permission=lambda _perm: True,
    )
    app.dependency_overrides[get_current_active_organisation] = lambda: fake_user
    app.dependency_overrides[get_current_user] = lambda: fake_user

    async def fake_db():
        yield object()

    app.dependency_overrides[get_db] = fake_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        for path in (
            f"/api/v1/trips/{uuid.uuid4()}/events?limit=501",
            "/invoices?limit=501",
            "/invoices?skip=-1",
            "/payables?limit=501",
            "/payables?skip=-1",
            "/payments?limit=501",
            "/payments?skip=-1",
            "/expenses?limit=501",
            "/expenses?skip=-1",
            "/api/v1/compliance/records?limit=501",
            "/api/v1/compliance/records?skip=-1",
        ):
            res = await client.get(path)
            assert res.status_code == 422, f"{path} returned {res.status_code}: {res.text}"


def test_format_validation_error_strips_pydantic_input_and_url():
    from pydantic import BaseModel, Field, ValidationError
    from app.modules.finance.billing.routes import _format_validation_error

    class _Sample(BaseModel):
        amount: int = Field(gt=0)

    try:
        _Sample(amount=-9999)
    except ValidationError as exc:
        msg = _format_validation_error(exc)
    else:
        raise AssertionError("Expected ValidationError")

    assert "amount:" in msg
    assert "pydantic.dev" not in msg
    assert "-9999" not in msg

