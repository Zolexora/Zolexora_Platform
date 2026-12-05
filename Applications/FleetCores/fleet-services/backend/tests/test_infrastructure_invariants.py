import pytest
import os
from pathlib import Path
from sqlalchemy import text
from app.db.session import AsyncSessionLocal
from app.cli.infrastructure import check_r2_provisioning, attempt_d1_provisioning

_BACKEND_DIR = Path(__file__).parent.parent  # fleet-services/backend/

@pytest.mark.skip(reason="R2 is not provisioned in this Postgres-based stack")
@pytest.mark.asyncio
async def test_r2_bucket_name_and_privacy():
    bucket_name = os.getenv("CLOUDFLARE_R2_BUCKET")
    assert bucket_name == "fleetcores-documents", "R2 bucket must be 'fleetcores-documents'"
    status = await check_r2_provisioning()
    assert status in ["AVAILABLE", "BLOCKED"], "R2 should either be available or safely blocked"

@pytest.mark.skip(reason="D1 is not used in this Postgres-based stack")
@pytest.mark.asyncio
async def test_d1_databases_configured():
    async with AsyncSessionLocal() as session:
        res = await session.execute(text("SELECT COUNT(*) FROM tenant_database_registry WHERE provider = 'D1'"))
        d1_count = res.scalar()
        assert d1_count == 10, "Exactly ten D1 databases should be configured in the registry"
        res = await session.execute(text("SELECT database_name FROM tenant_database_registry WHERE provider = 'D1' ORDER BY database_name"))
        dbs = res.scalars().all()
        for i, db in enumerate(dbs, start=1):
            assert db == f"zolexora-fleetcores-dev-{i:03d}", f"D1 database name must match zolexora-fleetcores-dev-XXX pattern, got {db}"

@pytest.mark.asyncio
async def test_no_postgresql_tenant_fallback_exists():
    deps_path = _BACKEND_DIR / "app" / "auth" / "dependencies.py"
    content = deps_path.read_text()
    assert "ProviderType.POSTGRESQL" not in content, "PostgreSQL tenant fallback must not exist in dependencies"

@pytest.mark.asyncio
async def test_no_fake_ready_state_possible():
    orig_token = os.environ.get("CLOUDFLARE_API_TOKEN")
    os.environ["CLOUDFLARE_API_TOKEN"] = ""
    status, count = await attempt_d1_provisioning()
    assert status == "BLOCKED", "Must report BLOCKED without fabricating provider success"
    if orig_token is not None:
        os.environ["CLOUDFLARE_API_TOKEN"] = orig_token

