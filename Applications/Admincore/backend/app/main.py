import asyncio
import logging
import os
from contextlib import asynccontextmanager
from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from . import clients
from .auth import require_platform_admin
from .connections import InfisicalError, reload
from .services.auditlog import record_admin_activity
from .services import telemetry
from .routers import (
    health_router,
    accounts_router,
    connections_router,
    telemetry_router,
    email_router,
    product_email_router,
    email_webhook_router,
    storage_router,
    identity_router,
    audit_router,
    access_router,
    admin_users_router,
    session_router,
)

logger = logging.getLogger("admincore")


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        logger.info("Loaded %d connections from Infisical", len(await reload()))
    except Exception as exc:
        logger.warning("Connections not loaded at startup (retried on first request): error_type=%s", type(exc).__name__)
    capacity_monitor = asyncio.create_task(telemetry.monitor_capacity_alerts(), name="admincore-capacity-monitor")
    try:
        yield
    finally:
        capacity_monitor.cancel()
        await asyncio.gather(capacity_monitor, return_exceptions=True)
        await clients.close_all()


app = FastAPI(
    title="Admincore Control Plane",
    description="Centralized backend for database routing, dynamic accounts, email gateway, and capacity telemetry",
    version="1.0.0",
    lifespan=lifespan,
)

# The UI calls the API through the nginx gateway (same origin), so CORS is off by default.
# CORS_ORIGINS (comma-separated, explicit origins only) enables it, e.g. for `next dev`.
cors_origins = [o.strip() for o in os.environ.get("CORS_ORIGINS", "").split(",") if o.strip()]
if "*" in cors_origins:
    raise RuntimeError("CORS_ORIGINS must list explicit origins, not *")
if cors_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

@app.exception_handler(InfisicalError)
async def infisical_error(_: Request, exc: InfisicalError) -> JSONResponse:
    return JSONResponse(status_code=502, content={"detail": f"Connections store: {exc}"})


@app.middleware("http")
async def audit_admin_activity(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "private, no-store"
    actor = getattr(request.state, "platform_admin", None)
    service_actor_id = getattr(request.state, "audit_actor_id", None)
    is_mutation = request.method in {"POST", "PUT", "PATCH", "DELETE"}
    is_sensitive_read = getattr(request.state, "audit_sensitive_read", False)
    if (actor or service_actor_id) and (is_mutation or is_sensitive_read):
        route = request.scope.get("route")
        resource = getattr(request.state, "audit_resource", getattr(route, "path", request.url.path))
        action = getattr(request.state, "audit_action", request.method)
        actor_id = service_actor_id or actor.get("uid") or actor.get("id")
        if actor_id:
            try:
                await record_admin_activity(str(actor_id), action, resource, response.status_code)
            except Exception as exc:
                logger.error("Failed to record Admincore audit event error_type=%s", type(exc).__name__)
    return response


admin_only = [Depends(require_platform_admin)]
app.include_router(health_router)  # /api/health is the unauthenticated liveness probe; /databases is guarded in the router
app.include_router(accounts_router, dependencies=admin_only)
app.include_router(connections_router, dependencies=admin_only)
app.include_router(telemetry_router, dependencies=admin_only)
app.include_router(email_router, dependencies=admin_only)
app.include_router(product_email_router)
app.include_router(email_webhook_router)  # Resend authenticates callbacks with the Svix signature.
app.include_router(storage_router, dependencies=admin_only)
app.include_router(identity_router, dependencies=admin_only)  # the auth service re-checks admin rights
app.include_router(audit_router, dependencies=admin_only)
app.include_router(access_router)
app.include_router(admin_users_router)
app.include_router(session_router)
