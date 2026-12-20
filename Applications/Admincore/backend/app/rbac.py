"""Least-privilege permissions for Admincore platform administrators."""
from collections.abc import Awaitable, Callable

from fastapi import Depends, HTTPException

from .auth import require_platform_admin

ACCOUNTS_READ = "admincore:accounts:read"
ACCOUNTS_MANAGE = "admincore:accounts:manage"
CONNECTIONS_READ = "admincore:connections:read"
CONNECTIONS_MANAGE = "admincore:connections:manage"
TELEMETRY_READ = "admincore:telemetry:read"
TELEMETRY_MANAGE = "admincore:telemetry:manage"
STORAGE_READ = "admincore:storage:read"
STORAGE_WRITE = "admincore:storage:write"
EMAIL_READ = "admincore:email:read"
EMAIL_SEND = "admincore:email:send"
EMAIL_MANAGE = "admincore:email:manage"
IDENTITY_READ = "admincore:identity:read"
IDENTITY_REVIEW = "admincore:identity:review"
IDENTITY_DOCUMENTS = "admincore:identity:documents"
IDENTITY_SETTINGS_READ = "admincore:identity:settings:read"
IDENTITY_CONFIGURE = "admincore:identity:configure"
CATALOG_READ = "admincore:catalog:read"
CATALOG_MANAGE = "admincore:catalog:manage"
AUDIT_READ = "admincore:audit:read"
ADMINS_MANAGE = "admincore:admins:manage"

ADMINCORE_PERMISSIONS = frozenset({
    ACCOUNTS_READ,
    ACCOUNTS_MANAGE,
    CONNECTIONS_READ,
    CONNECTIONS_MANAGE,
    TELEMETRY_READ,
    TELEMETRY_MANAGE,
    STORAGE_READ,
    STORAGE_WRITE,
    EMAIL_READ,
    EMAIL_SEND,
    EMAIL_MANAGE,
    IDENTITY_READ,
    IDENTITY_REVIEW,
    IDENTITY_DOCUMENTS,
    IDENTITY_SETTINGS_READ,
    IDENTITY_CONFIGURE,
    CATALOG_READ,
    CATALOG_MANAGE,
    AUDIT_READ,
    ADMINS_MANAGE,
})

def effective_permissions(admin: dict) -> frozenset[str]:
    """Read effective grants computed from the live AuthGuard administrator record."""
    grants = admin.get("admincore_permissions")
    if not isinstance(grants, list):
        return frozenset()
    return frozenset(value for value in grants if isinstance(value, str) and value in ADMINCORE_PERMISSIONS)


def assert_permission(admin: dict, permission: str) -> None:
    if permission not in effective_permissions(admin):
        raise HTTPException(status_code=403, detail="Admincore permission is not granted.")


def require_permission(permission: str) -> Callable[..., Awaitable[dict]]:
    async def enforce_permission(admin: dict = Depends(require_platform_admin)) -> dict:
        assert_permission(admin, permission)
        return admin

    return enforce_permission
