from contextlib import asynccontextmanager
import logging
from typing import AsyncGenerator
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import Session
from app.core.config import settings

logger = logging.getLogger(__name__)

# Disable both asyncpg's and SQLAlchemy's prepared statement caches and use unnamed
# statements so pooled connections work safely with Supabase PgBouncer (:6543).
connect_args = {
    "statement_cache_size": 0,
    "prepared_statement_cache_size": 0,
    "prepared_statement_name_func": lambda: "",
}
# Enable SSL for remote Postgres instances (Render, Supabase, Neon, etc.)
if "localhost" not in settings.DATABASE_URL and "127.0.0.1" not in settings.DATABASE_URL:
    connect_args["ssl"] = "require"

engine = create_async_engine(
    settings.ASYNC_DATABASE_URL,
    echo=settings.DEBUG,
    # Detect connections dropped by managed Postgres before handing them to a request.
    # Skip in tests to avoid an extra remote round-trip on every session checkout.
    pool_pre_ping=settings.ENVIRONMENT != "test",
    pool_recycle=120,
    pool_size=15,
    max_overflow=20,
    connect_args=connect_args,
)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autocommit=False,
    autoflush=False,
)


@event.listens_for(Session, "after_begin")
def _apply_tenant_context(session, transaction, connection):
    """Re-apply the RLS tenant context and bypass state at the start of every transaction.
    set_config(..., true) is transaction-local, so without this a commit() would
    drop the context and later queries in the same request would see no rows."""
    org_id = session.info.get("organisation_id")
    user_id = session.info.get("user_id")
    bypass = session.info.get("_rls_bypass_depth", 0) > 0
    exprs = []
    params = {}
    if org_id:
        exprs.append("set_config('app.current_organisation_id', :org_id, true)")
        params["org_id"] = org_id
    if user_id:
        exprs.append("set_config('app.current_user_id', :user_id, true)")
        params["user_id"] = user_id
    if bypass:
        exprs.append("set_config('app.bypass_rls', 'on', true)")
    if exprs:
        connection.execute(text("SELECT " + ", ".join(exprs)), params)
    session.info["_rls_applied_txn"] = transaction
    session.info["_rls_applied_org"] = org_id
    session.info["_rls_applied_user"] = user_id


async def set_tenant_context(db: AsyncSession, org_id, *, user_id=None) -> None:
    """Pin the session to one tenant for RLS: applied once at transaction begin (or immediately if in txn)."""
    org_str = str(org_id)
    user_str = str(user_id) if user_id is not None else None
    db.info["organisation_id"] = org_str
    if user_str is not None:
        db.info["user_id"] = user_str
    if not db.in_transaction():
        return
    sync_session = getattr(db, "sync_session", None)
    current_txn = sync_session.get_transaction() if sync_session is not None else None
    same_txn = current_txn is not None and db.info.get("_rls_applied_txn") is current_txn
    need_org = not (same_txn and db.info.get("_rls_applied_org") == org_str)
    need_user = user_str is not None and not (same_txn and db.info.get("_rls_applied_user") == user_str)
    if not need_org and not need_user:
        return
    exprs = []
    params = {}
    if need_org:
        exprs.append("set_config('app.current_organisation_id', :org_id, true)")
        params["org_id"] = org_str
    if need_user:
        exprs.append("set_config('app.current_user_id', :user_id, true)")
        params["user_id"] = user_str
    await db.execute(text("SELECT " + ", ".join(exprs)), params)
    if current_txn is not None:
        db.info["_rls_applied_txn"] = current_txn
        if need_org:
            db.info["_rls_applied_org"] = org_str
        if need_user:
            db.info["_rls_applied_user"] = user_str


async def clear_tenant_context(db: AsyncSession) -> None:
    """Clear the pinned tenant on an untenant-scoped session."""
    db.info.pop("organisation_id", None)
    db.info.pop("_rls_applied_org", None)
    if db.in_transaction():
        await db.execute(text("SELECT set_config('app.current_organisation_id', '', true)"))


@asynccontextmanager
async def rls_bypass(db: AsyncSession):
    """Nesting-safe, transaction-local RLS bypass for lookups before the tenant is known."""
    depth = int(db.info.get("_rls_bypass_depth", 0))
    db.info["_rls_bypass_depth"] = depth + 1
    if depth == 0:
        await db.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))
    body_failed = False
    try:
        yield
    except BaseException:
        body_failed = True
        raise
    finally:
        new_depth = max(0, int(db.info.get("_rls_bypass_depth", 1)) - 1)
        if new_depth == 0:
            db.info.pop("_rls_bypass_depth", None)
            if db.in_transaction():
                try:
                    await db.execute(text("SELECT set_config('app.bypass_rls', 'off', true)"))
                except Exception as exc:
                    if not body_failed:
                        raise
                    logger.debug("RLS bypass cleanup deferred to transaction rollback: %s", exc)
        else:
            db.info["_rls_bypass_depth"] = new_depth


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()
