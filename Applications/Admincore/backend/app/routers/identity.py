"""Business verification, accepted documents, activity groups and permission-catalog approvals (ADR 0004 §6, ADR 0005 §2).

AuthGuard owns this data. These routes forward the platform admin's own bearer token to its
/api/v1/admin/... endpoints, which recheck the admin role. Only listed paths pass.
"""
import os
import re
from datetime import datetime
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse

from .. import auth
from ..rbac import (
    CATALOG_MANAGE,
    CATALOG_READ,
    IDENTITY_CONFIGURE,
    IDENTITY_DOCUMENTS,
    IDENTITY_READ,
    IDENTITY_REVIEW,
    IDENTITY_SETTINGS_READ,
    assert_permission,
)

router = APIRouter(prefix="/api/identity", tags=["Identity"])

_UUID = r"[0-9a-fA-F-]{36}"
_KEY = r"[a-z0-9_]{2,40}"
_SENSITIVE_KEYS = {
    "accountno", "accountnumber", "aadhaar", "aadhaarnumber", "aadhar", "aadharnumber",
    "bankaccountno", "bankaccountnumber", "cardnumber", "cardpan", "creditcardnumber",
    "gstin", "iban", "identitynumber", "ifsc", "number", "pan", "pannumber", "panno",
    "routingnumber", "sortcode", "swift", "swiftcode", "taxid", "taxidnumber", "taxnumber",
    "upiid", "vpa",
}
_SENSITIVE_KEY_SUFFIXES = (
    "accountno", "accountnumber", "aadhaar", "aadhaarnumber", "aadhar", "aadharnumber",
    "cardnumber", "cardpan", "creditcardnumber", "gstin", "iban", "identitynumber", "ifsc",
    "nationalid", "passportnumber", "pannumber", "panno", "pan", "socialsecuritynumber",
    "routingnumber", "sortcode", "ssn", "swift", "swiftcode", "taxid", "taxidnumber",
    "taxnumber", "upiid", "voterid", "vpa", "drivinglicensenumber",
)
ALLOWED = [
    ("GET", rf"verifications"),
    ("GET", rf"verifications/{_UUID}"),
    ("POST", rf"verifications/{_UUID}/decision"),
    ("GET", r"verification-document-types"),
    ("PUT", rf"verification-document-types/{_KEY}"),
    ("GET", r"activity-groups"),
    ("PUT", rf"activity-groups/{_KEY}"),
    ("GET", r"catalog/versions"),
    ("POST", rf"catalog/versions/{_UUID}/(approve|reject|rollback)"),
]
_QUERY_KEYS = {"status", "check", "product"}
_QUEUE_FIELDS = (
    "id", "check_type", "status", "provider", "method", "value_last4",
    "registered_name", "reason", "updated_at", "zolexora_org_id", "org_name",
    "business_kind", "user_zolexora_id", "user_name",
)


# AuthGuard's admin detail includes decrypted IDs; keep them out of Admincore browser responses.
def _masked(value: object) -> object:
    if isinstance(value, str):
        value = value.strip()
        return f"••••{value[-4:]}" if len(value) > 4 else ("••••" if value else value)
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        text = str(value)
        return f"••••{text[-4:]}" if len(text) > 4 else "••••"
    return _redact_sensitive(value)


def _redact_sensitive(value: object) -> object:
    if isinstance(value, list):
        return [_redact_sensitive(item) for item in value]
    if isinstance(value, dict):
        redacted = {}
        for key, item in value.items():
            normalized = re.sub(r"[^a-z0-9]", "", str(key).lower())
            if normalized.endswith("last4") or normalized == "panholdertype":
                redacted[key] = item
            elif normalized in _SENSITIVE_KEYS or normalized.endswith(_SENSITIVE_KEY_SUFFIXES):
                redacted[key] = _masked(item)
            else:
                redacted[key] = _redact_sensitive(item)
        return redacted
    return value


