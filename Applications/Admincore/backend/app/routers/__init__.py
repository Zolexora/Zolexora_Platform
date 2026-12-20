from .health import router as health_router
from .accounts import router as accounts_router
from .connections import router as connections_router
from .telemetry import router as telemetry_router
from .email import router as email_router, product_router as product_email_router, webhook_router as email_webhook_router
from .storage import router as storage_router
from .identity import router as identity_router
from .auditlog import router as audit_router
from .access import router as access_router
from .admin_users import router as admin_users_router
from .session import router as session_router

__all__ = [
    "health_router",
    "accounts_router",
    "connections_router",
    "telemetry_router",
    "email_router",
    "product_email_router",
    "email_webhook_router",
    "storage_router",
    "identity_router",
    "audit_router",
    "access_router",
    "admin_users_router",
    "session_router",
]
