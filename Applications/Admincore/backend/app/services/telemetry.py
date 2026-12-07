"""Admincore app health, provider connection, and database capacity telemetry."""
import asyncio
import json
import logging
import os
import threading
import time
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Awaitable, Callable, List, Optional, TypeVar
from urllib.parse import urlsplit, urlunsplit

import httpx

from .. import clients
from ..connections import PROVIDERS, Connection, admin_data_dir, list_connections
from ..schemas.health import DatabaseHealthReport, DatabaseTargetHealth
from ..schemas.telemetry import (
    ArchiveDateColumn,
    ArchiveDateColumnsResponse,
    ArchivePreviewResponse,
    CapacityTelemetryResponse,
    DateArchivePreviewResponse,
    FleetResponse,
    FleetService,
    HotTableMetric,
    StorageQuotaMetric,
)

# Free-tier capacity limits
POSTGRES_FREE_LIMIT_BYTES = 500 * 1024 * 1024
MONGO_FREE_LIMIT_BYTES = 512 * 1024 * 1024
DEFAULT_PINNED = ["platform_admin.global_settings"]
logger = logging.getLogger("admincore.telemetry")
_PIN_LOCK = threading.Lock()
T = TypeVar("T")
R = TypeVar("R")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def format_bytes(num_bytes: int) -> str:
    if num_bytes < 1024:
        return f"{num_bytes} B"
    if num_bytes < 1024 ** 2:
        return f"{num_bytes / 1024:.1f} KB"
    if num_bytes < 1024 ** 3:
        return f"{num_bytes / 1024 ** 2:.1f} MB"
    return f"{num_bytes / 1024 ** 3:.2f} GB"


async def _bounded_map(
    items: list[T], operation: Callable[[T], Awaitable[R]], limit: int = 8,
) -> list[R]:
    semaphore = asyncio.Semaphore(limit)

    async def run(item: T) -> R:
        async with semaphore:
            return await operation(item)

    return await asyncio.gather(*(run(item) for item in items))


# --- Manual table review pins ----------------------------------------------------------------

def _pins_file() -> Path:
    return admin_data_dir() / "archive_exclusions.json"


def get_pinned_tables() -> List[str]:
    try:
        payload = json.loads(_pins_file().read_text())
        pinned = payload.get("pinned_tables")
        if not isinstance(pinned, list) or not all(isinstance(table, str) for table in pinned):
            raise ValueError("pinned_tables must be a list of names")
        return pinned
    except FileNotFoundError:
        return list(DEFAULT_PINNED)
    except (OSError, ValueError, AttributeError) as exc:
        logger.warning("Could not read table pins error_type=%s", type(exc).__name__)
        return list(DEFAULT_PINNED)


def save_pinned_tables(pinned: List[str]) -> None:
    path = _pins_file()
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps({"pinned_tables": pinned}, indent=2))
    os.chmod(temporary, 0o600)
    os.replace(temporary, path)


def toggle_table_pin(table_name: str, pin: bool) -> List[str]:
    with _PIN_LOCK:
        pinned = set(get_pinned_tables())
        (pinned.add if pin else pinned.discard)(table_name)
        result = sorted(pinned)
        save_pinned_tables(result)
        return result


# --- Database health -------------------------------------------------------------------------

async def database_health() -> DatabaseHealthReport:
    targets = {}
    connections = await list_connections(category="database")
    probes = await clients.probe_all(connections)
    for conn, p in zip(connections, probes):
        targets[conn.id] = DatabaseTargetHealth(
            target=conn.id, name=conn.name, provider=conn.provider, status=p.status,
            latency_ms=p.latency_ms or -1,
            details=p.detail if p.status == "healthy" else None,
            error=None if p.status == "healthy" else p.detail,
        )
    statuses = [t.status for t in targets.values()]
    if not statuses:
        overall = "unconfigured"
    elif all(s == "healthy" for s in statuses):
        overall = "healthy"
    elif any(s == "healthy" for s in statuses):
        overall = "degraded"
    else:
        overall = "unhealthy"
    return DatabaseHealthReport(overall_status=overall, targets=targets, timestamp=now_iso())


# --- Capacity ----------------------------------------------------------------------------------

def _threshold_state(reachable: bool, usage_pct: float) -> str:
    if not reachable:
        return "UNREACHABLE"
    if usage_pct >= 90.0:
        return "CRITICAL"
    if usage_pct >= 80.0:
        return "WARNING"
    return "NORMAL"


