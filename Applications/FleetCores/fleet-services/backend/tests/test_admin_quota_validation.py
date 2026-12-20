import uuid
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app.core.tenant_quotas import ensure_quota_capacity
from app.modules.core.platform.admin_routes import QuotaUpdateRequest


def test_quota_updates_reject_invalid_limits_and_empty_updates():
    with pytest.raises(ValidationError):
        QuotaUpdateRequest(max_members=0)
    with pytest.raises(ValidationError):
        QuotaUpdateRequest(max_vehicles=50_001)
    with pytest.raises(ValidationError):
        QuotaUpdateRequest(tier="CUSTOM")
    with pytest.raises(ValidationError):
        QuotaUpdateRequest()


@pytest.mark.asyncio
async def test_quota_capacity_rejects_addition_at_configured_limit():
    organisation_id = uuid.uuid4()
    quota = SimpleNamespace(max_vehicles=2)
    calls = []

    class Result:
        def __init__(self, value):
            self.value = value

        def scalar_one_or_none(self):
            return self.value

        def scalar_one(self):
            return self.value

    class Db:
        async def execute(self, statement, params=None):
            sql = str(statement)
            calls.append(sql)
            if "pg_advisory_xact_lock" in sql:
                return Result(None)
            if "tenant_quotas" in sql:
                return Result(quota)
            if "vehicles" in sql:
                return Result(2)
            raise AssertionError(f"Unexpected quota query: {sql}")

    with pytest.raises(HTTPException) as exc:
        await ensure_quota_capacity(Db(), organisation_id, "vehicles", 1)

    assert exc.value.status_code == 409
    assert "maximum 2 vehicles" in exc.value.detail
    assert sum("pg_advisory_xact_lock" in sql for sql in calls) == 1

