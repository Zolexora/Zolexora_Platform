"""Platform administrator management is owned by AuthGuard."""
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse

from .. import auth
from ..rbac import ADMINS_MANAGE, assert_permission
from .identity import _forward

router = APIRouter(prefix="/api/admin/users", tags=["Administrator users"])


@router.get("")
async def list_users(request: Request, authorization: str = Header(""), admin: dict = Depends(auth.require_platform_admin)) -> JSONResponse:
    assert_permission(admin, ADMINS_MANAGE)
    return await _forward("GET", f"{auth.AUTH_SERVICE_URL}/api/v1/admin/platform-admins", auth.caller_authorization(request, authorization), no_store=True)


@router.post("")
async def create_user(request: Request, authorization: str = Header(""), admin: dict = Depends(auth.require_platform_admin)) -> JSONResponse:
    assert_permission(admin, ADMINS_MANAGE)
    try:
        payload = await request.json()
    except ValueError:
        raise HTTPException(400, "Body must be JSON")
    request.state.audit_action = "admin_user_create"
    request.state.audit_resource = "/api/admin/users"
    return await _forward("POST", f"{auth.AUTH_SERVICE_URL}/api/v1/admin/platform-admins", auth.caller_authorization(request, authorization), json=payload, no_store=True)


@router.patch("/{user_id}")
async def update_user(user_id: str, request: Request, authorization: str = Header(""), admin: dict = Depends(auth.require_platform_admin)) -> JSONResponse:
    assert_permission(admin, ADMINS_MANAGE)
    try:
        payload = await request.json()
    except ValueError:
        raise HTTPException(400, "Body must be JSON")
    request.state.audit_action = "admin_user_update"
    request.state.audit_resource = f"/api/admin/users/{user_id}"
    return await _forward("PATCH", f"{auth.AUTH_SERVICE_URL}/api/v1/admin/platform-admins/{user_id}", auth.caller_authorization(request, authorization), json=payload, no_store=True)
