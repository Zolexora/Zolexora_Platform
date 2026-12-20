"""Admincore access via the Zolexora auth service's platform-admin role.

Every protected route forwards the caller's bearer token (from the Authorization
header or the HttpOnly admincore_session cookie) to the auth service's
/api/v1/auth/me, which checks the signature, expiry and revocation. Only tokens
with is_platform_admin=true are let through.
"""
import os
from urllib.parse import urlsplit

import httpx
from fastapi import Header, HTTPException, Request

SESSION_COOKIE_NAME = "admincore_session"
SESSION_MAX_AGE_SECONDS = 3600
_MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def local_auth_url(url: str, in_docker: bool, environment: str) -> str:
    """One Infisical value works with and without Docker: a local auth service is
    host.docker.internal from our Docker image (ADMINCORE_IN_DOCKER=1) and localhost otherwise."""
    if environment not in {"dev", "staging", "prod"}:
        raise ValueError("INFISICAL_ENV is missing or invalid; select dev, staging, or prod")
    try:
        parsed = urlsplit(url.strip())
        port = parsed.port
    except ValueError:
        raise ValueError("AUTH_SERVICE_URL is invalid") from None

    host = (parsed.hostname or "").lower()
    loopback = {"localhost", "127.0.0.1", "::1", "host.docker.internal"}
    if (
        not host
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
        or parsed.path not in {"", "/"}
        or not (parsed.scheme == "https" or (environment == "dev" and parsed.scheme == "http" and host in loopback))
    ):
        raise ValueError("AUTH_SERVICE_URL must use HTTPS (HTTP loopback is allowed only in Infisical dev)")

    if parsed.scheme == "http":
        if in_docker and host in {"localhost", "127.0.0.1", "::1"}:
            host = "host.docker.internal"
        elif not in_docker and host == "host.docker.internal":
            host = "localhost"

    authority = f"[{host}]" if ":" in host else host
    if port is not None:
        authority += f":{port}"
    return f"{parsed.scheme}://{authority}"


_AUTH_SERVICE_URL = os.environ.get("AUTH_SERVICE_URL")
if not _AUTH_SERVICE_URL:
    raise RuntimeError("AUTH_SERVICE_URL is not set in Infisical for Admincore")
INFISICAL_ENV = os.environ.get("INFISICAL_ENV", "").strip()
if INFISICAL_ENV not in {"dev", "staging", "prod"}:
    raise RuntimeError("INFISICAL_ENV is missing or invalid; select dev, staging, or prod")
AUTH_SERVICE_URL = local_auth_url(_AUTH_SERVICE_URL, os.environ.get("ADMINCORE_IN_DOCKER") == "1", INFISICAL_ENV)


def allowed_cors_origins() -> set[str]:
    return {o.strip().rstrip("/") for o in os.environ.get("CORS_ORIGINS", "").split(",") if o.strip()}


def verify_same_origin(request: Request) -> None:
    """Reject cross-origin cookie-authenticated mutations and session changes (CSRF protection)."""
    raw_origin = request.headers.get("origin", "").strip()
    if not raw_origin:
        raise HTTPException(403, "Missing request origin")
    try:
        parsed = urlsplit(raw_origin)
        parsed.port
    except ValueError:
        raise HTTPException(403, "Invalid request origin") from None
    if (
        not parsed.scheme
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in {"", "/"}
        or parsed.query
        or parsed.fragment
    ):
        raise HTTPException(403, "Invalid request origin")

    normalized_origin = f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"
    if normalized_origin in {o.lower() for o in allowed_cors_origins()}:
        return

    forwarded_host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc).split(",")[0].strip().lower()
    if parsed.netloc.lower() != forwarded_host:
        raise HTTPException(403, "Invalid request origin")

    if INFISICAL_ENV != "dev":
        if parsed.scheme.lower() != "https":
            raise HTTPException(403, "HTTPS origin is required")
    else:
        proto = (request.headers.get("x-forwarded-proto") or request.url.scheme).split(",")[0].strip().lower()
        if parsed.scheme.lower() != proto:
            raise HTTPException(403, "Invalid request origin")


def caller_authorization(request: Request, authorization: str = "") -> str:
    """Return the verified Authorization header for upstream AuthGuard calls."""
    return getattr(request.state, "auth_header", authorization)


async def verify_platform_admin_token(bearer_header: str) -> dict:
    """Validate a Bearer header with AuthGuard and require is_platform_admin=true."""
    if not AUTH_SERVICE_URL:
        raise HTTPException(503, "AUTH_SERVICE_URL is not set (Infisical)")
    try:
        async with httpx.AsyncClient(timeout=5.0, follow_redirects=False) as client:
            res = await client.get(f"{AUTH_SERVICE_URL}/api/v1/auth/me", headers={"Authorization": bearer_header})
    except httpx.HTTPError:
        raise HTTPException(503, "Auth service unreachable")
    if res.status_code == 401:
        raise HTTPException(401, "Invalid or expired session")
    if res.status_code == 403:
        raise HTTPException(403, "Admincore access is not permitted")
    if res.status_code >= 500 or res.status_code == 429:
        raise HTTPException(503, "Auth service temporarily unavailable")
    if res.status_code != 200:
        raise HTTPException(502, "Auth service returned an unexpected session status")
    try:
        payload = res.json()
    except ValueError:
        raise HTTPException(502, "Auth service returned an invalid session response") from None
    if not isinstance(payload, dict) or not isinstance(payload.get("user"), dict):
        raise HTTPException(502, "Auth service returned an invalid session response")
    user = payload["user"]
    if user.get("is_platform_admin") is not True:
        raise HTTPException(403, "Admincore access requires platform administrator privileges.")
    return user


async def require_platform_admin(request: Request, authorization: str = Header("")) -> dict:
    if authorization.startswith("Bearer "):
        auth_header = authorization
    else:
        cookie_token = request.cookies.get(SESSION_COOKIE_NAME, "").strip()
        if not cookie_token:
            raise HTTPException(401, "Missing administrator session")
        if request.method in _MUTATING_METHODS:
            verify_same_origin(request)
        auth_header = f"Bearer {cookie_token}"

    user = await verify_platform_admin_token(auth_header)
    request.state.platform_admin = user
    request.state.auth_header = auth_header
    return user
