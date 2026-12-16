import csv
import datetime
from decimal import Decimal, InvalidOperation
import io
import os
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from sqlalchemy import desc, or_, select

from app.auth.dependencies import OrgContext, require_org_any_permission, require_org_permission
from app.core.storage import MAX_UPLOAD_BYTES, download_document_bytes, upload_document_to_r2
from app.modules.finance.pl.guards import record_financial_audit
from app.modules.finance.toll_statements.models import TollStatement
from app.modules.finance.toll_statements.schemas import TollStatementReconcileResponse, TollStatementResponse
from app.modules.fleet.vehicles.models import Vehicle
from app.modules.integrations.fastag.models import FastagTransaction
from app.modules.operations.access_scope import ensure_vehicle_access, resolve_operational_scope
from app.modules.operations.trips.models import Trip

router = APIRouter(prefix="/api/v1/finance/toll-statements", tags=["Toll Statements"])
ALLOWED_EXTENSIONS = {".pdf", ".csv", ".png", ".jpg", ".jpeg"}


def _parse_toll_timestamp(row: dict[str, str]) -> datetime.datetime:
    raw_iso = (row.get("transacted_at") or "").strip()
    if raw_iso:
        dt = datetime.datetime.fromisoformat(raw_iso.replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=datetime.timezone.utc)
    d_str = (row.get("transaction_date") or "").strip()
    t_str = (row.get("transaction_time") or "00:00:00").strip()
    if not d_str:
        raise ValueError("Missing transaction_date")
    dt = datetime.datetime.fromisoformat(f"{d_str}T{t_str}")
    return dt if dt.tzinfo else dt.replace(tzinfo=datetime.timezone.utc)


async def _reconcile_toll_csv(
    ctx: OrgContext,
    scope,
    statement: TollStatement,
    csv_bytes: bytes,
) -> TollStatementReconcileResponse:
    try:
        text = csv_bytes.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise HTTPException(status_code=400, detail="Toll statement CSV must be UTF-8 encoded") from exc

    rows = [
        {str(k).strip().lower(): (str(v).strip() if v is not None else "") for k, v in r.items() if k}
        for r in csv.DictReader(io.StringIO(text))
    ]
    if not rows:
        statement.reconciliation_status = "REVIEW_REQUIRED"
        return TollStatementReconcileResponse(
            statement_id=statement.id,
            reconciliation_status=statement.reconciliation_status,
            total_rows=0,
            matched_rows=0,
            synced_rows=0,
            unmatched_rows=0,
            duplicate_rows=0,
            errors=["CSV statement contains no data rows"],
        )

    matched_rows = 0
    synced_rows = 0
    unmatched_rows = 0
    duplicate_rows = 0
    errors: list[str] = []

    for idx, row in enumerate(rows, start=2):
        txn_ref = (row.get("transaction_id") or row.get("transaction_ref") or "").strip()
        raw_amount = (row.get("amount") or "").strip()
        plaza = (row.get("toll_plaza") or row.get("plaza_name") or "").strip()
        reg = (row.get("vehicle_registration") or row.get("registration_number") or "").strip().upper()
        tag_id = (row.get("tag_id") or row.get("fastag_id") or "").strip()

        if not txn_ref or not raw_amount or not (reg or tag_id):
            unmatched_rows += 1
            errors.append(f"Row {idx}: Missing transaction_id, vehicle_registration/tag_id, or amount")
            continue
        try:
            amount = Decimal(raw_amount)
            tx_time = _parse_toll_timestamp(row)
        except (InvalidOperation, ValueError) as exc:
            unmatched_rows += 1
            errors.append(f"Row {idx}: {exc}")
            continue

        conds = []
        if tag_id:
            conds.append(Vehicle.fastag_id == tag_id)
        if reg:
            conds.append(Vehicle.registration_number == reg)
        vehicle = (
            await ctx.db.execute(
                select(Vehicle).where(Vehicle.organisation_id == ctx.organisation_id, or_(*conds))
            )
        ).scalars().first()
        if vehicle is None:
            unmatched_rows += 1
            errors.append(f"Row {idx}: Vehicle '{reg or tag_id}' not found")
            continue
        if scope.is_ou_restricted:
            try:
                await ensure_vehicle_access(ctx, ctx.db, vehicle, scope=scope)
            except HTTPException:
                unmatched_rows += 1
                errors.append(f"Row {idx}: Vehicle '{reg or tag_id}' outside your Operating Unit scope")
                continue

        matched_trip = (
            await ctx.db.execute(
                select(Trip)
                .where(
                    Trip.organisation_id == ctx.organisation_id,
                    Trip.vehicle_id == vehicle.id,
                    Trip.start_timestamp <= tx_time,
                    or_(Trip.end_timestamp.is_(None), Trip.end_timestamp >= tx_time),
                )
                .order_by(desc(Trip.start_timestamp))
                .limit(1)
            )
        ).scalars().first()

        existing = (
            await ctx.db.execute(
                select(FastagTransaction).where(
                    FastagTransaction.organisation_id == ctx.organisation_id,
                    FastagTransaction.transaction_ref == txn_ref,
                )
            )
        ).scalars().first()
        if existing:
            if matched_trip and existing.trip_id is None:
                existing.trip_id = matched_trip.id
            if existing.trip_id is not None:
                existing.reconciled = True
                matched_rows += 1
            else:
                unmatched_rows += 1
                errors.append(f"Row {idx}: No overlapping trip for {reg or tag_id} at {tx_time.isoformat()}")
            if existing.duplicate_flag:
                duplicate_rows += 1
            continue

        dup = (
            await ctx.db.execute(
                select(FastagTransaction.id).where(
                    FastagTransaction.organisation_id == ctx.organisation_id,
                    FastagTransaction.vehicle_id == vehicle.id,
                    FastagTransaction.plaza_name == (plaza or "Unknown Plaza"),
                    FastagTransaction.transacted_at >= tx_time - datetime.timedelta(minutes=15),
                    FastagTransaction.transacted_at <= tx_time + datetime.timedelta(minutes=15),
                ).limit(1)
            )
        ).scalar_one_or_none()
        is_dup = dup is not None
        if is_dup:
            duplicate_rows += 1

        tx = FastagTransaction(
            organisation_id=ctx.organisation_id,
            vehicle_id=vehicle.id,
            trip_id=matched_trip.id if matched_trip else None,
            transaction_ref=txn_ref[:128],
            plaza_name=(plaza or "Unknown Plaza")[:256],
            amount=amount,
            transacted_at=tx_time,
            duplicate_flag=is_dup,
            reconciled=bool(matched_trip and not is_dup),
            raw_payload={"source": "toll_statement", "statement_id": str(statement.id), **row},
        )
        ctx.db.add(tx)
        synced_rows += 1
        if matched_trip:
            matched_rows += 1
        else:
            unmatched_rows += 1
            errors.append(f"Row {idx}: No overlapping trip found for {reg or tag_id} at {tx_time.isoformat()}")

    statement.reconciliation_status = (
        "LINKED" if len(rows) > 0 and unmatched_rows == 0 and duplicate_rows == 0 else "REVIEW_REQUIRED"
    )
    record_financial_audit(
        ctx.db,
        ctx.organisation_id,
        entity_type="toll_statement",
        entity_id=statement.id,
        action="RECONCILED",
        actor_id=ctx.user_id,
        new_values={
            "reconciliation_status": statement.reconciliation_status,
            "total_rows": len(rows),
            "matched_rows": matched_rows,
            "unmatched_rows": unmatched_rows,
            "duplicate_rows": duplicate_rows,
        },
    )
    return TollStatementReconcileResponse(
        statement_id=statement.id,
        reconciliation_status=statement.reconciliation_status,
        total_rows=len(rows),
        matched_rows=matched_rows,
        synced_rows=synced_rows,
        unmatched_rows=unmatched_rows,
        duplicate_rows=duplicate_rows,
        errors=errors[:15],
    )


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
    ext = os.path.splitext(file_name)[1].lower()
    if ext not in ALLOWED_EXTENSIONS:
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
    await ctx.db.flush()
    record_financial_audit(
        ctx.db,
        ctx.organisation_id,
        entity_type="toll_statement",
        entity_id=statement.id,
        action="UPLOADED",
        actor_id=ctx.user_id,
        new_values={"file_name": file_name, "file_size_bytes": len(content)},
    )
    if ext == ".csv":
        await _reconcile_toll_csv(ctx, scope, statement, content)
    await ctx.db.commit()
    await ctx.db.refresh(statement)
    return statement


