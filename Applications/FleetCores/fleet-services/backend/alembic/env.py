import asyncio
from logging.config import fileConfig
import os
import sys
from hashlib import md5

from sqlalchemy import ForeignKeyConstraint, UniqueConstraint, pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import async_engine_from_config

from alembic import context

# Add backend/fleetcores-api to sys.path so app modules are resolvable
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from app.core.config import settings
from app.db.models import Base

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def register_tenant_scoped_foreign_keys() -> None:
    """Keep Alembic metadata aligned with tenant-aware database references.

    Register these only in migration metadata: adding duplicate FK paths to the
    runtime ORM metadata makes relationship join inference ambiguous.
    """
    for child in tuple(target_metadata.tables.values()):
        child_tenant = next(
            (name for name in ("organisation_id", "service_provider_id") if name in child.c),
            None,
        )
        if child_tenant is None:
            continue
        for foreign_key in tuple(child.foreign_key_constraints):
            elements = tuple(foreign_key.elements)
            if len(elements) != 1:
                continue
            element = elements[0]
            parent = element.column.table
            if (
                element.column.name != "id"
                or not any(name in parent.c for name in ("organisation_id", "service_provider_id"))
                or element.parent.name == child_tenant
            ):
                continue
            parent_tenant = next(
                (name for name in ("organisation_id", "service_provider_id") if name in parent.c),
                None,
            )
            if child_tenant == "organisation_id" and parent_tenant != "organisation_id":
                continue
            if not any(
                isinstance(constraint, UniqueConstraint)
                and tuple(column.name for column in constraint.columns) == ("id", parent_tenant)
                for constraint in parent.constraints
            ):
                parent.append_constraint(UniqueConstraint(
                    "id", parent_tenant, name=f"uq_tenantref_{parent.name}"
                ))
            digest = md5(f"{child.name}.{element.parent.name}.{parent.name}".encode()).hexdigest()[:8]
            child.append_constraint(ForeignKeyConstraint(
                [element.parent.name, child_tenant],
                [f"{parent.name}.id", f"{parent.name}.{parent_tenant}"],
                name=f"fk_tenant_{child.name[:20]}_{element.parent.name[:12]}_{digest}",
                ondelete=element.ondelete,
                onupdate=element.onupdate,
            ))


register_tenant_scoped_foreign_keys()


def run_migrations_offline() -> None:
    url = settings.ASYNC_MIGRATION_DATABASE_URL
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=target_metadata)

    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    configuration = config.get_section(config.config_ini_section, {})
    url = settings.ASYNC_MIGRATION_DATABASE_URL
    configuration["sqlalchemy.url"] = url
    connect_args = {"statement_cache_size": 0}
    if "localhost" not in url and "127.0.0.1" not in url:
        connect_args["ssl"] = "require"

    connectable = async_engine_from_config(
        configuration,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool, connect_args=connect_args,
    )

    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)

    await connectable.dispose()


def run_migrations_online() -> None:
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
