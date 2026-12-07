import json
import logging
import re
import uuid
from datetime import date, datetime, timezone
from typing import Optional
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from svix.webhooks import Webhook, WebhookVerificationError
from ..connections import list_connections
from ..schemas.email import (
    EmailAlertRules,
    EmailDeliveryHealthResponse,
    EmailLogsResponse,
    EmailQuotasResponse,
    EmailSendRequest,
    EmailSendResponse,
)
from ..services.email import (
    EMAIL_LOG_LIMIT,
    UNKNOWN_OUTCOME_NOTE,
    get_email_delivery_health,
    get_provider_quotas,
    query_email_logs,
    record_resend_webhook,
    claim_product_email_dispatch,
    complete_product_email_dispatch,
    finish_product_daily_usage,
    send_email,
)
from ..services.email_alerts import get_email_alert_rules, save_email_alert_rules
from ..mailkeys import EMAIL_PRODUCT_KEYS, verify_product_email_key
from ..rbac import EMAIL_MANAGE, EMAIL_READ, EMAIL_SEND, require_permission

router = APIRouter(prefix="/api/email", tags=["Email"])
product_router = APIRouter(prefix="/api/email", tags=["Email dispatch"])
webhook_router = APIRouter(prefix="/api/email/webhooks", tags=["Email webhooks"])
logger = logging.getLogger("admincore.email.webhook")
MAX_WEBHOOK_BODY_BYTES = 1_000_000
RESEND_EVENT_TYPES = {
    "email.sent", "email.delivered", "email.delivery_delayed", "email.bounced",
    "email.complained", "email.suppressed", "email.failed", "email.opened", "email.clicked",
}


@router.post("/send", response_model=EmailSendResponse, dependencies=[Depends(require_permission(EMAIL_SEND))])
async def dispatch_email(request: EmailSendRequest) -> EmailSendResponse:
    """Fails over on definite rejection or quota thresholds; ambiguous sends stop for manual reconciliation."""
    return await send_email(request)


@product_router.post("/dispatch", response_model=EmailSendResponse)
async def dispatch_product_email(
    payload: EmailSendRequest,
    request: Request,
    x_product_key: str = Header(
        "", alias="X-Product-Key", description="Per-product key stored in Infisical; never expose it to a browser."
    ),
    idempotency_key: str = Header(
        ..., alias="Idempotency-Key", description="64-character HMAC-SHA256 key reused for retries of one logical email."
    ),
) -> EmailSendResponse:
    """Product-to-Admincore send route; each machine key is scoped to one product slug."""
    if not EMAIL_PRODUCT_KEYS:
        raise HTTPException(
            status_code=503,
            detail="EMAIL_PRODUCT_KEYS is missing from Admincore's Infisical path (/AdminCore)",
        )
    if not verify_product_email_key(payload.product, x_product_key):
        raise HTTPException(status_code=401, detail="Invalid product credentials")
    if not re.fullmatch(r"[a-f0-9]{64}", idempotency_key):
        raise HTTPException(status_code=400, detail="Idempotency-Key must be a 64-character lowercase hexadecimal HMAC-SHA256 value")
    request.state.audit_actor_id = f"product:{payload.product}"
    request.state.audit_action = "email.dispatch"
    request.state.audit_resource = f"email:{payload.product}"
    credential = EMAIL_PRODUCT_KEYS[payload.product]
    claim = await claim_product_email_dispatch(
        payload.product,
        idempotency_key,
        payload.model_dump(mode="json"),
        len(payload.to),
        credential.daily_limit,
    )
    if claim.status == "replay" and claim.response_json is not None:
        return EmailSendResponse.model_validate_json(claim.response_json)
    if claim.status == "conflict":
        raise HTTPException(status_code=409, detail="Idempotency-Key was already used with a different email request")
    if claim.status == "in_progress":
        raise HTTPException(status_code=409, detail="This email request is still processing; retry with the same key and payload")
    if claim.status == "limited":
        raise HTTPException(status_code=429, detail="Product daily email recipient limit reached")
    reservation_id = claim.reservation_id
    if not reservation_id:
        raise HTTPException(status_code=503, detail="Could not reserve email dispatch quota")
    # Machine callers use the sender configured on the provider connection. They cannot
    # override its verified address or spoof a different display name.
    request_payload = payload.model_copy(update={
        "sender_email": None,
        "sender_name": "Zolexora Platform",
    })
    try:
        try:
            response = await send_email(request_payload)
        except Exception as exc:
            logging.getLogger("admincore.email").error(
                "Product email dispatch ended without a confirmed result product=%s error_type=%s",
                payload.product, type(exc).__name__,
            )
            response = EmailSendResponse(
                success=False,
                message_id=f"unknown_{uuid.uuid4().hex}",
                provider_used=None,
                account_used="unknown",
                status="unknown",
                attempt_count=0,
                timestamp=datetime.now(timezone.utc).isoformat(),
                detail=UNKNOWN_OUTCOME_NOTE,
            )
        await complete_product_email_dispatch(payload.product, idempotency_key, response)
        return response
    finally:
        try:
            await finish_product_daily_usage(reservation_id, accepted=True)
        except Exception as exc:
            logger.error(
                "Could not finalize product email quota product=%s error_type=%s",
                payload.product, type(exc).__name__,
            )