async def _postgres_size(conn: Connection) -> Optional[int]:
    pool = await clients.pg_pool(conn)
    if pool is None:
        return None
    try:
        async with pool.acquire(timeout=clients.PG_QUERY_TIMEOUT_SECONDS) as c:
            size = await c.fetchval(
                "SELECT pg_database_size(current_database());",
                timeout=clients.PG_QUERY_TIMEOUT_SECONDS,
            )
            return int(size or 0)
    except Exception as exc:
        logger.warning("Postgres size query failed connection_id=%s error_type=%s", conn.id, type(exc).__name__)
        return None


async def _mongo_stats(conn: Connection) -> Optional[dict]:
    try:
        return await asyncio.wait_for(
            clients.mongo_db(conn).command("dbStats"),
            timeout=clients.MONGO_QUERY_TIMEOUT_SECONDS,
        )
    except Exception as exc:
        logger.warning("MongoDB size query failed connection_id=%s error_type=%s", conn.id, type(exc).__name__)
        return None


async def capacity_metric(conn: Connection) -> Optional[StorageQuotaMetric]:
    """None for a Supabase connection without a Postgres URL (capacity not requested)."""
    if conn.provider == "supabase":
        if "pg_url" not in conn.keys:
            return None
        limit, service, used = POSTGRES_FREE_LIMIT_BYTES, "supabase_postgresql", await _postgres_size(conn)
    else:
        stats = await _mongo_stats(conn)
        limit, service = MONGO_FREE_LIMIT_BYTES, "mongodb_atlas"
        used = None if stats is None else int(stats.get("storageSize", 0) + stats.get("indexSize", 0))
    reachable = used is not None
    used = used or 0
    pct = round(used / limit * 100, 2)
    state = _threshold_state(reachable, pct)
    return StorageQuotaMetric(
        connection_id=conn.id, service=service, project_or_cluster=conn.name,
        reference_limit_bytes=limit, used_bytes=used,
        used_pretty=format_bytes(used) if reachable else state.title(),
        usage_percentage=pct, threshold_state=state, is_configured=True,
    )


async def _hot_tables_for(conn: Connection, pinned: set[str]) -> List[HotTableMetric]:
    pool = await clients.pg_pool(conn)
    if pool is None:
        return []
    try:
        async with pool.acquire(timeout=clients.PG_QUERY_TIMEOUT_SECONDS) as c:
            rows = await c.fetch("""
                WITH table_metrics AS (
                    SELECT s.schemaname, s.relname AS tablename,
                           COALESCE(s.n_live_tup, 0) AS row_count,
                           pg_total_relation_size(s.relid) AS total_bytes,
                           COALESCE(s.seq_scan, 0) + COALESCE(s.idx_scan, 0) AS scan_count,
                           COALESCE(s.n_tup_ins, 0) AS inserted_rows,
                           d.stats_reset AS stats_reset_at
                    FROM pg_stat_user_tables AS s
                    LEFT JOIN pg_stat_database AS d ON d.datname = current_database()
                ), ranked AS (
                    SELECT *,
                           row_number() OVER (ORDER BY total_bytes DESC, tablename) AS size_rank,
                           row_number() OVER (ORDER BY scan_count DESC, total_bytes DESC, tablename) AS activity_rank
                    FROM table_metrics
                )
                SELECT * FROM ranked
                WHERE size_rank <= 50 OR activity_rank <= 50
                ORDER BY total_bytes DESC, scan_count DESC, tablename;
            """, timeout=clients.PG_QUERY_TIMEOUT_SECONDS)
    except Exception as exc:
        logger.warning("Table metrics query failed connection_id=%s error_type=%s", conn.id, type(exc).__name__)
        return []
    return [HotTableMetric(
        connection_id=conn.id, schema_name=r["schemaname"], table_name=r["tablename"],
        row_count_estimate=int(r["row_count"]), total_bytes=int(r["total_bytes"]),
        total_size_pretty=format_bytes(int(r["total_bytes"])),
        scan_count=int(r.get("scan_count", 0)),
        inserted_rows=int(r.get("inserted_rows", 0)),
        stats_reset_at=(r.get("stats_reset_at").isoformat() if r.get("stats_reset_at") else None),
        is_pinned=f"{r['schemaname']}.{r['tablename']}" in pinned,
    ) for r in rows]


