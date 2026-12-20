from unittest.mock import MagicMock, patch
import httpx
import pytest
from fastapi.testclient import TestClient
from app import auth
from app.main import app
from app.rbac import ADMINCORE_PERMISSIONS


def me_response(status: int, user: dict | None = None):
    resp = MagicMock()
    resp.status_code = status
    resp.json.return_value = {"user": user, "authenticated": status == 200}
    return resp


@pytest.fixture
def raw_client(monkeypatch):
    """TestClient with the real auth dependency."""
    monkeypatch.setattr(auth, "AUTH_SERVICE_URL", "https://auth.test")
    with TestClient(app) as c:
        yield c


def test_liveness_needs_no_token(raw_client):
    assert raw_client.get("/api/health").status_code == 200


@pytest.mark.parametrize("path", ["/api/accounts", "/api/health/databases", "/api/telemetry/fleet", "/api/email/logs"])
def test_protected_routes_reject_missing_token(raw_client, path):
    assert raw_client.get(path).status_code == 401


def test_send_and_presign_reject_missing_token(raw_client):
    assert raw_client.post("/api/email/send", json={"product": "x", "to": ["a@b.c"], "subject": "s"}).status_code == 401
    assert raw_client.post("/api/storage/presigned-url", json={"product": "x", "file_key": "k"}).status_code == 401


def test_invalid_token_is_401(raw_client):
    with patch("app.auth.httpx.AsyncClient.get", return_value=me_response(401)) as get:
        r = raw_client.get("/api/accounts", headers={"Authorization": "Bearer bad"})
    assert r.status_code == 401
    assert get.call_args.kwargs["headers"] == {"Authorization": "Bearer bad"}


def test_non_admin_token_is_403(raw_client):
    with patch("app.auth.httpx.AsyncClient.get", return_value=me_response(200, {"uid": "u1", "is_platform_admin": False})):
        r = raw_client.get("/api/accounts", headers={"Authorization": "Bearer user"})
    assert r.status_code == 403


def test_platform_admin_token_is_allowed(raw_client):
    with patch("app.auth.httpx.AsyncClient.get", return_value=me_response(200, {
        "uid": "a1", "role": "superadmin", "permissions": ["*"],
        "admincore_permissions": sorted(ADMINCORE_PERMISSIONS),
        "is_platform_admin": True,
    })) as get:
        r = raw_client.get("/api/accounts", headers={"Authorization": "Bearer admin"})
    assert r.status_code == 200
    assert get.call_args.args[0] == "https://auth.test/api/v1/auth/me"


def test_auth_service_down_is_503(raw_client):
    with patch("app.auth.httpx.AsyncClient.get", side_effect=httpx.ConnectError("down")):
        r = raw_client.get("/api/accounts", headers={"Authorization": "Bearer admin"})
    assert r.status_code == 503


def test_missing_auth_service_url_is_503(raw_client, monkeypatch):
    monkeypatch.setattr(auth, "AUTH_SERVICE_URL", "")
    assert raw_client.get("/api/accounts", headers={"Authorization": "Bearer admin"}).status_code == 503


