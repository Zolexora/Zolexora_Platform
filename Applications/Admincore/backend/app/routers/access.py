from fastapi import APIRouter, Depends

from ..auth import require_platform_admin
from ..rbac import effective_permissions

router = APIRouter(prefix="/api/admin", tags=["Admin access"])


@router.get("/access")
async def get_admincore_access(admin: dict = Depends(require_platform_admin)) -> dict:
    """Return the caller's current effective permissions for UI navigation."""
    return {
        "role": admin.get("role"),
        "permissions": sorted(effective_permissions(admin)),
    }
