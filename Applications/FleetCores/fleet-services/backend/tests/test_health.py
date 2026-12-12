import pytest
from httpx import ASGITransport, AsyncClient
from app.main import app
from app.db.session import get_db


@pytest.mark.asyncio
async def test_health_endpoint():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.get("/health")
        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "ok"
        assert data["service"] == "zolexora-fleetcores-api"
        assert "version" in data


@pytest.mark.asyncio
async def test_readiness_hides_database_exception():
    class BrokenDatabase:
        async def execute(self, _statement):
            raise RuntimeError("database connection details")

    async def broken_db():
        yield BrokenDatabase()

    app.dependency_overrides[get_db] = broken_db
    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            response = await client.get("/ready")
    finally:
        app.dependency_overrides.pop(get_db, None)

    assert response.status_code == 503
    assert response.json() == {
        "status": "degraded",
        "service": "zolexora-fleetcores-api",
        "database": "unhealthy",
    }
    assert "database connection details" not in response.text


@pytest.mark.asyncio
async def test_readiness_fails_when_startup_bootstrap_failed():
    class HealthyDatabase:
        async def execute(self, _statement):
            return None

    async def healthy_db():
        yield HealthyDatabase()

    previous_failures = app.state.bootstrap_failures
    app.state.bootstrap_failures = ["role_templates"]
    app.dependency_overrides[get_db] = healthy_db
    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            response = await client.get("/ready")
    finally:
        app.dependency_overrides.pop(get_db, None)
        app.state.bootstrap_failures = previous_failures

    assert response.status_code == 503
    assert response.json() == {
        "status": "degraded",
        "service": "zolexora-fleetcores-api",
        "database": "ok",
        "bootstrap": "unhealthy",
    }