@router.get("/quotas", response_model=EmailQuotasResponse, dependencies=[Depends(require_permission(EMAIL_READ))])
async def get_quotas() -> EmailQuotasResponse:
    return await get_provider_quotas()


@router.get("/delivery-health", response_model=EmailDeliveryHealthResponse, dependencies=[Depends(require_permission(EMAIL_READ))])
async def get_delivery_health() -> EmailDeliveryHealthResponse:
    """Aggregated delivery outcomes from the Mongo mirror or locally retained logs."""
    return await get_email_delivery_health()


@router.get("/alert-rules", response_model=EmailAlertRules, dependencies=[Depends(require_permission(EMAIL_READ))])
async def get_alert_rules() -> EmailAlertRules:
    return await get_email_alert_rules()


@router.put("/alert-rules", response_model=EmailAlertRules, dependencies=[Depends(require_permission(EMAIL_MANAGE))])
async def update_alert_rules(rules: EmailAlertRules) -> EmailAlertRules:
    return await save_email_alert_rules(rules)


@router.get("/logs", response_model=EmailLogsResponse, dependencies=[Depends(require_permission(EMAIL_READ))])
async def get_logs(
    product: Optional[str] = Query(None, max_length=80),
    provider: Optional[str] = Query(None, max_length=16),
    status: Optional[str] = Query(None, max_length=32),
    search: Optional[str] = Query(None, max_length=100),
    from_date: Optional[date] = Query(None),
    to_date: Optional[date] = Query(None),
    page: int = Query(1, ge=1, le=EMAIL_LOG_LIMIT),
    limit: int = Query(50, ge=1, le=100),
) -> EmailLogsResponse:
    if from_date and to_date and from_date > to_date:
        raise HTTPException(422, "from_date must be on or before to_date")
    return await query_email_logs(
        product=product, provider=provider, status=status, search=search,
        from_date=from_date, to_date=to_date, page=page, limit=limit,
    )


@webhook_router.post("/resend", status_code=200)
async def receive_resend_webhook(request: Request) -> Response:
    """Verifies Resend's Svix signature, then applies an idempotent delivery event."""
    content_length = request.headers.get("content-length", "")
    if content_length.isdigit() and int(content_length) > MAX_WEBHOOK_BODY_BYTES:
        raise HTTPException(status_code=413, detail="Webhook body is too large")
    body_chunks = []
    body_size = 0
    async for chunk in request.stream():
        body_size += len(chunk)
        if body_size > MAX_WEBHOOK_BODY_BYTES:
            raise HTTPException(status_code=413, detail="Webhook body is too large")
        body_chunks.append(chunk)
    raw_body = b"".join(body_chunks)

    svix_headers = {
        "svix-id": request.headers.get("svix-id", ""),
        "svix-timestamp": request.headers.get("svix-timestamp", ""),
        "svix-signature": request.headers.get("svix-signature", ""),
    }
    matched_connections = []
    for connection in await list_connections(provider="resend"):
        secret = connection.config.get("webhook_secret")
        if connection.error or not secret:
            continue
        try:
            Webhook(secret).verify(raw_body, svix_headers)
            matched_connections.append(connection)
        except WebhookVerificationError:
            continue
        except Exception as exc:
            logger.warning(
                "Resend webhook verifier rejected configuration connection_id=%s error_type=%s",
                connection.id, type(exc).__name__,
            )

    if not matched_connections:
        raise HTTPException(status_code=401, detail="Invalid webhook signature")
    try:
        payload = json.loads(raw_body)
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise HTTPException(status_code=400, detail="Invalid webhook payload") from None
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Invalid webhook payload")

    event_type = payload.get("type")
    data = payload.get("data")
    message_id = data.get("email_id") if isinstance(data, dict) else None
    event_id = svix_headers["svix-id"]
    if not isinstance(event_type, str) or event_type not in RESEND_EVENT_TYPES or not isinstance(message_id, str) or not message_id or len(message_id) > 255:
        return Response(status_code=200)

    recipients = data.get("to")
    affected_count = min(50, max(1, len(recipients))) if isinstance(recipients, list) else 1
    bounce = data.get("bounce")
    bounce_reason = None
    if isinstance(bounce, dict):
        reason = bounce.get("subType") or bounce.get("type")
        if isinstance(reason, str) and re.fullmatch(r"[A-Za-z0-9 _.-]{1,120}", reason):
            bounce_reason = reason

    for connection in matched_connections:
        await record_resend_webhook(
            connection.id, event_id, event_type, message_id, affected_count, bounce_reason,
        )
    return Response(status_code=200)