@router.post("/{statement_id}/reconcile", response_model=TollStatementReconcileResponse)
async def reconcile_toll_statement(
    statement_id: uuid.UUID,
    file: Optional[UploadFile] = File(None),
    ctx: OrgContext = Depends(require_org_permission("finance.toll_statements.upload")),
):
    """Reconcile an uploaded CSV toll statement against Vehicles, Trips, and FASTag transactions."""
    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_persona_scoped or (scope.is_ou_restricted and not scope.operating_unit_ids):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You must be assigned to an Operating Unit before reconciling toll statements.",
        )
    statement = (
        await ctx.db.execute(
            select(TollStatement)
            .where(
                TollStatement.id == statement_id,
                TollStatement.organisation_id == ctx.organisation_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if not statement:
        raise HTTPException(status_code=404, detail="Toll statement not found")

    if file is not None:
        csv_bytes = await file.read(MAX_UPLOAD_BYTES + 1)
        if not csv_bytes:
            raise HTTPException(status_code=400, detail="Toll statement CSV file is empty")
        if len(csv_bytes) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="Toll statement exceeds the 10 MB limit")
    else:
        if not statement.file_name.lower().endswith(".csv") and "csv" not in (statement.content_type or "").lower():
            raise HTTPException(status_code=400, detail="Automatic reconciliation requires a CSV toll statement")
        csv_bytes = await download_document_bytes(statement.file_url)
        if not csv_bytes:
            raise HTTPException(
                status_code=422,
                detail="Stored statement file could not be retrieved; re-upload the CSV file to reconcile.",
            )

    result = await _reconcile_toll_csv(ctx, scope, statement, csv_bytes)
    await ctx.db.commit()
    return result
