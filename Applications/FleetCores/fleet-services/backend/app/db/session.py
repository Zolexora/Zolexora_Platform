from contextlib import asynccontextmanager
import logging
from typing import AsyncGenerator
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import Session
from app.core.config import settings

logger = logging.getLogger(__name__)

connect_args = {"statement_cache_size": 0}
# Enable SSL for remote Postgres instances (Render, Supabase, Neon, etc.)
if "localhost" not in settings.DATABASE_URL and "127.0.0.1" not in settings.DATABASE_URL:
    connect_args["ssl"] = "require"

engine = create_async_engine(
    settings.ASYNC_DATABASE_URL,
    echo=settings.DEBUG,
    # Detect connections dropped by managed Postgres before handing them to a request.
    pool_pre_ping=True,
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
    """Re-apply the RLS tenant context at the start of every transaction.
    set_config(..., true) is transaction-local, so without this a commit() would
    drop the context and later queries in the same request would see no rows."""
    org_id = session.info.get("organisation_id")
    if org_id:
        connection.execute(
            text("SELECT set_config('app.current_organisation_id', :org_id, true)"), {"org_id": org_id}
        )


async def set_tenant_context(db: AsyncSession, org_id) -> None:
    """Pin the session to one tenant for RLS: applied once at transaction begin (or immediately if in txn)."""
    org_str = str(org_id)
    db.info["organisation_id"] = org_str
    if db.in_transaction():
        await db.execute(text("SELECT set_config('app.current_organisation_id', :org_id, true)"), {"org_id": org_str})


@asynccontextmanager
async def rls_bypass(db: AsyncSession):
    """Transaction-local RLS bypass for lookups that run before the tenant is known
    (a user's own memberships). Keep the block to the lookup itself; on error the
    rollback discards the setting."""
    await db.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))
    try:
        yield
    finally:
        # A failed statement leaves the transaction unusable; the outer request
        # handler will roll it back. Do not mask the original exception while
        # still clearing the setting whenever the transaction is healthy.
        if db.in_transaction():
            try:
                await db.execute(text("SELECT set_config('app.bypass_rls', 'off', true)"))
            except Exception as exc:
                logger.debug("RLS bypass cleanup deferred to transaction rollback: %s", exc)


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