async def hot_tables() -> List[HotTableMetric]:
    pinned = set(get_pinned_tables())
    groups = await _bounded_map(
        await list_connections(provider="supabase"),
        lambda conn: _hot_tables_for(conn, pinned),
    )
    return [metric for group in groups for metric in group]


async def capacity() -> CapacityTelemetryResponse:
    metrics, table_metrics = await asyncio.gather(
        _bounded_map(await list_connections(category="database"), capacity_metric),
        hot_tables(),
    )
    databases = [metric for metric in metrics if metric is not None]
    return CapacityTelemetryResponse(
        databases=databases,
        overall_threshold_alert=any(d.threshold_state == "CRITICAL" for d in databases),
        hot_tables=table_metrics,
        timestamp=now_iso(),
    )


async def monitor_capacity_alerts(interval_seconds: int = 300) -> None:
    """Log transitions into and out of the 90% capacity state without changing database data."""
    active_alerts: set[str] = set()
    while True:
        try:
            snapshot = await capacity()
            states = {db.connection_id: db for db in snapshot.databases}
            current_alerts = {
                connection_id for connection_id, db in states.items()
                if db.threshold_state == "CRITICAL"
            }
            for connection_id in current_alerts - active_alerts:
                db = states[connection_id]
                logger.warning(
                    "Admincore capacity threshold reached connection_id=%s usage_percent=%.2f",
                    connection_id, db.usage_percentage,
                )
            for connection_id in active_alerts - current_alerts:
                db = states.get(connection_id)
                logger.info(
                    "Admincore capacity threshold cleared connection_id=%s state=%s",
                    connection_id, db.threshold_state if db else "UNREACHABLE",
                )
            active_alerts = current_alerts
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error("Admincore capacity monitor failed error_type=%s", type(exc).__name__)
        await asyncio.sleep(interval_seconds)


async def archive_preview(conn: Connection, target_capacity_percent: float) -> ArchivePreviewResponse:
    """Estimate a row equivalent from live database size; does not select or move records."""
    current, avg_row = 0, 0
    if conn.provider == "mongodb":
        limit = MONGO_FREE_LIMIT_BYTES
        stats = await _mongo_stats(conn)
        if stats is None:
            raise ConnectionError("Database size is unavailable")
        current = int(stats.get("storageSize", 0) + stats.get("indexSize", 0))
        avg_row = int(stats.get("avgObjSize", 0))
    else:
        limit = POSTGRES_FREE_LIMIT_BYTES
        pool = await clients.pg_pool(conn)
        if pool is None:
            raise ConnectionError("Database size is unavailable")
        try:
            async with pool.acquire(timeout=clients.PG_QUERY_TIMEOUT_SECONDS) as c:
                row = await c.fetchrow("""
                    SELECT pg_database_size(current_database()) AS db_bytes,
                           COALESCE(sum(pg_total_relation_size(relid)), 0) AS table_bytes,
                           COALESCE(sum(n_live_tup), 0) AS row_count
                    FROM pg_stat_user_tables
                """, timeout=clients.PG_QUERY_TIMEOUT_SECONDS)
            current = int(row["db_bytes"])
            if row["row_count"]:
                avg_row = int(row["table_bytes"]) // int(row["row_count"])
        except Exception as exc:
            logger.warning("Archive estimate query failed connection_id=%s error_type=%s", conn.id, type(exc).__name__)
            raise ConnectionError("Database size is unavailable") from None
    target = int(limit * target_capacity_percent / 100.0)
    to_free = max(0, current - target)
    return ArchivePreviewResponse(
        database=conn.id, current_usage_bytes=current, target_usage_bytes=target,
        estimated_row_equivalent=to_free // avg_row if avg_row else 0,
        pinned_tables_not_subtracted=get_pinned_tables(),
    )


_ARCHIVE_DATE_COLUMN_SQL = """
    SELECT a.attname AS name,
           CASE COALESCE(NULLIF(t.typbasetype, 0::oid), t.oid)
               WHEN 1082 THEN 'date'
               WHEN 1114 THEN 'timestamp'
               WHEN 1184 THEN 'timestamptz'
           END AS data_type
    FROM pg_catalog.pg_namespace AS n
    JOIN pg_catalog.pg_class AS c ON c.relnamespace = n.oid
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid
    JOIN pg_catalog.pg_type AS t ON t.oid = a.atttypid
    WHERE n.nspname = $1 AND c.relname = $2
      AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND c.relkind IN ('r', 'p')
      AND a.attnum > 0 AND NOT a.attisdropped
      AND COALESCE(NULLIF(t.typbasetype, 0::oid), t.oid) IN (1082, 1114, 1184)
"""