def test_cors_is_off_by_default(raw_client):
    r = raw_client.options("/api/accounts", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"})
    assert "access-control-allow-origin" not in r.headers


@pytest.mark.parametrize("url,in_docker,expected", [
    ("http://localhost:3081/", True, "http://host.docker.internal:3081"),
    ("http://host.docker.internal:3081", False, "http://localhost:3081"),
    ("http://localhost:3081", False, "http://localhost:3081"),
    ("https://auth.zolexora.com", True, "https://auth.zolexora.com"),
])
def test_local_auth_url_works_with_and_without_docker(url, in_docker, expected):
    assert auth.local_auth_url(url, in_docker, "dev") == expected


def test_session_cookie_lifecycle_and_csrf(raw_client, monkeypatch):
    monkeypatch.setattr(auth, "INFISICAL_ENV", "dev")
    admin_user = {
        "uid": "a1",
        "zolexora_id": "ZAD-1",
        "email": "admin@zolexora.com",
        "role": "superadmin",
        "admincore_permissions": sorted(ADMINCORE_PERMISSIONS),
        "is_platform_admin": True,
    }
    token = "a" * 32

    # Missing/wrong origin rejected on POST /api/session
    assert raw_client.post("/api/session", json={"token": token}).status_code == 403
    assert raw_client.post("/api/session", json={"token": token}, headers={"Origin": "https://evil.example"}).status_code == 403

    # Valid same-origin POST sets HttpOnly cookie and never echoes token
    with patch("app.auth.httpx.AsyncClient.get", return_value=me_response(200, admin_user)) as get:
        r = raw_client.post("/api/session", json={"token": token}, headers={"Origin": "http://testserver"})
    assert r.status_code == 200
    assert r.json()["authenticated"] is True
    assert r.json()["user"]["is_platform_admin"] is True
    assert token not in r.text
    set_cookie = r.headers.get("set-cookie", "").lower()
    assert "admincore_session=" in set_cookie
    assert "httponly" in set_cookie
    assert "samesite=lax" in set_cookie
    assert get.call_args.kwargs["headers"] == {"Authorization": f"Bearer {token}"}

    # GET /api/session and protected routes accept HttpOnly cookie
    with patch("app.auth.httpx.AsyncClient.get", return_value=me_response(200, admin_user)):
        assert raw_client.get("/api/session").status_code == 200
        assert raw_client.get("/api/accounts").status_code == 200

    # Cookie-authenticated mutations require matching Origin
    assert raw_client.post("/api/accounts/sync").status_code == 403
    assert raw_client.post("/api/accounts/sync", headers={"Origin": "https://evil.example"}).status_code == 403

    # Cross-origin DELETE /api/session rejected; same-origin clears cookie
    assert raw_client.delete("/api/session", headers={"Origin": "https://evil.example"}).status_code == 403
    r_del = raw_client.delete("/api/session", headers={"Origin": "http://testserver"})
    assert r_del.status_code == 200
    assert r_del.json() == {"authenticated": False}
    assert "max-age=0" in r_del.headers.get("set-cookie", "").lower()


def test_session_cookie_is_secure_outside_dev(raw_client, monkeypatch):
    monkeypatch.setattr(auth, "INFISICAL_ENV", "prod")
    admin_user = {"uid": "a1", "role": "superadmin", "is_platform_admin": True}
    token = "b" * 32
    # HTTP origin rejected in prod
    assert raw_client.post("/api/session", json={"token": token}, headers={"Origin": "http://testserver"}).status_code == 403
    with patch("app.auth.httpx.AsyncClient.get", return_value=me_response(200, admin_user)):
        r = raw_client.post("/api/session", json={"token": token}, headers={"Origin": "https://testserver"})
    assert r.status_code == 200
    assert "secure" in r.headers.get("set-cookie", "").lower()


def test_identity_proxy_forwards_cookie_token(raw_client, monkeypatch):
    monkeypatch.setattr(auth, "INFISICAL_ENV", "dev")
    token = "c" * 32
    admin_user = {
        "uid": "a1", "role": "superadmin",
        "admincore_permissions": sorted(ADMINCORE_PERMISSIONS),
        "is_platform_admin": True,
    }
    raw_client.cookies.set(auth.SESSION_COOKIE_NAME, token)
    with patch("app.auth.httpx.AsyncClient.get", return_value=me_response(200, admin_user)), \
         patch("app.routers.identity.httpx.AsyncClient.request") as req:
        upstream = MagicMock()
        upstream.status_code = 200
        upstream.json.return_value = {"success": True, "verifications": []}
        req.return_value = upstream
        r = raw_client.get("/api/identity/verifications")
    assert r.status_code == 200
    assert req.call_args.kwargs["headers"] == {"Authorization": f"Bearer {token}"}