def _redact_verification_detail(body: object) -> object:
    redacted = _redact_sensitive(body)
    if isinstance(body, dict) and isinstance(redacted, dict) and "value" in body:
        redacted["value"] = _masked(body["value"])
    return redacted


def _signed_document_response(body: object, environment: str) -> dict | None:
    """Project and validate the short-lived storage URL before it reaches browser navigation."""
    if not isinstance(body, dict):
        return None
    signed_url = body.get("signed_url")
    expires_at = body.get("expires_at")
    expires_in_seconds = body.get("expires_in_seconds")
    if not isinstance(signed_url, str) or not isinstance(expires_at, str):
        return None
    if (
        not isinstance(expires_in_seconds, int)
        or isinstance(expires_in_seconds, bool)
        or not 60 <= expires_in_seconds <= 900
    ):
        return None
    try:
        parsed = urlsplit(signed_url)
        parsed.port
        hostname = (parsed.hostname or "").lower()
        expiry = datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
    except ValueError:
        return None
    loopback = hostname in {"localhost", "127.0.0.1", "::1"}
    if (
        not hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.fragment
        or not (parsed.scheme == "https" or (environment == "dev" and parsed.scheme == "http" and loopback))
        or expiry.tzinfo is None
    ):
        return None
    return {
        "signed_url": signed_url,
        "expires_at": expires_at,
        "expires_in_seconds": expires_in_seconds,
    }


async def _forward(
    method: str,
    url: str,
    authorization: str,
    *,
    queue: bool = False,
    redact_detail: bool = False,
    signed_document: bool = False,
    no_store: bool = False,
    **kwargs,
) -> JSONResponse:
    if not auth.AUTH_SERVICE_URL:
        raise HTTPException(503, "AUTH_SERVICE_URL is not set (Infisical)")
    try:
        async with httpx.AsyncClient(timeout=20.0, follow_redirects=False) as client:
            res = await client.request(method, url, headers={"Authorization": authorization}, **kwargs)
    except httpx.HTTPError:
        raise HTTPException(503, "Auth service unreachable")
    status_code = res.status_code
    if redact_detail:
        # This upstream response contains decrypted identity and payout data.
        # Never pass through unstructured text or error payloads that bypass the
        # field-based redactor.
        try:
            body = res.json()
        except ValueError:
            body = None
        if res.status_code >= 400 or not isinstance(body, dict):
            body = {"detail": f"Auth service error {res.status_code}"}
            if res.status_code < 400:
                status_code = 502
        else:
            body = _redact_verification_detail(body)
    elif queue:
        try:
            body = res.json()
        except ValueError:
            body = None
        if res.status_code >= 400:
            body = {"detail": f"Auth service returned an error (HTTP {res.status_code})"}
        elif (
            not isinstance(body, dict)
            or body.get("success") is not True
            or not isinstance(body.get("verifications"), list)
            or any(not isinstance(item, dict) for item in body["verifications"])
        ):
            return JSONResponse(
                status_code=502,
                content={"detail": "Auth service returned an invalid verification queue"},
                headers={"Cache-Control": "private, no-store"},
            )
        else:
            body = {
                "success": True,
                "verifications": [
                    {key: item[key] for key in _QUEUE_FIELDS if key in item}
                    for item in body["verifications"]
                ],
            }
    else:
        try:
            body = res.json()
        except ValueError:
            body = None
        if res.status_code >= 400:
            body = {"detail": f"Auth service returned an error (HTTP {res.status_code})"}
        elif signed_document:
            body = _signed_document_response(body, os.environ["INFISICAL_ENV"])
            if body is None:
                body = {"detail": "Auth service returned an invalid document link"}
                status_code = 502
        elif not isinstance(body, dict):
            body = {"detail": "Auth service returned an invalid response"}
            status_code = 502
    headers = {"Cache-Control": "private, no-store"} if queue or redact_detail or no_store else None
    return JSONResponse(status_code=status_code, content=body, headers=headers)