async def archive_date_columns(
    conn: Connection, schema_name: str, table_name: str,
) -> ArchiveDateColumnsResponse:
    """List supported date columns for a table without reading table rows."""
    if conn.provider != "supabase":
        raise ValueError("Date-based estimates are available for PostgreSQL connections only.")
    pool = await clients.pg_pool(conn)
    if pool is None:
        raise ConnectionError("Database connection is unavailable")
    try:
        async with pool.acquire(timeout=clients.PG_QUERY_TIMEOUT_SECONDS) as c:
            rows = await c.fetch(
                _ARCHIVE_DATE_COLUMN_SQL + " ORDER BY a.attnum", schema_name, table_name,
                timeout=clients.PG_QUERY_TIMEOUT_SECONDS,
            )
    except Exception as exc:
        logger.warning("Archive column query failed connection_id=%s error_type=%s", conn.id, type(exc).__name__)
        raise ConnectionError("Date columns are unavailable for this table.") from None
    return ArchiveDateColumnsResponse(
        database=conn.id,
        schema_name=schema_name,
        table_name=table_name,
        columns=[ArchiveDateColumn(name=row["name"], data_type=row["data_type"]) for row in rows],
    )


def _quote_identifier(identifier: str) -> str:
    return '"' + identifier.replace('"', '""') + '"'


async def archive_date_preview(
    conn: Connection, schema_name: str, table_name: str, date_column: str, cutoff_date: date,
) -> DateArchivePreviewResponse:
    """Use PostgreSQL planner statistics to estimate rows before a cutoff; never scans or changes rows."""
    if conn.provider != "supabase":
        raise ValueError("Date-based estimates are available for PostgreSQL connections only.")
    pool = await clients.pg_pool(conn)
    if pool is None:
        raise ConnectionError("Database connection is unavailable")

    try:
        async with pool.acquire(timeout=clients.PG_QUERY_TIMEOUT_SECONDS) as c:
            relation = await c.fetchrow("""
                WITH RECURSIVE relation_tree(oid) AS (
                    SELECT c.oid
                    FROM pg_catalog.pg_namespace AS n
                    JOIN pg_catalog.pg_class AS c ON c.relnamespace = n.oid
                    WHERE n.nspname = $1 AND c.relname = $2
                      AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
                      AND c.relkind IN ('r', 'p')
                    UNION ALL
                    SELECT i.inhrelid
                    FROM pg_catalog.pg_inherits AS i
                    JOIN relation_tree AS parent ON parent.oid = i.inhparent
                )
                SELECT CASE WHEN bool_or(child.reltuples < 0) THEN -1::float8
                            ELSE COALESCE(sum(child.reltuples), 0)::float8 END AS estimated_rows,
                       COALESCE(sum(pg_catalog.pg_total_relation_size(child.oid)), 0)::bigint AS total_bytes
                FROM relation_tree AS tree
                JOIN pg_catalog.pg_class AS child ON child.oid = tree.oid
                WHERE NOT EXISTS (
                    SELECT 1 FROM pg_catalog.pg_inherits AS i WHERE i.inhparent = child.oid
                )
            """, schema_name, table_name, timeout=clients.PG_QUERY_TIMEOUT_SECONDS)
            column = await c.fetchrow(_ARCHIVE_DATE_COLUMN_SQL + " AND a.attname = $3", schema_name, table_name, date_column,
                                     timeout=clients.PG_QUERY_TIMEOUT_SECONDS)
            if relation is None or column is None:
                raise ValueError("Choose a listed table and one of its supported date columns.")

            cast = {
                "date": "$1::date",
                "timestamp": "$1::date::timestamp",
                "timestamptz": "($1::date::timestamp AT TIME ZONE 'UTC')",
            }[column["data_type"]]
            quoted_table = f"{_quote_identifier(schema_name)}.{_quote_identifier(table_name)}"
            quoted_column = _quote_identifier(date_column)
            plan_json = await c.fetchval(
                f"EXPLAIN (FORMAT JSON) SELECT 1 FROM {quoted_table} WHERE {quoted_column} < {cast}",
                cutoff_date, timeout=clients.PG_QUERY_TIMEOUT_SECONDS,
            )
    except ValueError:
        raise
    except Exception as exc:
        logger.warning("Archive date estimate failed connection_id=%s error_type=%s", conn.id, type(exc).__name__)
        raise ConnectionError("Date-based estimate is unavailable for this table.") from None

    if isinstance(plan_json, str):
        plan_json = json.loads(plan_json)
    plan_rows = float(plan_json[0]["Plan"]["Plan Rows"])
    estimated_table_rows = float(relation["estimated_rows"])
    statistics_available = estimated_table_rows >= 0
    date_match_rows: Optional[int] = None
    archive_candidate_rows: Optional[int] = None
    archive_candidate_bytes: Optional[int] = None
    is_pinned = f"{schema_name}.{table_name}" in get_pinned_tables()
    if statistics_available:
        estimated_table_rows = max(0, round(estimated_table_rows))
        date_match_rows = min(estimated_table_rows, max(0, round(plan_rows)))
        table_bytes = int(relation["total_bytes"])
        archive_candidate_rows = 0 if is_pinned else date_match_rows
        archive_candidate_bytes = 0 if is_pinned else (
            round(table_bytes * date_match_rows / estimated_table_rows)
            if estimated_table_rows else 0
        )
    else:
        estimated_table_rows = -1
        table_bytes = int(relation["total_bytes"])
        if is_pinned:
            archive_candidate_rows = 0
            archive_candidate_bytes = 0

    return DateArchivePreviewResponse(
        database=conn.id,
        schema_name=schema_name,
        table_name=table_name,
        date_column=date_column,
        cutoff_date=cutoff_date,
        table_bytes=table_bytes,
        estimated_table_rows=int(estimated_table_rows) if statistics_available else None,
        estimated_date_match_rows=date_match_rows,
        estimated_archive_candidate_rows=archive_candidate_rows,
        estimated_archive_candidate_bytes=archive_candidate_bytes,
        is_pinned=is_pinned,
        statistics_available=statistics_available,
    )


