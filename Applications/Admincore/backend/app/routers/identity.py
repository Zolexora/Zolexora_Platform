"""Business verification, accepted documents, activity groups and permission-catalog approvals (ADR 0004 §6, ADR 0005 §2).

AuthGuard owns this data. These routes forward the platform admin's own bearer token to its
/api/v1/admin/... endpoints, which recheck the admin role. Only listed paths pass.
"""
import re

import httpx
from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import JSONResponse

from .. import auth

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


async def _forward(
    method: str,
    url: str,
    authorization: str,
    *,
    redact_detail: bool = False,
    no_store: bool = False,
    **kwargs,
) -> JSONResponse:
    if not auth.AUTH_SERVICE_URL:
        raise HTTPException(503, "AUTH_SERVICE_URL is not set (Infisical)")
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            res = await client.request(method, url, headers={"Authorization": authorization}, **kwargs)
    except httpx.HTTPError:
        raise HTTPException(503, "Auth service unreachable")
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
        else:
            body = _redact_verification_detail(body)
    else:
        try:
            body = res.json()
        except ValueError:
            body = {"detail": res.text[:300]}
    if res.status_code >= 400 and isinstance(body, dict) and "detail" not in body:
        body = {**body, "detail": body.get("message") or f"Auth service error {res.status_code}"}
    headers = {"Cache-Control": "private, no-store"} if redact_detail or no_store else None
    return JSONResponse(status_code=res.status_code, content=body, headers=headers)


@router.post("/documents/{document_id}/url")
async def document_url(document_id: str, request: Request, authorization: str = Header("")) -> JSONResponse:
    """A 15-minute download link for an uploaded verification document."""
    if not re.fullmatch(r"[A-Za-z0-9-]{8,100}", document_id):
        raise HTTPException(400, "Invalid document id")
    request.state.audit_action = "document_url"
    request.state.audit_resource = f"/api/identity/documents/{document_id}/url"
    return await _forward("POST", f"{auth.AUTH_SERVICE_URL}/api/v1/storage/kyc/signed-url", authorization,
                          no_store=True, json={"document_id": document_id, "expiry_seconds": 900})


@router.api_route("/{path:path}", methods=["GET", "POST", "PUT"], include_in_schema=False)
async def proxy(path: str, request: Request, authorization: str = Header("")) -> JSONResponse:
    if not any(m == request.method and re.fullmatch(p, path) for m, p in ALLOWED):
        raise HTTPException(404, "Not found")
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
        authorization,
        redact_detail=request.method == "GET" and bool(re.fullmatch(rf"verifications/{_UUID}", path)),
        **kwargs,
    )
