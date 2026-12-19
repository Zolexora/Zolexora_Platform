import asyncio
import logging
import time
import uuid
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect, status
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import (
    CurrentUserContext,
    build_authenticated_user,
    identity_from_token,
    require_permission,
    resolve_membership,
)
from app.core.websocket import ws_manager
from app.db.session import AsyncSessionLocal, get_db
from app.modules.operations.access_scope import duty_scope_clause, resolve_operational_scope
from app.modules.operations.duties.models import Duty, DutyStatus
from app.modules.operations.duties.service import apply_duty_search_filter, enrich_duties

logger = logging.getLogger("zolexora.dispatch")
router = APIRouter(tags=["Dispatch"])
_OPS_SOCKET_PERMISSIONS = (
    "operations.dispatch.view",
    "operations.tracking.view",
    "operations.duties.view",
    "operations.bookings.view",
)


async def _validate_ops_socket(token: str, org_id: uuid.UUID) -> bool:
    """Revalidate the session, membership, permissions, and event detail scope."""
    identity = await identity_from_token(token)
    async with AsyncSessionLocal() as db, db.begin():
        row = await resolve_membership(db, identity, org_id)
        if not row or row["organisation_id"] != org_id:
            raise ValueError("not a member of this organisation")
        auth_user = await build_authenticated_user(db, identity, row)
        if not any(auth_user.has_permission(perm) for perm in _OPS_SOCKET_PERMISSIONS):
            raise ValueError("insufficient permissions for operations channel")
        scope = await resolve_operational_scope(auth_user, db)
        has_org_wide_live_access = (
            auth_user.has_permission("operations.dispatch.view")
            or auth_user.has_permission("operations.tracking.view")
        )
        has_unrestricted_scope = scope.is_unrestricted or (
            not scope.is_ou_restricted
            and scope.driver_id is None
            and scope.vendor_id is None
            and scope.client_id is None
        )
        return has_org_wide_live_access and has_unrestricted_scope


@router.get("/api/v1/dispatch/board")
async def get_dispatch_board(
    search: Optional[str] = Query(None, max_length=100),
    stage: Optional[str] = Query(None, max_length=32),
    skip: int = Query(0, ge=0),
    limit: int = Query(200, ge=1, le=500),
    ctx: CurrentUserContext = Depends(require_permission("operations.dispatch.view")),
    db: AsyncSession = Depends(get_db),
):
    """
    Returns live duties grouped into the operational dispatch lanes:
    ALLOCATED, DISPATCHED, STARTED, ARRIVED_PICKUP, IN_TRANSIT, ARRIVED_DROP, DUTY_COMPLETED
    """
    base_filters = [
        Duty.organisation_id == ctx.organisation_id,
        Duty.status != DutyStatus.CANCELLED,
    ]
    scope = await resolve_operational_scope(ctx, db)
    scope_clause = duty_scope_clause(scope, ctx.organisation_id)
    if scope_clause is not None:
        base_filters.append(scope_clause)

    count_stmt = apply_duty_search_filter(
        select(func.count(Duty.id)).where(*base_filters), ctx.organisation_id, search
    )
    total_active = (await db.execute(count_stmt)).scalar_one()
    grouped_statuses = (await db.execute(
        select(Duty.status, func.count(Duty.id))
        .where(*base_filters)
        .group_by(Duty.status)
    )).all()
    status_counts = {duty_status.value: count for duty_status, count in grouped_statuses}

    page_filters = list(base_filters)
    if stage == "ALLOCATED":
        page_filters.append(Duty.status.in_(
            [DutyStatus.ASSIGNED, DutyStatus.ACCEPTED, DutyStatus.DRIVER_ACCEPTANCE_PENDING]
        ))
    elif stage:
        try:
            page_filters.append(Duty.status == DutyStatus(stage))
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="Unknown dispatch stage") from exc
    filtered_total_stmt = apply_duty_search_filter(
        select(func.count(Duty.id)).where(*page_filters), ctx.organisation_id, search
    )
    filtered_total = (await db.execute(filtered_total_stmt)).scalar_one()

    stmt = apply_duty_search_filter(
        select(Duty).where(*page_filters), ctx.organisation_id, search
    )
    stmt = stmt.order_by(desc(Duty.scheduled_start_time), desc(Duty.id)).offset(skip).limit(limit)
    res = await db.execute(stmt)
    all_duties = await enrich_duties(db, list(res.scalars().all()))

    board = {
        "ALLOCATED": [],
        "DISPATCHED": [],
        "STARTED": [],
        "ARRIVED_PICKUP": [],
        "IN_TRANSIT": [],
        "ARRIVED_DROP": [],
        "DUTY_COMPLETED": [],
    }

    # Assigned / accepted duties are not yet dispatched: show them in the ALLOCATED lane
    allocated = {DutyStatus.ASSIGNED, DutyStatus.ACCEPTED, DutyStatus.DRIVER_ACCEPTANCE_PENDING}
    for d in all_duties:
        lane = "ALLOCATED" if d.status in allocated else d.status.value
        if lane in board:
            board[lane].append(d)

    return {
        "organisation_id": ctx.organisation_id,
        "total_active": total_active,
        "filtered_total": filtered_total,
        "page_count": len(all_duties),
        "status_counts": status_counts,
        "lanes": board,
    }


@router.websocket("/ws/ops/{org_id}")
async def websocket_ops_endpoint(websocket: WebSocket, org_id: uuid.UUID):
    """
    Real-time operations channel. The client's first message must be
    {"type": "auth", "token": "<session token>"} within 5 seconds (tokens never go in URLs,
    which end up in proxy logs). The caller must be an active member of org_id with ops view access.
    """
    await websocket.accept()
    token: Optional[str] = None
    try:
        msg = await asyncio.wait_for(websocket.receive_json(), timeout=5)
        token = msg.get("token") if isinstance(msg, dict) and msg.get("type") == "auth" else None
        if not token:
            raise ValueError("first message must be an auth message")
        is_privileged_ops = await _validate_ops_socket(token, org_id)
    except Exception as e:
        logger.warning(f"WebSocket auth rejected: {e}")
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    await websocket.send_json({"type": "auth_ok"})

    await ws_manager.connect(websocket, org_id, privileged_ops=is_privileged_ops)
    last_revalidated = time.monotonic()
    try:
        while True:
            # Revalidation runs on a server timer too, so a client cannot keep an
            # authorized socket alive indefinitely by stopping its heartbeat.
            try:
                data = await asyncio.wait_for(websocket.receive_text(), timeout=60.0)
            except asyncio.TimeoutError:
                data = None
            now = time.monotonic()
            if token and now - last_revalidated >= 60.0:
                last_revalidated = now
                try:
                    refreshed_privilege = await _validate_ops_socket(token, org_id)
                    ws_manager.set_privileged(websocket, refreshed_privilege)
                except Exception:
                    await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
                    ws_manager.disconnect(websocket, org_id)
                    break
            if data == "ping":
                await websocket.send_text("pong")
    except WebSocketDisconnect:
        ws_manager.disconnect(websocket, org_id)
    except Exception as e:
        logger.warning(f"WebSocket error: {e}")
        ws_manager.disconnect(websocket, org_id)