# --- Fleet -----------------------------------------------------------------------------------

async def _probe_url(
    url: str, headers: Optional[dict[str, str]] = None,
) -> tuple[bool, Optional[int], Optional[int]]:
    start = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=2.5) as client:
            async with client.stream("GET", url, headers=headers) as response:
                status_code = response.status_code
        return (
            200 <= status_code < 400,
            max(1, int((time.monotonic() - start) * 1000)),
            status_code,
        )
    except Exception as exc:
        logger.debug("Fleet probe failed error_type=%s", type(exc).__name__)
        return False, None, None


async def _first_ok(*urls: str) -> tuple[bool, Optional[int]]:
    for url in urls:
        ok, latency, _ = await _probe_url(url)
        if ok:
            return ok, latency
    return False, None


FLEET_CATEGORY = {"database": "database", "storage": "edge", "email": "worker", "edge": "edge"}


@dataclass(frozen=True)
class PlatformAppTarget:
    id: str
    name: str
    port: int
    path: str
    host_header: Optional[str]
    url_key: str
    details: str
    category: str = "frontend"


# Published product entrypoints and backend health routes reachable through
# published ports or the product gateway. Paths come from Compose health checks
# and the gateway's declared Host routes. Private workers need app-side reporting.
PLATFORM_APP_TARGETS = [
    PlatformAppTarget("appsuite", "Zolexora AppSuite Client", 3070, "/", "localhost",
                      "PLATFORM_FLEET_APPSUITE_URL", "AppSuite client readiness through the gateway"),
    PlatformAppTarget("appsuite-team", "AppSuite Team Portal", 3070, "/", "team.localhost",
                      "PLATFORM_FLEET_APPSUITE_TEAM_URL", "AppSuite team portal readiness"),
    PlatformAppTarget("appsuite-api", "AppSuite API", 3070, "/health", "api.localhost",
                      "PLATFORM_FLEET_APPSUITE_API_URL", "AppSuite backend health route", "backend"),
    PlatformAppTarget("maun-kavach", "Maun Kavach", 3071, "/", "localhost",
                      "PLATFORM_FLEET_MAUN_KAVACH_URL", "Maun Kavach public application entrypoint"),
    PlatformAppTarget("maun-kavach-api", "Maun Kavach API", 3071, "/health", "api.localhost",
                      "PLATFORM_FLEET_MAUN_KAVACH_API_URL", "Maun Kavach backend health route", "backend"),
    PlatformAppTarget("ims", "Zolexora IMS", 3072, "/healthz", "localhost",
                      "PLATFORM_FLEET_IMS_URL", "IMS frontend health endpoint"),
    PlatformAppTarget("rento-easy", "Rento Easy Tenant Portal", 3076, "/", "tenant.localhost",
                      "PLATFORM_FLEET_RENTO_EASY_URL", "Rento Easy public application entrypoint"),
    PlatformAppTarget("rento-easy-admin", "Rento Easy Admin Portal", 3076, "/", "admin.localhost",
                      "PLATFORM_FLEET_RENTO_EASY_ADMIN_URL", "Rento Easy admin frontend readiness"),
    PlatformAppTarget("rento-easy-owner", "Rento Easy Owner Portal", 3076, "/", "owner.localhost",
                      "PLATFORM_FLEET_RENTO_EASY_OWNER_URL", "Rento Easy owner frontend readiness"),
    PlatformAppTarget("rento-easy-api", "Rento Easy API", 3076, "/docs", "api.localhost",
                      "PLATFORM_FLEET_RENTO_EASY_API_URL", "Rento Easy API Compose health route", "backend"),
    PlatformAppTarget("engage", "Zolexora Engage", 3077, "/", "localhost",
                      "PLATFORM_FLEET_ENGAGE_URL", "Engage application entrypoint"),
    PlatformAppTarget("engage-api", "Zolexora Engage API", 3077, "/api/healthz", "api.localhost",
                      "PLATFORM_FLEET_ENGAGE_API_URL", "Engage API Compose health route", "backend"),
    PlatformAppTarget("shop", "Zolexora Shop", 3079, "/", "shop.localhost",
                      "PLATFORM_FLEET_SHOP_URL", "Shop storefront entrypoint"),
    PlatformAppTarget("shop-admin", "Zolexora Shop Admin", 3079, "/", "admin.localhost",
                      "PLATFORM_FLEET_SHOP_ADMIN_URL", "Shop admin frontend readiness"),
    PlatformAppTarget("shop-seller", "Zolexora Shop Seller", 3079, "/", "seller.localhost",
                      "PLATFORM_FLEET_SHOP_SELLER_URL", "Shop seller frontend readiness"),
    PlatformAppTarget("shop-mahila", "Zolexora Mahila", 3079, "/", "mahila.localhost",
                      "PLATFORM_FLEET_SHOP_MAHILA_URL", "Mahila storefront readiness"),
    PlatformAppTarget("textile-care", "The Textile Care", 3080, "/", "localhost",
                      "PLATFORM_FLEET_TEXTILE_CARE_URL", "Textile Care application entrypoint"),
    PlatformAppTarget("textile-care-admin", "Textile Care Admin", 3080, "/", "admin.localhost",
                      "PLATFORM_FLEET_TEXTILE_CARE_ADMIN_URL", "Textile Care admin frontend readiness"),
    PlatformAppTarget("textile-care-seller", "Textile Care Seller", 3080, "/", "seller.localhost",
                      "PLATFORM_FLEET_TEXTILE_CARE_SELLER_URL", "Textile Care seller frontend readiness"),
    PlatformAppTarget("textile-care-api", "Textile Care API", 3080, "/api/v1/health", "api.localhost",
                      "PLATFORM_FLEET_TEXTILE_CARE_API_URL", "Textile Care backend Compose health route", "backend"),
    PlatformAppTarget("auth-service", "Auth Service", 3081, "/health", None,
                      "PLATFORM_FLEET_AUTH_SERVICE_URL", "AuthGuard health endpoint", "backend"),
    PlatformAppTarget("myaccount", "Zolexora MyAccount", 3082, "/healthz", "localhost",
                      "PLATFORM_FLEET_MYACCOUNT_URL", "MyAccount frontend health endpoint"),
    PlatformAppTarget("fleetcores", "FleetCores", 3090, "/", "localhost",
                      "PLATFORM_FLEET_FLEETCORES_URL", "FleetCores public application entrypoint"),
    PlatformAppTarget("fleetcores-admin", "FleetCores Admin", 3090, "/", "admin.localhost",
                      "PLATFORM_FLEET_FLEETCORES_ADMIN_URL", "FleetCores admin frontend readiness"),
    PlatformAppTarget("fleetcores-api", "FleetCores API", 4031, "/ready", None,
                      "PLATFORM_FLEET_FLEETCORES_API_URL", "FleetCores backend Compose readiness route", "backend"),
    PlatformAppTarget("zolexora-ai", "Zolexora AI", 3091, "/", "localhost",
                      "PLATFORM_FLEET_ZOLEXORA_AI_URL", "Zolexora AI application entrypoint"),
    PlatformAppTarget("zolexora-ai-api", "Zolexora AI API", 4090, "/health", None,
                      "PLATFORM_FLEET_ZOLEXORA_AI_API_URL", "Zolexora AI backend Compose health route", "backend"),
    PlatformAppTarget("ironclub", "Zolexora IronClub", 8085, "/health", "localhost",
                      "PLATFORM_FLEET_IRONCLUB_URL", "IronClub API health endpoint through its gateway", "backend"),
    PlatformAppTarget("erp", "Zolexora ERP", 8080, "/", "localhost",
                      "PLATFORM_FLEET_ERP_URL", "ERP application gateway entrypoint"),
    PlatformAppTarget("erp-backend", "Zolexora ERP Backend", 8000, "/", "localhost",
                      "PLATFORM_FLEET_ERP_BACKEND_URL", "ERP Frappe backend Compose health route", "backend"),
    PlatformAppTarget("clarityfi", "ClarityFi", 3110, "/healthz", "localhost",
                      "PLATFORM_FLEET_CLARITYFI_URL", "ClarityFi gateway health endpoint"),
    PlatformAppTarget("clarityfi-api", "ClarityFi API", 3110, "/api/healthz", "api.localhost",
                      "PLATFORM_FLEET_CLARITYFI_API_URL", "ClarityFi backend Compose health route", "backend"),
]


