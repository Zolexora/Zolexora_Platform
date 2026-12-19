import json
import os

if os.environ.get("INFISICAL_ENV") != "test" or os.environ.get("NODE_ENV") != "test":
    raise RuntimeError(
        "FleetCores backend tests must run with the Infisical test environment and NODE_ENV=test."
    )

import httpx
import pytest
import pytest_asyncio
from app.auth import dependencies, zolexora
from app.db import models as _db_models  # noqa: F401 -- register every declarative model for tests
from app.db.session import engine
from auth_support import claims_from_token


_AUTH_TRANSPORT_TESTS = {"test_auth_hardening.py", "test_auth_service.py"}


@pytest_asyncio.fixture(autouse=True)
async def mock_auth_gateway(request, monkeypatch):
    """Keep API integration tests independent of AuthGuard credentials and network state."""
    if request.path.name in _AUTH_TRANSPORT_TESTS:
        yield
        return

    def handler(http_request: httpx.Request) -> httpx.Response:
        if http_request.url.path == "/api/v1/partners/reserve-id":
            payload = json.loads(http_request.content or b"{}")
            return httpx.Response(200, json={"zolexora_id": payload.get("zolexora_id")})
        return httpx.Response(404)

    async def introspect_token(value: str):
        claims = claims_from_token(value)
        if not claims:
            raise zolexora.InvalidToken("mock auth rejected token")
        return claims

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        monkeypatch.setattr(dependencies, "introspect", introspect_token)
        monkeypatch.setattr(zolexora, "_get_client", lambda: client)
        zolexora._cache.clear()
        dependencies.invalidate_auth_caches()
        yield
        zolexora._cache.clear()
        dependencies.invalidate_auth_caches()


@pytest_asyncio.fixture(scope="session", autouse=True)
async def cleanup_engine():
    yield
    await engine.dispose()
