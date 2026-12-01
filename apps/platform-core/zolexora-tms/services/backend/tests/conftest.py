import os

# Must be set before app settings are imported: enables HS256 test tokens only under test.
os.environ.setdefault("NODE_ENV", "test")
os.environ.setdefault("JWT_SECRET", "test-jwt-secret-for-testing")

import pytest
from app.db import models as _db_models  # noqa: F401 -- register every declarative model for tests
from app.db.session import engine


@pytest.fixture(autouse=True)
async def cleanup_engine():
    yield
    await engine.dispose()
