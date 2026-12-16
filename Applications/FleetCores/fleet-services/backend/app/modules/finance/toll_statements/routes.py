import os

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from sqlalchemy import select

from app.auth.dependencies import OrgContext, require_org_permission, require_org_any_permission
from app.core.storage import MAX_UPLOAD_BYTES, upload_document_to_r2
from app.modules.finance.toll_statements.models import TollStatement
from app.modules.finance.toll_statements.schemas import TollStatementResponse
from app.modules.operations.access_scope import resolve_operational_scope

router = APIRouter(prefix="/api/v1/finance/toll-statements", tags=["Toll Statements"])
ALLOWED_EXTENSIONS = {".pdf", ".csv", ".png", ".jpg", ".jpeg"}


@router.get("", response_model=list[TollStatementResponse])
async def list_toll_statements(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    ctx: OrgContext = Depends(require_org_any_permission(
        "finance.toll_statements.view", "finance.toll_statements.upload"
    )),
):
    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_persona_scoped:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Toll statements are restricted to internal staff")
    if scope.is_ou_restricted and not scope.operating_unit_ids:
        return []
    rows = (await ctx.db.execute(
        select(TollStatement)
        .where(TollStatement.organisation_id == ctx.organisation_id)
        .order_by(TollStatement.uploaded_at.desc(), TollStatement.id.desc())
        .offset(skip)
        .limit(limit)
    )).scalars().all()
    return rows


@router.post("", response_model=TollStatementResponse, status_code=201)
async def upload_toll_statement(
    file: UploadFile = File(...),
    ctx: OrgContext = Depends(require_org_permission("finance.toll_statements.upload")),
):
    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_persona_scoped or (scope.is_ou_restricted and not scope.operating_unit_ids):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You must be assigned to an Operating Unit before uploading toll statements.",
        )
    file_name = os.path.basename(file.filename or "toll-statement")
    if os.path.splitext(file_name)[1].lower() not in ALLOWED_EXTENSIONS:
        raise HTTPException(status_code=415, detail="Upload a PDF, CSV, PNG, or JPEG statement")
    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if not content:
        raise HTTPException(status_code=400, detail="Toll statement file is empty")
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Toll statement exceeds the 10 MB limit")

    file_url = await upload_document_to_r2(
        content,
        file_name,
        file.content_type or "application/octet-stream",
        folder=f"fleetcores/{ctx.organisation_id}/toll-statements",
    )
    statement = TollStatement(
        organisation_id=ctx.organisation_id,
        file_name=file_name,
        content_type=file.content_type or "application/octet-stream",
        file_url=file_url,
        file_size_bytes=len(content),
        uploaded_by_user_id=ctx.user_id,
        reconciliation_status="PENDING",
    )
    ctx.db.add(statement)
    await ctx.db.commit()
    await ctx.db.refresh(statement)
    return statement