@router.post("/documents/{document_id}/url")
async def document_url(
    document_id: str,
    request: Request,
    authorization: str = Header(""),
    admin: dict = Depends(auth.require_platform_admin),
) -> JSONResponse:
    """A 15-minute download link for an uploaded verification document."""
    assert_permission(admin, IDENTITY_DOCUMENTS)
    if not re.fullmatch(r"[A-Za-z0-9-]{8,100}", document_id):
        raise HTTPException(400, "Invalid document id")
    request.state.audit_action = "document_url"
    request.state.audit_resource = f"/api/identity/documents/{document_id}/url"
    return await _forward("POST", f"{auth.AUTH_SERVICE_URL}/api/v1/storage/kyc/signed-url",
                          auth.caller_authorization(request, authorization),
                          signed_document=True, no_store=True,
                          json={"document_id": document_id, "expiry_seconds": 900})


def _required_permission(method: str, path: str) -> str | None:
    if method == "GET":
        if path == "verifications" or re.fullmatch(rf"verifications/{_UUID}", path):
            return IDENTITY_READ
        if path in {"verification-document-types", "activity-groups"}:
            return IDENTITY_SETTINGS_READ
        if path == "catalog/versions":
            return CATALOG_READ
    elif method == "POST":
        if re.fullmatch(rf"verifications/{_UUID}/decision", path):
            return IDENTITY_REVIEW
        if re.fullmatch(rf"catalog/versions/{_UUID}/(approve|reject|rollback)", path):
            return CATALOG_MANAGE
    elif method == "PUT":
        if re.fullmatch(rf"verification-document-types/{_KEY}", path) or re.fullmatch(rf"activity-groups/{_KEY}", path):
            return IDENTITY_CONFIGURE
    return None


@router.api_route("/{path:path}", methods=["GET", "POST", "PUT"], include_in_schema=False)
async def proxy(
    path: str,
    request: Request,
    authorization: str = Header(""),
    admin: dict = Depends(auth.require_platform_admin),
) -> JSONResponse:
    if not any(m == request.method and re.fullmatch(p, path) for m, p in ALLOWED):
        raise HTTPException(404, "Not found")
    permission = _required_permission(request.method, path)
    if permission is None:
        raise HTTPException(404, "Not found")
    assert_permission(admin, permission)
    request.state.audit_resource = f"/api/identity/{path}"
    if request.method == "GET" and path == "verifications":
        request.state.audit_action = "verify.queue"
        request.state.audit_sensitive_read = True
    elif request.method == "GET" and re.fullmatch(rf"verifications/{_UUID}", path):
        request.state.audit_action = "verify.detail"
        request.state.audit_sensitive_read = True
    params = {k: v for k, v in request.query_params.items() if k in _QUERY_KEYS}
    kwargs: dict = {"params": params}
    if request.method != "GET":
        try:
            payload = (await request.json()) if await request.body() else {}
        except ValueError:
            raise HTTPException(400, "Body must be JSON")
        kwargs["json"] = payload

        verification = re.fullmatch(rf"verifications/{_UUID}/decision", path)
        if request.method == "POST" and verification and isinstance(payload, dict):
            request.state.audit_action = {
                "verified": "approve",
                "rejected": "reject",
                "needs_revision": "revision",
            }.get(payload.get("status"), "decision")
        else:
            catalog_action = re.fullmatch(rf"catalog/versions/{_UUID}/(approve|reject|rollback)", path)
            if request.method == "POST" and catalog_action:
                request.state.audit_action = f"catalog_{catalog_action.group(1)}"
    return await _forward(
        request.method,
        f"{auth.AUTH_SERVICE_URL}/api/v1/admin/{path}",
        auth.caller_authorization(request, authorization),
        redact_detail=request.method == "GET" and bool(re.fullmatch(rf"verifications/{_UUID}", path)),
        queue=request.method == "GET" and path == "verifications",
        **kwargs,
    )
