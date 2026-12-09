from io import BytesIO
from types import SimpleNamespace
import uuid

import pytest
from fastapi import HTTPException, UploadFile

from app.core.storage import MAX_UPLOAD_BYTES
from app.modules.fleet.vehicles.routes import upload_document


@pytest.mark.asyncio
async def test_oversized_vehicle_document_returns_413():
    file = UploadFile(filename="oversized.pdf", file=BytesIO(b"x" * (MAX_UPLOAD_BYTES + 1)))

    with pytest.raises(HTTPException) as exc:
        await upload_document(
            vehicle_id=uuid.uuid4(),
            doc_type="rc",
            file=file,
            ctx=SimpleNamespace(organisation_id=uuid.uuid4()),
            tenant_ctx=SimpleNamespace(),
            db=None,
        )

    assert exc.value.status_code == 413
