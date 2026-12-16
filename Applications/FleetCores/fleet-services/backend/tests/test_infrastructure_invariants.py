import pytest
import os
from pathlib import Path
from app.cli.infrastructure import attempt_d1_provisioning

_BACKEND_DIR = Path(__file__).parent.parent  # fleet-services/backend/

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

