import pytest
from app.db import models as _db_models  # noqa: F401 -- register every declarative model for tests
from app.db.session import engine


@pytest.fixture(autouse=True)
async def cleanup_engine():
    yield
    await engine.dispose()
