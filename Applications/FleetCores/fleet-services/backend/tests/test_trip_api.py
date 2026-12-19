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