def _fleet_endpoint(target: PlatformAppTarget, in_docker: bool) -> Optional[tuple[str, str, Optional[dict[str, str]]]]:
    configured = os.environ.get(target.url_key, "").strip()
    if configured:
        try:
            parsed = urlsplit(configured)
            port = parsed.port  # validates numeric/range syntax
            hostname = parsed.hostname
        except ValueError:
            return None
        if (
            len(configured) > 1024
            or parsed.scheme not in {"http", "https"}
            or not hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
        ):
            return None

        hostname = hostname.lower()
        headers = None
        if in_docker and (hostname == "localhost" or hostname.endswith(".localhost")):
            netloc = "host.docker.internal" + (f":{port}" if port else "")
            request_url = urlunsplit((parsed.scheme, netloc, parsed.path, "", ""))
            headers = {"Host": target.host_header or hostname}
        elif not in_docker and hostname in {"localhost", "127.0.0.1"} and target.host_header:
            headers = {"Host": target.host_header}
        elif not in_docker and hostname == "host.docker.internal":
            netloc = "127.0.0.1" + (f":{port}" if port else "")
            request_url = urlunsplit((parsed.scheme, netloc, parsed.path, "", ""))
            headers = {"Host": target.host_header} if target.host_header else None
        else:
            request_url = configured
        return request_url, urlunsplit((parsed.scheme, parsed.netloc, "", "", "")), headers

    hostname = "host.docker.internal" if in_docker else "127.0.0.1"
    request_url = f"http://{hostname}:{target.port}{target.path}"
    display_host = target.host_header or "localhost"
    display_url = f"http://{display_host}:{target.port}{target.path}"
    headers = {"Host": target.host_header} if target.host_header else None
    return request_url, display_url, headers


