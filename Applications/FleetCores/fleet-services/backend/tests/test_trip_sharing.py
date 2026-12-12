import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import HTTPException

from app.modules.operations.trips.service import ensure_trip_share_access


@pytest.mark.asyncio
async def test_trip_share_requires_tracking_or_dispatch_permission():
    ctx = SimpleNamespace(
        is_business_session=False,
        is_commander=False,
        permissions=set(),
        member_id=None,
        organisation_id=uuid.uuid4(),
        has_permission=lambda permission: False,
    )
    trip = SimpleNamespace(duty_id=uuid.uuid4())
    db = MagicMock()
    db.execute = AsyncMock()

    with pytest.raises(HTTPException) as error:
        await ensure_trip_share_access(ctx, trip, db)

    assert error.value.status_code == 403
    db.execute.assert_not_awaited()
