"""HttpOnly cookie session endpoints for the Admincore browser UI."""
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse

from .. import auth

router = APIRouter(prefix="/api/session", tags=["Session"])


def _public_admin_user(user: dict) -> dict:
    return {
        "uid": user.get("uid") or user.get("id"),
        "zolexora_id": user.get("zolexora_id"),
        "email": user.get("email"),
        "role": user.get("role"),
        "is_platform_admin": True,
    }


def _cookie_secure() -> bool:
    return auth.INFISICAL_ENV != "dev"


@router.get("")
async def get_session(admin: dict = Depends(auth.require_platform_admin)) -> dict:
    return {"authenticated": True, "user": _public_admin_user(admin)}


@router.post("")
async def create_session(request: Request) -> JSONResponse:
    auth.verify_same_origin(request)
    try:
        payload = await request.json()
    except ValueError:
        raise HTTPException(400, "Invalid session request.")
    token = payload.get("token") if isinstance(payload, dict) else None
    if not isinstance(token, str) or not (20 <= len(token) <= 16_384):
        raise HTTPException(401, "Invalid administrator session.")

    user = await auth.verify_platform_admin_token(f"Bearer {token}")
    response = JSONResponse({"authenticated": True, "user": _public_admin_user(user)})
    response.set_cookie(
        key=auth.SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        secure=_cookie_secure(),
        samesite="lax",
        path="/",
        max_age=auth.SESSION_MAX_AGE_SECONDS,
    )
    return response


@router.delete("")
async def delete_session(request: Request) -> JSONResponse:
    auth.verify_same_origin(request)
    response = JSONResponse({"authenticated": False})
    response.delete_cookie(
        key=auth.SESSION_COOKIE_NAME,
        httponly=True,
        secure=_cookie_secure(),
        samesite="lax",
        path="/",
    )
    return response