async def fleet() -> FleetResponse:
    """Probe Admincore, every registered product entrypoint, and provider connections."""
    ts = now_iso()
    services: List[FleetService] = []
    if os.environ.get("ADMINCORE_IN_DOCKER") == "1":
        admin_targets = [
            ("admincore-gateway", "Admincore Gateway", "edge", "http://localhost:3095",
             ("http://nginx:80/healthz",), "nginx reverse proxy for /api and the UI"),
            ("admincore-frontend", "Admincore Frontend", "frontend", "http://localhost:3092",
             ("http://frontend:3000",), "Next.js admin console"),
            ("admincore-backend", "Admincore API", "backend", "http://localhost:4041/api",
             ("http://127.0.0.1:8000/api/health",), "FastAPI control plane"),
        ]
    else:
        # Local startup runs Next.js directly on 3095 and FastAPI on 4041.
        admin_targets = [
            ("admincore-frontend", "Admincore Frontend", "frontend", "http://localhost:3095",
             ("http://127.0.0.1:3095",), "Next.js admin console"),
            ("admincore-backend", "Admincore API", "backend", "http://localhost:4041/api",
             ("http://127.0.0.1:4041/api/health",), "FastAPI control plane"),
        ]

    in_docker = os.environ.get("ADMINCORE_IN_DOCKER") == "1"
    app_endpoints = [(target, _fleet_endpoint(target, in_docker)) for target in PLATFORM_APP_TARGETS]
    configured_app_endpoints = [(target, endpoint) for target, endpoint in app_endpoints if endpoint is not None]
    conns = await list_connections()
    admin_results, app_endpoint_results, connection_results = await asyncio.gather(
        _bounded_map(admin_targets, lambda target: _first_ok(*target[4])),
        _bounded_map(
            configured_app_endpoints,
            lambda item: _probe_url(item[1][0], item[1][2]),
            limit=16,
        ),
        clients.probe_all(conns),
    )

    for (sid, name, category, endpoint, _urls, details), (ok, latency) in zip(admin_targets, admin_results):
        services.append(FleetService(id=sid, name=name, category=category, environment="Platform Control Plane",
                                     host=name, endpoint=endpoint, status="operational" if ok else "degraded",
                                     latency_ms=latency, last_checked=ts, details=details))

    result_index = 0
    for target, endpoint in app_endpoints:
        if endpoint is None:
            services.append(FleetService(
                id=target.id, name=target.name, category="edge", environment="Platform Apps",
                host=target.name, endpoint=f"Infisical key: {target.url_key}", status="unconfigured",
                last_checked=ts, details=f"Set a valid health URL in Infisical key {target.url_key}.",
            ))
            continue
        ok, latency, status_code = app_endpoint_results[result_index]
        result_index += 1
        detail = target.details if ok else (
            f"{target.details}: HTTP {status_code}" if status_code is not None
            else f"{target.details}: endpoint unreachable"
        )
        services.append(FleetService(
            id=target.id, name=target.name, category=target.category, environment="Platform Apps",
            host=target.name, endpoint=endpoint[1], status="operational" if ok else "degraded",
            latency_ms=latency, last_checked=ts, details=detail,
        ))

    services.append(FleetService(
        id="postcread", name="Postcread", category="frontend", environment="Platform Apps",
        host="Applications/Postcread", endpoint="No deployment endpoint registered",
        status="unconfigured", last_checked=ts,
        details="The repository entry is a placeholder with no runnable app or Compose service.",
    ))

    for conn, p in zip(conns, connection_results):
        spec = PROVIDERS[conn.provider]
        status = "stopped" if conn.status == "DRAINING" else ("operational" if p.status == "healthy" else "degraded")
        services.append(FleetService(
            id=f"fleet-{conn.id}", name=conn.name, category=FLEET_CATEGORY[spec.category],
            environment="Connections", host=spec.label, endpoint=identifier(conn),
            status=status, latency_ms=p.latency_ms, last_checked=ts, details=p.detail,
        ))

    return FleetResponse(
        services=services, total_count=len(services),
        operational_count=sum(s.status == "operational" for s in services),
        degraded_count=sum(s.status == "degraded" for s in services),
        stopped_count=sum(s.status == "stopped" for s in services),
        unconfigured_count=sum(s.status == "unconfigured" for s in services), timestamp=ts,
    )


def identifier(conn: Connection) -> str:
    """Non-secret label for a connection: project ref, account, bucket or host."""
    if conn.error:
        return "keys missing in Infisical"
    c = conn.config
    if conn.provider == "supabase":
        return c["url"].split("//")[-1].split(".")[0]
    if conn.provider == "mongodb":
        rest = c["uri"].split("://", 1)[-1]  # drop scheme, then any user:password@
        host = rest.split("@")[-1].split("/")[0].split("?")[0]
        return f"{host} / {c['database']}"
    if conn.provider == "r2":
        return f"{c['account_id']} / {c['bucket']}"
    if conn.provider in ("cloudflare",):
        return c["account_id"]
    if conn.provider == "firebase":
        return c["project_id"]
    return c.get("sender_email") or conn.provider
