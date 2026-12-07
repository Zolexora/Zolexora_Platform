"""Email router across the email connections added in the panel (Resend -> Brevo -> SendGrid).

Each connection has a durable daily recipient count, reset at UTC midnight. A connection at the
90% threshold, DRAINING, or failing is skipped.
"""
import asyncio
import hashlib
import hmac
import json
import logging
import os
import re
import sqlite3
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Dict, List, Literal, Optional

import httpx
from pydantic import ValidationError
from pymongo.errors import DuplicateKeyError

from .. import clients
from ..connections import Connection, admin_data_dir, list_connections
from ..mailkeys import EMAIL_PRODUCT_KEYS
from ..schemas.email import (
    EmailDeliveryHealthResponse,
    EmailLogRecord,
    EmailLogsResponse,
    EmailProductHealth,
    ProductQuotaMetric,
    EmailQuotasResponse,
    EmailSendRequest,
    EmailSendResponse,
    ProviderQuotaMetric,
)

PROVIDER_ORDER = ["resend", "brevo", "sendgrid"]
# Conservative panel defaults. These are not live provider quota lookups.
DEFAULT_DAILY_LIMITS = {"resend": 100, "brevo": 300, "sendgrid": 100}
THROTTLE_PCT = 90.0
EMAIL_LOG_LIMIT = 10_000
WEBHOOK_EVENT_LIMIT = 100_000

RESERVATION_SECONDS = 300
PRODUCT_EMAIL_IDEMPOTENCY_SECONDS = 24 * 60 * 60
EMAIL_SEND_DEADLINE_SECONDS = 30
PRODUCT_EMAIL_DISPATCH_PROCESSING_SECONDS = 120
UNKNOWN_OUTCOME_NOTE = (
    "The provider may have accepted this email, but its response was ambiguous. "
    "Check the provider's activity log before retrying."
)
logger = logging.getLogger("admincore.email")


@dataclass(frozen=True)
class DispatchResult:
    outcome: Literal["accepted", "rejected", "unknown"]
    message_id: Optional[str] = None


@dataclass(frozen=True)
class ProductEmailDispatchClaim:
    status: Literal["claimed", "replay", "in_progress", "conflict", "limited"]
    reservation_id: Optional[str] = None
    response_json: Optional[str] = None


def _usage_db_path() -> Path:
    return admin_data_dir() / "email_usage.sqlite3"


@contextmanager
def _usage_db():
    path = _usage_db_path()
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    db = sqlite3.connect(path, timeout=5, isolation_level=None)
    try:
        db.execute("PRAGMA busy_timeout = 5000")
        db.execute("""
            CREATE TABLE IF NOT EXISTS email_quota_usage (
                connection_id TEXT NOT NULL,
                usage_date TEXT NOT NULL,
                recipients INTEGER NOT NULL CHECK (recipients >= 0),
                PRIMARY KEY (connection_id, usage_date)
            )
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS email_quota_reservations (
                id TEXT PRIMARY KEY,
                connection_id TEXT NOT NULL,
                usage_date TEXT NOT NULL,
                recipients INTEGER NOT NULL CHECK (recipients > 0),
                expires_at REAL NOT NULL
            )
        """)
        db.execute("""
            CREATE INDEX IF NOT EXISTS email_quota_reservations_lookup
            ON email_quota_reservations (connection_id, usage_date, expires_at)
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS email_product_dispatches (
                product TEXT NOT NULL,
                key_hash TEXT NOT NULL,
                request_fingerprint TEXT NOT NULL,
                created_at REAL NOT NULL,
                expires_at REAL NOT NULL,
                response_json TEXT,
                PRIMARY KEY (product, key_hash)
            )
        """)
        db.execute("""
            CREATE INDEX IF NOT EXISTS email_product_dispatches_expiry
            ON email_product_dispatches (expires_at)
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS email_logs (
                id TEXT PRIMARY KEY,
                product TEXT NOT NULL,
                provider TEXT NOT NULL,
                status TEXT NOT NULL,
                sent_at TEXT NOT NULL,
                payload TEXT NOT NULL,
                message_id TEXT,
                account TEXT
            )
        """)
        columns = {row[1] for row in db.execute("PRAGMA table_info(email_logs)")}
        if "message_id" not in columns:
            db.execute("ALTER TABLE email_logs ADD COLUMN message_id TEXT")
        if "account" not in columns:
            db.execute("ALTER TABLE email_logs ADD COLUMN account TEXT")
        for row_id, payload in db.execute(
            "SELECT id, payload FROM email_logs WHERE message_id IS NULL OR account IS NULL"
        ).fetchall():
            try:
                record = EmailLogRecord.model_validate_json(payload)
            except ValidationError as exc:
                logger.debug("Skipping invalid legacy email log id=%s error_type=%s", row_id, type(exc).__name__)
                continue
            db.execute(
                "UPDATE email_logs SET message_id = ?, account = ? WHERE id = ?",
                (record.message_id, record.account, row_id),
            )
        db.execute("CREATE INDEX IF NOT EXISTS email_logs_sent_at ON email_logs (sent_at DESC, id DESC)")
        db.execute("CREATE INDEX IF NOT EXISTS email_logs_product ON email_logs (product, sent_at DESC)")
        db.execute("CREATE INDEX IF NOT EXISTS email_logs_provider ON email_logs (provider, sent_at DESC)")
        db.execute("CREATE INDEX IF NOT EXISTS email_logs_status ON email_logs (status, sent_at DESC)")
        db.execute("CREATE INDEX IF NOT EXISTS email_logs_message ON email_logs (provider, account, message_id)")
        db.execute("""
            CREATE TABLE IF NOT EXISTS email_webhook_events (
                connection_id TEXT NOT NULL,
                event_id TEXT NOT NULL,
                message_id TEXT NOT NULL,
                event_type TEXT NOT NULL,
                affected_count INTEGER NOT NULL CHECK (affected_count > 0),
                bounce_reason TEXT,
                received_at TEXT NOT NULL,
                applied INTEGER NOT NULL DEFAULT 0 CHECK (applied IN (0, 1)),
                mirror_applied INTEGER NOT NULL DEFAULT 0 CHECK (mirror_applied IN (0, 1)),
                PRIMARY KEY (connection_id, event_id)
            )
        """)
        event_columns = {row[1] for row in db.execute("PRAGMA table_info(email_webhook_events)")}
        if "mirror_applied" not in event_columns:
            # Existing events were already processed by the pre-outbox mirror path.
            db.execute("ALTER TABLE email_webhook_events ADD COLUMN mirror_applied INTEGER NOT NULL DEFAULT 1")
        db.execute("""
            CREATE INDEX IF NOT EXISTS email_webhook_events_pending
            ON email_webhook_events (connection_id, message_id, applied)
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS email_mirror_outbox (
                id TEXT PRIMARY KEY,
                provider TEXT NOT NULL,
                account TEXT NOT NULL,
                message_id TEXT NOT NULL,
                payload TEXT NOT NULL,
                webhook_event_ids TEXT NOT NULL
            )
        """)
        db.execute("""
            CREATE INDEX IF NOT EXISTS email_mirror_outbox_message
            ON email_mirror_outbox (provider, account, message_id)
        """)
        os.chmod(path, 0o600)
        yield db
    finally:
        db.close()


def _store_email_log(
    record: EmailLogRecord, queue_for_mirror: bool,
) -> tuple[EmailLogRecord, list[str]]:
    with _usage_db() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute(
            "INSERT INTO email_logs (id, product, provider, status, sent_at, payload, message_id, account) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT (id) DO UPDATE SET product = excluded.product, provider = excluded.provider, "
            "status = excluded.status, sent_at = excluded.sent_at, payload = excluded.payload, "
            "message_id = excluded.message_id, account = excluded.account",
            (record.id, record.product, record.provider, record.status, record.sent_at,
             record.model_dump_json(), record.message_id, record.account),
        )
        pending_events = db.execute(
            "SELECT event_id, event_type, affected_count, bounce_reason FROM email_webhook_events "
            "WHERE connection_id = ? AND message_id = ? AND applied = 0 ORDER BY received_at, event_id",
            (record.account, record.message_id),
        ).fetchall()
        applied_event_ids = [event[0] for event in pending_events]
        for event_id, event_type, affected_count, bounce_reason in pending_events:
            record = _apply_resend_event(record, event_type, affected_count, bounce_reason)
            db.execute(
                "UPDATE email_webhook_events SET applied = 1 WHERE connection_id = ? AND event_id = ?",
                (record.account, event_id),
            )
            db.execute(
                "UPDATE email_logs SET status = ?, payload = ? WHERE id = ?",
                (record.status, record.model_dump_json(), record.id),
            )
        previous = db.execute(
            "SELECT webhook_event_ids FROM email_mirror_outbox WHERE id = ?", (record.id,),
        ).fetchone()
        if queue_for_mirror or previous:
            applied_event_ids = [row[0] for row in db.execute(
                "SELECT event_id FROM email_webhook_events "
                "WHERE connection_id = ? AND message_id = ? AND applied = 1",
                (record.account, record.message_id),
            ).fetchall()]
            if previous:
                applied_event_ids = sorted(set(applied_event_ids) | set(json.loads(previous[0])))
            db.execute(
                "INSERT INTO email_mirror_outbox "
                "(id, provider, account, message_id, payload, webhook_event_ids) VALUES (?, ?, ?, ?, ?, ?) "
                "ON CONFLICT (id) DO UPDATE SET provider = excluded.provider, account = excluded.account, "
                "message_id = excluded.message_id, payload = excluded.payload, "
                "webhook_event_ids = excluded.webhook_event_ids",
                (record.id, record.provider, record.account, record.message_id,
                 record.model_dump_json(), json.dumps(applied_event_ids)),
            )
        db.execute(
            "DELETE FROM email_logs WHERE id IN ("
            "SELECT id FROM email_logs ORDER BY sent_at DESC, id DESC LIMIT -1 OFFSET ?)",
            (EMAIL_LOG_LIMIT,),
        )
        db.execute(
            "DELETE FROM email_webhook_events WHERE applied = 1 AND message_id NOT IN "
            "(SELECT message_id FROM email_logs WHERE account = email_webhook_events.connection_id)"
        )
        db.commit()
    return record, applied_event_ids


def _apply_resend_event(
    record: EmailLogRecord,
    event_type: str,
    affected_count: int,
    bounce_reason: Optional[str],
) -> EmailLogRecord:
    count = min(max(1, affected_count), record.recipient_count)
    updates = {}
    if event_type == "email.delivered":
        delivered = min(record.recipient_count, record.delivered_count + count)
        updates["delivered_count"] = delivered
        terminal = delivered + record.bounced_count + record.complained_count + record.suppressed_count
        if record.complained_count:
            updates["status"] = "complained"
        elif record.suppressed_count:
            updates["status"] = "suppressed"
        elif terminal >= record.recipient_count:
            if delivered == record.recipient_count:
                updates["status"] = "delivered"
            elif record.bounced_count == record.recipient_count:
                updates["status"] = "bounced"
            else:
                updates["status"] = "partially_delivered"
    elif event_type == "email.bounced":
        bounced = min(record.recipient_count, record.bounced_count + count)
        updates["bounced_count"] = bounced
        if bounce_reason:
            updates["bounce_reason"] = bounce_reason
        terminal = record.delivered_count + bounced + record.complained_count + record.suppressed_count
        if record.complained_count:
            updates["status"] = "complained"
        elif record.suppressed_count:
            updates["status"] = "suppressed"
        elif terminal >= record.recipient_count:
            if bounced == record.recipient_count:
                updates["status"] = "bounced"
            elif record.delivered_count == record.recipient_count:
                updates["status"] = "delivered"
            else:
                updates["status"] = "partially_delivered"
    elif event_type == "email.complained":
        updates["complained_count"] = min(record.recipient_count, record.complained_count + count)
        updates["status"] = "complained"
    elif event_type == "email.suppressed":
        updates["suppressed_count"] = min(record.recipient_count, record.suppressed_count + count)
        updates["status"] = "suppressed"
    elif event_type == "email.delivery_delayed" and not (
        record.delivered_count or record.bounced_count or record.complained_count or record.suppressed_count
    ):
        updates["status"] = "delayed"
    elif event_type == "email.failed":
        updates["status"] = "failed"
    elif event_type == "email.opened":
        updates["opened"] = True
    elif event_type == "email.clicked":
        updates["clicked"] = True
    return record.model_copy(update=updates)


def _record_resend_event(
    connection_id: str,
    event_id: str,
    event_type: str,
    message_id: str,
    affected_count: int,
    bounce_reason: Optional[str],
) -> bool:
    with _usage_db() as db:
        db.execute("BEGIN IMMEDIATE")
        inserted = db.execute(
            "INSERT OR IGNORE INTO email_webhook_events "
            "(connection_id, event_id, message_id, event_type, affected_count, bounce_reason, received_at, mirror_applied) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
            (connection_id, event_id, message_id, event_type, affected_count, bounce_reason,
             datetime.now(timezone.utc).isoformat()),
        ).rowcount
        if not inserted:
            known_log = db.execute(
                "SELECT 1 FROM email_logs WHERE provider = 'resend' AND account = ? AND message_id = ? "
                "UNION ALL SELECT 1 FROM email_mirror_outbox "
                "WHERE provider = 'resend' AND account = ? AND message_id = ? LIMIT 1",
                (connection_id, message_id, connection_id, message_id),
            ).fetchone()
            db.commit()
            return known_log is not None
        db.execute(
            "DELETE FROM email_webhook_events WHERE rowid IN ("
            "SELECT rowid FROM email_webhook_events ORDER BY received_at DESC, rowid DESC "
            "LIMIT -1 OFFSET ?)",
            (WEBHOOK_EVENT_LIMIT,),
        )
        row = db.execute(
            "SELECT id, payload FROM email_logs WHERE provider = 'resend' AND account = ? AND message_id = ?",
            (connection_id, message_id),
        ).fetchone()
        outbox = None
        if row is None:
            outbox = db.execute(
                "SELECT id, payload, webhook_event_ids FROM email_mirror_outbox "
                "WHERE provider = 'resend' AND account = ? AND message_id = ?",
                (connection_id, message_id),
            ).fetchone()
            if outbox is None:
                db.commit()
                return False
            record_id, payload, previous_event_ids = outbox
            record = EmailLogRecord.model_validate_json(payload)
            event_ids = set(json.loads(previous_event_ids))
        else:
            record_id, payload = row
            record = EmailLogRecord.model_validate_json(payload)
            previous = db.execute(
                "SELECT webhook_event_ids FROM email_mirror_outbox WHERE id = ?", (record_id,),
            ).fetchone()
            event_ids = set(json.loads(previous[0])) if previous else set()

        pending_events = db.execute(
            "SELECT event_id, event_type, affected_count, bounce_reason FROM email_webhook_events "
            "WHERE connection_id = ? AND message_id = ? AND applied = 0 ORDER BY received_at, event_id",
            (connection_id, message_id),
        ).fetchall()
        for pending_id, pending_type, count, reason in pending_events:
            record = _apply_resend_event(record, pending_type, count, reason)
            db.execute(
                "UPDATE email_logs SET status = ?, payload = ? WHERE id = ?",
                (record.status, record.model_dump_json(), record_id),
            )
            db.execute(
                "UPDATE email_webhook_events SET applied = 1 WHERE connection_id = ? AND event_id = ?",
                (connection_id, pending_id),
            )
        event_ids.update(item[0] for item in db.execute(
            "SELECT event_id FROM email_webhook_events "
            "WHERE connection_id = ? AND message_id = ? AND applied = 1",
            (connection_id, message_id),
        ).fetchall())
        if outbox is not None:
            db.execute(
                "UPDATE email_mirror_outbox SET payload = ?, webhook_event_ids = ? WHERE id = ?",
                (record.model_dump_json(), json.dumps(sorted(event_ids)), record_id),
            )
        db.commit()
        return True


def _query_email_logs(
    query: Dict[str, str], page: int, limit: int, search: Optional[str] = None,
    from_date: Optional[date] = None, to_date: Optional[date] = None,
) -> tuple[List[EmailLogRecord], int]:
    filters = [(key, value) for key, value in query.items() if key in {"product", "provider", "status"}]
    conditions = [f"{key} = ?" for key, _ in filters]
    parameters = [value for _, value in filters]
    if from_date:
        conditions.append("sent_at >= ?")
        parameters.append(f"{from_date.isoformat()}T00:00:00+00:00")
    if to_date:
        conditions.append("sent_at < ?")
        parameters.append(f"{(to_date + timedelta(days=1)).isoformat()}T00:00:00+00:00")
    if search:
        conditions.append("(instr(lower(product), ?) > 0 OR instr(lower(provider), ?) > 0 "
                          "OR instr(lower(recipient), ?) > 0 OR instr(lower(subject), ?) > 0 "
                          "OR instr(lower(message_id), ?) > 0)")
        parameters.extend([search.lower()] * 5)
    where_sql = f" WHERE {' AND '.join(conditions)}" if conditions else ""
    offset = (page - 1) * limit
    with _usage_db() as db:
        rows = db.execute(
            f"SELECT payload FROM email_logs{where_sql} ORDER BY sent_at DESC, id DESC LIMIT ? OFFSET ?",
            (*parameters, limit, offset),
        ).fetchall()
        total = db.execute(f"SELECT COUNT(*) FROM email_logs{where_sql}", parameters).fetchone()[0]
    return [EmailLogRecord.model_validate_json(row[0]) for row in rows], int(total)


def _delivery_health_products(groups: dict[str, dict[str, int]]) -> list[EmailProductHealth]:
    products = []
    for product, counts in groups.items():
        reported = sum(counts[key] for key in (
            "delivered_recipients", "bounced_recipients", "complained_recipients", "suppressed_recipients",
        ))
        delivered_messages = counts["delivered_messages"]
        products.append(EmailProductHealth(
            product=product, **counts,
            delivery_rate_percent=round(counts["delivered_recipients"] / reported * 100, 1) if reported else None,
            bounce_rate_percent=round(counts["bounced_recipients"] / reported * 100, 1) if reported else None,
            open_rate_percent=round(counts["opened_messages"] / delivered_messages * 100, 1) if delivered_messages else None,
            click_rate_percent=round(counts["clicked_messages"] / delivered_messages * 100, 1) if delivered_messages else None,
        ))
    products.sort(key=lambda item: (-item.messages_sent, item.product))
    return products


def _email_delivery_health_sync() -> tuple[list[EmailProductHealth], int]:
    with _usage_db() as db:
        payloads = db.execute("SELECT id, payload FROM email_logs").fetchall()

    grouped: dict[str, dict[str, int]] = {}
    retained_count = 0
    accepted_statuses = {"sent", "delayed", "delivered", "bounced", "partially_delivered", "complained", "suppressed"}
    for row_id, payload in payloads:
        try:
            record = EmailLogRecord.model_validate_json(payload)
        except ValidationError as exc:
            logger.debug("Skipping invalid email log id=%s error_type=%s", row_id, type(exc).__name__)
            continue
        retained_count += 1
        counts = grouped.setdefault(record.product, {
            "messages_sent": 0, "messages_failed": 0, "messages_unknown": 0,
            "delivered_recipients": 0, "bounced_recipients": 0,
            "complained_recipients": 0, "suppressed_recipients": 0,
            "delivered_messages": 0, "opened_messages": 0, "clicked_messages": 0,
        })
        counts["messages_sent"] += record.status in accepted_statuses
        counts["messages_failed"] += record.status == "failed"
        counts["messages_unknown"] += record.status == "unknown"
        delivered = record.delivered_count or (record.recipient_count if record.status == "delivered" else 0)
        bounced = record.bounced_count or (record.recipient_count if record.status == "bounced" else 0)
        complained = record.complained_count or (record.recipient_count if record.status == "complained" else 0)
        suppressed = record.suppressed_count or (record.recipient_count if record.status == "suppressed" else 0)
        counts["delivered_recipients"] += delivered
        counts["bounced_recipients"] += bounced
        counts["complained_recipients"] += complained
        counts["suppressed_recipients"] += suppressed
        counts["delivered_messages"] += delivered > 0
        counts["opened_messages"] += record.opened
        counts["clicked_messages"] += record.clicked

    return _delivery_health_products(grouped), retained_count


def _mongo_delivery_health_pipeline() -> list[dict]:
    accepted_statuses = ["sent", "delayed", "delivered", "bounced", "partially_delivered", "complained", "suppressed"]

    def count_if(predicate: dict) -> dict:
        return {"$sum": {"$cond": [predicate, 1, 0]}}

    def recipient_count(field: str, status: str) -> dict:
        count = {"$ifNull": [f"${field}", 0]}
        fallback = {"$ifNull": ["$recipient_count", 1]}
        return {"$sum": {"$cond": [
            {"$gt": [count, 0]}, count,
            {"$cond": [{"$eq": ["$status", status]}, fallback, 0]},
        ]}}

    delivered_count = {"$ifNull": ["$delivered_count", 0]}
    return [{"$facet": {
        "products": [
            {"$group": {
                "_id": {"$ifNull": ["$product", "unknown"]},
                "messages_sent": count_if({"$in": ["$status", accepted_statuses]}),
                "messages_failed": count_if({"$eq": ["$status", "failed"]}),
                "messages_unknown": count_if({"$eq": ["$status", "unknown"]}),
                "delivered_recipients": recipient_count("delivered_count", "delivered"),
                "bounced_recipients": recipient_count("bounced_count", "bounced"),
                "complained_recipients": recipient_count("complained_count", "complained"),
                "suppressed_recipients": recipient_count("suppressed_count", "suppressed"),
                "delivered_messages": count_if({"$or": [
                    {"$gt": [delivered_count, 0]}, {"$eq": ["$status", "delivered"]},
                ]}),
                "opened_messages": count_if({"$eq": [{"$ifNull": ["$opened", False]}, True]}),
                "clicked_messages": count_if({"$eq": [{"$ifNull": ["$clicked", False]}, True]}),
            }},
            {"$sort": {"messages_sent": -1, "_id": 1}},
        ],
        "total": [{"$count": "count"}],
    }}]


async def _mongo_delivery_health(
    collection, mirror_pending_count: int,
) -> Optional[EmailDeliveryHealthResponse]:
    cursor = collection.aggregate(_mongo_delivery_health_pipeline(), maxTimeMS=5000)
    documents = await asyncio.wait_for(cursor.to_list(length=1), timeout=7.0)
    if not documents:
        return None
    result = documents[0]
    fields = (
        "messages_sent", "messages_failed", "messages_unknown", "delivered_recipients",
        "bounced_recipients", "complained_recipients", "suppressed_recipients",
        "delivered_messages", "opened_messages", "clicked_messages",
    )
    groups = {
        str(row["_id"]): {key: int(row.get(key, 0)) for key in fields}
        for row in result.get("products", [])
    }
    total = result.get("total", [])
    return EmailDeliveryHealthResponse(
        products=_delivery_health_products(groups),
        retained_log_count=int(total[0]["count"]) if total else 0,
        source="mongodb_mirror",
        mirror_pending_count=mirror_pending_count,
        timestamp=datetime.now(timezone.utc).isoformat(),
    )


async def get_email_delivery_health() -> EmailDeliveryHealthResponse:
    try:
        if (collection := await _log_collection()) is not None:
            await _bounded_mirror_drain(collection, limit=100)
            pending_count = await asyncio.to_thread(_email_mirror_outbox_count)
            if response := await _mongo_delivery_health(collection, pending_count):
                return response
    except Exception as exc:
        logger.warning("MongoDB delivery aggregation unavailable error_type=%s", type(exc).__name__)
    products, retained_count = await asyncio.to_thread(_email_delivery_health_sync)
    return EmailDeliveryHealthResponse(
        products=products, retained_log_count=retained_count,
        source="local_retained",
        mirror_pending_count=await asyncio.to_thread(_email_mirror_outbox_count),
        timestamp=datetime.now(timezone.utc).isoformat(),
    )


def _usage_date() -> str:
    return datetime.now(timezone.utc).date().isoformat()


def _settle_expired_reservations(db: sqlite3.Connection, usage_date: str, now: float) -> None:
    """Treat unfinished sends as accepted when their outcome can no longer be confirmed."""
    expired = db.execute(
        "SELECT connection_id, recipients FROM email_quota_reservations "
        "WHERE usage_date = ? AND expires_at <= ?",
        (usage_date, now),
    ).fetchall()
    for connection_id, recipients in expired:
        db.execute(
            "INSERT INTO email_quota_usage (connection_id, usage_date, recipients) VALUES (?, ?, ?) "
            "ON CONFLICT (connection_id, usage_date) DO UPDATE "
            "SET recipients = email_quota_usage.recipients + excluded.recipients",
            (connection_id, usage_date, recipients),
        )
    db.execute(
        "DELETE FROM email_quota_reservations WHERE usage_date < ? OR expires_at <= ?",
        (usage_date, now),
    )


def get_daily_usage(conn_id: str) -> int:
    usage_date = _usage_date()
    now = datetime.now(timezone.utc).timestamp()
    with _usage_db() as db:
        db.execute("BEGIN IMMEDIATE")
        _settle_expired_reservations(db, usage_date, now)
        db.execute("DELETE FROM email_quota_usage WHERE usage_date < ?", (usage_date,))
        row = db.execute(
            "SELECT recipients FROM email_quota_usage WHERE connection_id = ? AND usage_date = ?",
            (conn_id, usage_date),
        ).fetchone()
        accepted = int(row[0]) if row else 0
        pending = db.execute(
            "SELECT COALESCE(SUM(recipients), 0) FROM email_quota_reservations "
            "WHERE connection_id = ? AND usage_date = ?",
            (conn_id, usage_date),
        ).fetchone()[0]
        db.commit()
    return accepted + int(pending)


def set_daily_usage(conn_id: str, count: int) -> None:
    usage_date = _usage_date()
    with _usage_db() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute(
            "INSERT INTO email_quota_usage (connection_id, usage_date, recipients) VALUES (?, ?, ?) "
            "ON CONFLICT (connection_id, usage_date) DO UPDATE SET recipients = excluded.recipients",
            (conn_id, usage_date, max(0, count)),
        )
        db.commit()


def reset_daily_usage() -> None:
    with _usage_db() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM email_quota_usage")
        db.execute("DELETE FROM email_quota_reservations")
        db.commit()


def daily_limit(conn: Connection) -> int:
    value = conn.config.get("daily_limit", "")
    return int(value) if value.isdigit() and int(value) > 0 else DEFAULT_DAILY_LIMITS[conn.provider]


def usage_pct(conn: Connection) -> float:
    return round(get_daily_usage(conn.id) / daily_limit(conn) * 100, 2)


async def _reserve_daily_usage(conn: Connection, recipients: int) -> Optional[str]:
    """Reserve recipient slots atomically across requests and API processes."""
    return await asyncio.to_thread(
        _reserve_daily_usage_sync, conn.id, recipients, daily_limit(conn), int(THROTTLE_PCT),
    )


def _reserve_daily_usage_sync(
    conn_id: str, recipients: int, limit: int, threshold_pct: int = int(THROTTLE_PCT),
) -> Optional[str]:
    usage_date = _usage_date()
    now = datetime.now(timezone.utc).timestamp()
    with _usage_db() as db:
        db.execute("BEGIN IMMEDIATE")
        reservation_id = _reserve_daily_usage_in_transaction(
            db, conn_id, recipients, limit, threshold_pct, usage_date, now,
        )
        if reservation_id is None:
            db.rollback()
            return None
        db.commit()
    return reservation_id


def _reserve_daily_usage_in_transaction(
    db: sqlite3.Connection,
    conn_id: str,
    recipients: int,
    limit: int,
    threshold_pct: int,
    usage_date: str,
    now: float,
) -> Optional[str]:
    reservation_id = str(uuid.uuid4())
    threshold = max(1, limit * threshold_pct // 100)
    db.execute("DELETE FROM email_quota_usage WHERE usage_date < ?", (usage_date,))
    _settle_expired_reservations(db, usage_date, now)
    row = db.execute(
        "SELECT recipients FROM email_quota_usage WHERE connection_id = ? AND usage_date = ?",
        (conn_id, usage_date),
    ).fetchone()
    accepted = int(row[0]) if row else 0
    pending = int(db.execute(
        "SELECT COALESCE(SUM(recipients), 0) FROM email_quota_reservations "
        "WHERE connection_id = ? AND usage_date = ?",
        (conn_id, usage_date),
    ).fetchone()[0])
    if accepted + pending + recipients > threshold:
        return None
    db.execute(
        "INSERT INTO email_quota_reservations (id, connection_id, usage_date, recipients, expires_at) "
        "VALUES (?, ?, ?, ?, ?)",
        (reservation_id, conn_id, usage_date, recipients, now + RESERVATION_SECONDS),
    )
    return reservation_id


async def claim_product_email_dispatch(
    product: str,
    idempotency_key: str,
    request_payload: dict,
    recipients: int,
    daily_limit: int,
) -> ProductEmailDispatchClaim:
    """Atomically replay or claim a product send and reserve its recipient quota."""
    return await asyncio.to_thread(
        _claim_product_email_dispatch_sync,
        product, idempotency_key, request_payload, recipients, daily_limit,
    )


def _claim_product_email_dispatch_sync(
    product: str,
    idempotency_key: str,
    request_payload: dict,
    recipients: int,
    daily_limit: int,
) -> ProductEmailDispatchClaim:
    key_hash = hashlib.sha256(idempotency_key.encode("utf-8")).hexdigest()
    canonical_payload = json.dumps(request_payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    fingerprint = hmac.new(
        idempotency_key.encode("utf-8"), canonical_payload.encode("utf-8"), hashlib.sha256,
    ).hexdigest()
    now = datetime.now(timezone.utc).timestamp()
    usage_date = datetime.fromtimestamp(now, timezone.utc).date().isoformat()
    with _usage_db() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM email_product_dispatches WHERE expires_at <= ?", (now,))
        existing = db.execute(
            "SELECT request_fingerprint, response_json, created_at FROM email_product_dispatches "
            "WHERE product = ? AND key_hash = ?",
            (product, key_hash),
        ).fetchone()
        if existing:
            if not hmac.compare_digest(existing[0], fingerprint):
                db.commit()
                return ProductEmailDispatchClaim("conflict")
            if existing[1] is None:
                if now - existing[2] >= PRODUCT_EMAIL_DISPATCH_PROCESSING_SECONDS:
                    response_json = _unknown_product_email_response(existing[2]).model_dump_json()
                    db.execute(
                        "UPDATE email_product_dispatches SET response_json = ? "
                        "WHERE product = ? AND key_hash = ? AND response_json IS NULL",
                        (response_json, product, key_hash),
                    )
                    db.commit()
                    return ProductEmailDispatchClaim("replay", response_json=response_json)
                db.commit()
                return ProductEmailDispatchClaim("in_progress")
            db.commit()
            return ProductEmailDispatchClaim("replay", response_json=existing[1])

        reservation_id = _reserve_daily_usage_in_transaction(
            db, f"product:{product}", recipients, daily_limit, 100, usage_date, now,
        )
        if reservation_id is None:
            db.rollback()
            return ProductEmailDispatchClaim("limited")
        db.execute(
            "INSERT INTO email_product_dispatches "
            "(product, key_hash, request_fingerprint, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
            (product, key_hash, fingerprint, now, now + PRODUCT_EMAIL_IDEMPOTENCY_SECONDS),
        )
        db.commit()
    return ProductEmailDispatchClaim("claimed", reservation_id=reservation_id)


def _unknown_product_email_response(created_at: float) -> EmailSendResponse:
    return EmailSendResponse(
        success=False,
        message_id=f"unknown_{uuid.uuid4().hex}",
        provider_used=None,
        account_used="unknown",
        status="unknown",
        attempt_count=0,
        timestamp=datetime.fromtimestamp(created_at, timezone.utc).isoformat(),
        detail=UNKNOWN_OUTCOME_NOTE,
    )


async def complete_product_email_dispatch(
    product: str, idempotency_key: str, response: EmailSendResponse,
) -> None:
    await asyncio.to_thread(
        _complete_product_email_dispatch_sync, product, idempotency_key, response.model_dump_json(),
    )


def _complete_product_email_dispatch_sync(product: str, idempotency_key: str, response_json: str) -> None:
    key_hash = hashlib.sha256(idempotency_key.encode("utf-8")).hexdigest()
    with _usage_db() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute(
            "UPDATE email_product_dispatches SET response_json = ? "
            "WHERE product = ? AND key_hash = ? AND response_json IS NULL",
            (response_json, product, key_hash),
        )
        db.commit()


async def _finish_daily_usage(reservation_id: str, accepted: bool) -> None:
    await asyncio.to_thread(_finish_daily_usage_sync, reservation_id, accepted)


async def finish_product_daily_usage(reservation_id: str, accepted: bool) -> None:
    await _finish_daily_usage(reservation_id, accepted)


def _finish_daily_usage_sync(reservation_id: str, accepted: bool) -> None:
    with _usage_db() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT connection_id, usage_date, recipients FROM email_quota_reservations WHERE id = ?",
            (reservation_id,),
        ).fetchone()
        if row is None:
            db.rollback()
            return
        connection_id, usage_date, recipients = row
        if accepted:
            db.execute(
                "INSERT INTO email_quota_usage (connection_id, usage_date, recipients) VALUES (?, ?, ?) "
                "ON CONFLICT (connection_id, usage_date) DO UPDATE "
                "SET recipients = email_quota_usage.recipients + excluded.recipients",
                (connection_id, usage_date, recipients),
            )
        db.execute("DELETE FROM email_quota_reservations WHERE id = ?", (reservation_id,))
        db.commit()


async def email_connections() -> List[Connection]:
    conns = await list_connections(category="email")
    return sorted(conns, key=lambda c: PROVIDER_ORDER.index(c.provider))  # stable: name order kept


async def get_provider_quotas() -> EmailQuotasResponse:
    metrics = []
    for conn in await email_connections():
        limit = daily_limit(conn)
        used = await asyncio.to_thread(get_daily_usage, conn.id)
        percentage = round(used / limit * 100, 2)
        metrics.append(ProviderQuotaMetric(
            provider=conn.provider, account_id=conn.id, name=conn.name, daily_limit=limit, daily_used=used,
            remaining_today=max(0, limit - used), usage_percentage=percentage,
            is_throttled=percentage >= THROTTLE_PCT,
        ))
    product_metrics = []
    for product, credential in sorted(EMAIL_PRODUCT_KEYS.items()):
        used = await asyncio.to_thread(get_daily_usage, f"product:{product}")
        percentage = round(used / credential.daily_limit * 100, 2)
        product_metrics.append(ProductQuotaMetric(
            product=product,
            daily_limit=credential.daily_limit,
            daily_used=used,
            remaining_today=max(0, credential.daily_limit - used),
            usage_percentage=percentage,
            is_throttled=used >= credential.daily_limit,
        ))
    return EmailQuotasResponse(
        providers=metrics, products=product_metrics,
        timestamp=datetime.now(timezone.utc).isoformat(),
    )


async def _log_collection():
    for conn in await list_connections(provider="mongodb"):
        if not conn.error and conn.config.get("email_log_collection"):
            return clients.mongo_db(conn)[conn.config["email_log_collection"]]
    return None


def _email_mirror_outbox_rows(
    record_id: Optional[str] = None,
    connection_id: Optional[str] = None,
    message_id: Optional[str] = None,
    limit: int = 100,
) -> list[tuple[str, str, str]]:
    conditions = []
    parameters: list[object] = []
    if record_id is not None:
        conditions.append("id = ?")
        parameters.append(record_id)
    if connection_id is not None:
        conditions.append("account = ?")
        parameters.append(connection_id)
    if message_id is not None:
        conditions.append("message_id = ?")
        parameters.append(message_id)
    where = f" WHERE {' AND '.join(conditions)}" if conditions else ""
    with _usage_db() as db:
        rows = db.execute(
            "SELECT id, payload, webhook_event_ids FROM email_mirror_outbox" + where + " ORDER BY id LIMIT ?",
            (*parameters, limit),
        ).fetchall()
    return rows


def _queue_email_mirror_log_sync(connection_id: str, message_id: str) -> Optional[str]:
    with _usage_db() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT id, payload, provider FROM email_logs "
            "WHERE provider = 'resend' AND account = ? AND message_id = ?",
            (connection_id, message_id),
        ).fetchone()
        if row is None:
            db.commit()
            return None
        record_id, payload, provider = row
        applied_event_ids = [item[0] for item in db.execute(
            "SELECT event_id FROM email_webhook_events "
            "WHERE connection_id = ? AND message_id = ? AND applied = 1",
            (connection_id, message_id),
        ).fetchall()]
        previous = db.execute(
            "SELECT webhook_event_ids FROM email_mirror_outbox WHERE id = ?", (record_id,),
        ).fetchone()
        if previous:
            applied_event_ids = sorted(set(applied_event_ids) | set(json.loads(previous[0])))
        db.execute(
            "INSERT INTO email_mirror_outbox "
            "(id, provider, account, message_id, payload, webhook_event_ids) VALUES (?, ?, ?, ?, ?, ?) "
            "ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, "
            "webhook_event_ids = excluded.webhook_event_ids",
            (record_id, provider, connection_id, message_id, payload, json.dumps(applied_event_ids)),
        )
        db.commit()
    return record_id


def _email_mirror_outbox_entry(record_id: str) -> Optional[tuple[str, str]]:
    with _usage_db() as db:
        return db.execute(
            "SELECT payload, webhook_event_ids FROM email_mirror_outbox WHERE id = ?", (record_id,),
        ).fetchone()


def _delete_email_mirror_outbox(record_id: str, payload: str, event_ids: str) -> bool:
    with _usage_db() as db:
        cursor = db.execute(
            "DELETE FROM email_mirror_outbox WHERE id = ? AND payload = ? AND webhook_event_ids = ?",
            (record_id, payload, event_ids),
        )
        return bool(cursor.rowcount)


def _email_mirror_outbox_count() -> int:
    with _usage_db() as db:
        log_count = db.execute("SELECT COUNT(*) FROM email_mirror_outbox").fetchone()[0]
        event_count = db.execute(
            "SELECT COUNT(*) FROM email_webhook_events AS event "
            "WHERE event.mirror_applied = 0 AND NOT EXISTS ("
            "SELECT 1 FROM email_mirror_outbox AS log "
            "WHERE log.account = event.connection_id AND log.message_id = event.message_id)"
        ).fetchone()[0]
    return int(log_count + event_count)


def _pending_email_mirror_events(
    limit: int = 100,
    connection_id: Optional[str] = None,
    message_id: Optional[str] = None,
) -> list[tuple[str, str, str, str, int, Optional[str]]]:
    conditions = [
        "event.mirror_applied = 0",
        "NOT EXISTS (SELECT 1 FROM email_mirror_outbox AS log "
        "WHERE log.account = event.connection_id AND log.message_id = event.message_id)",
    ]
    parameters: list[object] = []
    if connection_id is not None:
        conditions.append("event.connection_id = ?")
        parameters.append(connection_id)
    if message_id is not None:
        conditions.append("event.message_id = ?")
        parameters.append(message_id)
    with _usage_db() as db:
        return db.execute(
            "SELECT event.connection_id, event.event_id, event.event_type, event.message_id, "
            "event.affected_count, event.bounce_reason FROM email_webhook_events AS event "
            "WHERE " + " AND ".join(conditions) + " "
            "ORDER BY event.received_at, event.event_id LIMIT ?",
            (*parameters, limit),
        ).fetchall()


def _mark_email_mirror_events(
    connection_id: str, message_id: str, event_ids: list[str],
) -> None:
    if not event_ids:
        return
    with _usage_db() as db:
        db.executemany(
            "UPDATE email_webhook_events SET mirror_applied = 1 "
            "WHERE connection_id = ? AND message_id = ? AND event_id = ?",
            [(connection_id, message_id, event_id) for event_id in event_ids],
        )


async def _sync_mirrored_outbox_entry(collection, record_id: str) -> None:
    for _ in range(5):
        state = await asyncio.to_thread(_email_mirror_outbox_entry, record_id)
        if state is None:
            return
        payload, serialized_event_ids = state
        record = EmailLogRecord.model_validate_json(payload)
        event_ids = json.loads(serialized_event_ids)
        document = await collection.find_one({"id": record_id})
        if document is None:
            initial = {
                "_id": record_id,
                **record.model_dump(),
                "webhook_event_ids": event_ids,
                "webhook_version": 0,
            }
            try:
                await collection.insert_one(initial)
            except DuplicateKeyError:
                continue
            await asyncio.to_thread(_mark_email_mirror_events, record.account, record.message_id, event_ids)
            if await asyncio.to_thread(
                _delete_email_mirror_outbox, record_id, payload, serialized_event_ids,
            ):
                return
            continue

        mongo_event_ids = set(document.get("webhook_event_ids", []))
        if not mongo_event_ids.issubset(event_ids):
            logger.warning("MongoDB email mirror has events missing from local outbox id=%s", record_id)
            return
        mongo_record = EmailLogRecord.model_validate(document)
        if mongo_record.model_dump() == record.model_dump() and mongo_event_ids == set(event_ids):
            await asyncio.to_thread(_mark_email_mirror_events, record.account, record.message_id, event_ids)
            if await asyncio.to_thread(
                _delete_email_mirror_outbox, record_id, payload, serialized_event_ids,
            ):
                return
            continue
        version = document.get("webhook_version")
        version_filter = {"webhook_version": version} if "webhook_version" in document else {
            "webhook_version": {"$exists": False}
        }
        next_version = version + 1 if isinstance(version, int) and not isinstance(version, bool) else 1
        result = await collection.update_one(
            {"_id": document["_id"], **version_filter},
            {"$set": {
                **record.model_dump(),
                "webhook_event_ids": event_ids,
                "webhook_version": next_version,
            }},
        )
        if result.modified_count:
            await asyncio.to_thread(_mark_email_mirror_events, record.account, record.message_id, event_ids)
            if await asyncio.to_thread(
                _delete_email_mirror_outbox, record_id, payload, serialized_event_ids,
            ):
                return
    logger.warning("MongoDB email mirror outbox contention id=%s", record_id)


async def _drain_email_mirror(
    collection,
    record_id: Optional[str] = None,
    connection_id: Optional[str] = None,
    message_id: Optional[str] = None,
    limit: int = 100,
) -> None:
    rows = await asyncio.to_thread(
        _email_mirror_outbox_rows, record_id, connection_id, message_id, limit,
    )
    for row_id, _, _ in rows:
        await _sync_mirrored_outbox_entry(collection, row_id)
    pending_events = await asyncio.to_thread(
        _pending_email_mirror_events, limit, connection_id, message_id,
    )
    for event_connection_id, event_id, event_type, event_message_id, count, reason in pending_events:
        if await _mirror_resend_event(
            collection, event_connection_id, event_id, event_type, event_message_id, count, reason,
        ):
            await asyncio.to_thread(
                _mark_email_mirror_events, event_connection_id, event_message_id, [event_id],
            )


async def _bounded_mirror_drain(collection, **filters) -> None:
    try:
        await asyncio.wait_for(_drain_email_mirror(collection, **filters), timeout=2.0)
    except asyncio.TimeoutError:
        logger.warning("MongoDB email mirror drain exceeded its two-second request budget")


async def archive_log_record(record: EmailLogRecord) -> None:
    """Persists bounded local history and mirrors it to MongoDB when configured."""
    collection = None
    try:
        collection = await _log_collection()
    except Exception as exc:
        logger.warning("Could not resolve MongoDB email mirror error_type=%s", type(exc).__name__)
    locally_saved = False
    try:
        record, _ = await asyncio.to_thread(_store_email_log, record, collection is not None)
        locally_saved = True
    except Exception as exc:
        logger.error("Could not persist email log id=%s error_type=%s", record.id, type(exc).__name__)

    if collection is not None:
        try:
            if locally_saved:
                await _bounded_mirror_drain(collection, record_id=record.id)
            else:
                document = {"_id": record.id, **record.model_dump(), "webhook_event_ids": [], "webhook_version": 0}
                await collection.update_one({"id": record.id}, {"$setOnInsert": document}, upsert=True)
        except Exception as exc:
            logger.warning("Could not mirror email log id=%s error_type=%s", record.id, type(exc).__name__)


async def record_resend_webhook(
    connection_id: str,
    event_id: str,
    event_type: str,
    message_id: str,
    affected_count: int,
    bounce_reason: Optional[str],
) -> None:
    await asyncio.to_thread(
        _record_resend_event, connection_id, event_id, event_type,
        message_id, affected_count, bounce_reason,
    )
    try:
        if (collection := await _log_collection()) is not None:
            await asyncio.to_thread(_queue_email_mirror_log_sync, connection_id, message_id)
            await _bounded_mirror_drain(collection, connection_id=connection_id, message_id=message_id)
    except Exception as exc:
        logger.warning("Could not mirror Resend webhook event error_type=%s", type(exc).__name__)


async def _mirror_resend_event(
    collection,
    connection_id: str,
    event_id: str,
    event_type: str,
    message_id: str,
    affected_count: int,
    bounce_reason: Optional[str],
) -> bool:
    query = {"provider": "resend", "account": connection_id, "message_id": message_id}
    for _ in range(5):
        document = await collection.find_one(query)
        if document is None:
            return False
        if event_id in document.get("webhook_event_ids", []):
            return True
        record = EmailLogRecord.model_validate(document)
        updated = _apply_resend_event(record, event_type, affected_count, bounce_reason)
        version = document.get("webhook_version")
        version_filter = {"webhook_version": version} if "webhook_version" in document else {
            "webhook_version": {"$exists": False}
        }
        next_version = version + 1 if isinstance(version, int) and not isinstance(version, bool) else 1
        result = await collection.update_one(
            {"_id": document["_id"], **version_filter},
            {
                "$set": {**updated.model_dump(), "webhook_version": next_version},
                "$addToSet": {"webhook_event_ids": event_id},
            },
        )
        if result.modified_count:
            return True
    logger.warning(
        "MongoDB Resend event update contention connection_id=%s message_id=%s",
        connection_id, message_id,
    )
    return False


def _rejected_or_unknown(status_code: int) -> DispatchResult:
    # A timeout or server error may happen after a provider accepted the request.
    if status_code == 408 or status_code >= 500:
        return DispatchResult("unknown")
    return DispatchResult("rejected")


async def _dispatch(conn: Connection, request: EmailSendRequest) -> DispatchResult:
    """Sends once through one connection and distinguishes safe failover from ambiguity."""
    key = conn.config["api_key"]
    sender = request.sender_email or conn.config.get("sender_email")
    if not sender:
        raise ValueError("Sender email must be set on the request or provider connection.")
    async with httpx.AsyncClient(timeout=10.0, follow_redirects=False) as client:
        if conn.provider == "resend":
            resp = await client.post("https://api.resend.com/emails", headers={"Authorization": f"Bearer {key}"},
                                     json={"from": sender, "to": request.to, "subject": request.subject,
                                           **({"html": request.html_content} if request.html_content else {}),
                                           **({"text": request.text_content} if request.text_content else {})})
            if not 200 <= resp.status_code < 300:
                logger.warning("Email provider returned non-success status provider=resend connection_id=%s status_code=%s", conn.id, resp.status_code)
                return _rejected_or_unknown(resp.status_code)
            try:
                response = resp.json()
            except ValueError:
                return DispatchResult("unknown")
            message_id = response.get("id") if isinstance(response, dict) else None
            return DispatchResult("accepted", message_id) if isinstance(message_id, str) and message_id else DispatchResult("unknown")
        if conn.provider == "brevo":
            resp = await client.post("https://api.brevo.com/v3/smtp/email", headers={"api-key": key}, json={
                "sender": {"name": request.sender_name, "email": sender},
                "to": [{"email": a} for a in request.to], "subject": request.subject,
                **({"htmlContent": request.html_content} if request.html_content else {}),
                **({"textContent": request.text_content} if request.text_content else {})})
            if not 200 <= resp.status_code < 300:
                logger.warning("Email provider returned non-success status provider=brevo connection_id=%s status_code=%s", conn.id, resp.status_code)
                return _rejected_or_unknown(resp.status_code)
            try:
                response = resp.json()
            except ValueError:
                return DispatchResult("unknown")
            message_id = response.get("messageId") if isinstance(response, dict) else None
            return DispatchResult("accepted", message_id) if isinstance(message_id, str) and message_id else DispatchResult("unknown")
        content = []
        if request.text_content:
            content.append({"type": "text/plain", "value": request.text_content})
        if request.html_content:
            content.append({"type": "text/html", "value": request.html_content})
        resp = await client.post("https://api.sendgrid.com/v3/mail/send", headers={"Authorization": f"Bearer {key}"}, json={
            "personalizations": [{"to": [{"email": a} for a in request.to]}], "from": {"email": sender},
            "subject": request.subject, "content": content})
        if not 200 <= resp.status_code < 300:
            logger.warning("Email provider returned non-success status provider=sendgrid connection_id=%s status_code=%s", conn.id, resp.status_code)
            return _rejected_or_unknown(resp.status_code)
        return DispatchResult("accepted")


async def send_email(request: EmailSendRequest) -> EmailSendResponse:
    now = datetime.now(timezone.utc).isoformat()
    attempts = 0
    recipient_count = len(request.to)
    loop = asyncio.get_running_loop()
    deadline = loop.time() + EMAIL_SEND_DEADLINE_SECONDS
    for conn in await email_connections():
        remaining = deadline - loop.time()
        if remaining <= 0:
            break
        if conn.error or conn.status != "ACTIVE":
            continue
        reservation_id = await _reserve_daily_usage(conn, recipient_count)
        if reservation_id is None:
            continue
        attempts += 1
        charge_quota = False
        try:
            try:
                async with asyncio.timeout(min(10.0, remaining)):
                    result = await _dispatch(conn, request)
            except TimeoutError:
                logger.warning(
                    "Email dispatch reached its bounded deadline provider=%s connection_id=%s",
                    conn.provider, conn.id,
                )
                result = DispatchResult("unknown")
            except asyncio.CancelledError:
                charge_quota = True
                request_ref = f"unknown_{uuid.uuid4().hex}"
                try:
                    await asyncio.shield(archive_log_record(EmailLogRecord(
                        id=str(uuid.uuid4()), message_id=request_ref, provider=conn.provider, account=conn.id,
                        product=request.product, recipient=request.to[0], recipient_count=recipient_count,
                        subject=request.subject, status="unknown", sent_at=now, outcome_note=UNKNOWN_OUTCOME_NOTE,
                    )))
                except Exception as exc:
                    logger.error(
                        "Could not record cancelled email dispatch as unknown connection_id=%s error_type=%s",
                        conn.id, type(exc).__name__,
                    )
                raise
            except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout, ValueError, KeyError) as exc:
                logger.warning(
                    "Email dispatch was not submitted provider=%s connection_id=%s error_type=%s",
                    conn.provider, conn.id, type(exc).__name__,
                )
                result = DispatchResult("rejected")
            except httpx.HTTPError as exc:
                logger.warning(
                    "Email dispatch outcome is ambiguous provider=%s connection_id=%s error_type=%s",
                    conn.provider, conn.id, type(exc).__name__,
                )
                result = DispatchResult("unknown")
            except Exception as exc:
                logger.error(
                    "Unexpected email dispatch error provider=%s connection_id=%s error_type=%s",
                    conn.provider, conn.id, type(exc).__name__,
                )
                result = DispatchResult("unknown")
            if result.outcome == "rejected":
                continue
            if result.outcome == "unknown":
                charge_quota = True
                request_ref = f"unknown_{uuid.uuid4().hex}"
                await archive_log_record(EmailLogRecord(
                    id=str(uuid.uuid4()), message_id=request_ref, provider=conn.provider, account=conn.id,
                    product=request.product, recipient=request.to[0], recipient_count=recipient_count,
                    subject=request.subject, status="unknown", sent_at=now, outcome_note=UNKNOWN_OUTCOME_NOTE,
                ))
                return EmailSendResponse(
                    success=False, message_id=request_ref, provider_used=conn.provider, account_used=conn.id,
                    status="unknown", attempt_count=attempts, timestamp=now, detail=UNKNOWN_OUTCOME_NOTE,
                )
            charge_quota = True
            message_id = result.message_id or f"accepted_{uuid.uuid4().hex}"
            await archive_log_record(EmailLogRecord(
                id=str(uuid.uuid4()), message_id=message_id, provider=conn.provider, account=conn.id,
                product=request.product, recipient=request.to[0], recipient_count=recipient_count,
                subject=request.subject, status="sent", sent_at=now))
            return EmailSendResponse(success=True, message_id=message_id, provider_used=conn.provider,
                                     account_used=conn.id, status="sent", attempt_count=attempts, timestamp=now)
        finally:
            try:
                await _finish_daily_usage(reservation_id, charge_quota)
            except Exception as exc:
                logger.error(
                    "Could not finalize email quota reservation connection_id=%s error_type=%s",
                    conn.id, type(exc).__name__,
                )

    failed_id = f"failed_{uuid.uuid4().hex[:8]}"
    await archive_log_record(EmailLogRecord(
        id=str(uuid.uuid4()), message_id=failed_id, provider="none", account="none", product=request.product,
        recipient=request.to[0], recipient_count=recipient_count, subject=request.subject, status="failed", sent_at=now,
        bounce_reason="No email connection delivered: none added, all draining or over 90% of their daily limit, or all failed."))
    return EmailSendResponse(success=False, message_id=failed_id, provider_used=None, account_used="none",
                             status="failed", attempt_count=attempts, timestamp=now)


async def query_email_logs(
    product: Optional[str] = None, provider: Optional[str] = None, status: Optional[str] = None,
    search: Optional[str] = None, from_date: Optional[date] = None, to_date: Optional[date] = None,
    page: int = 1, limit: int = 50,
) -> EmailLogsResponse:
    query = {k: v for k, v in (("product", product), ("provider", provider), ("status", status)) if v}
    from_at = f"{from_date.isoformat()}T00:00:00+00:00" if from_date else None
    until_at = f"{(to_date + timedelta(days=1)).isoformat()}T00:00:00+00:00" if to_date else None
    try:
        collection = await _log_collection()
        if collection is not None:
            mongo_query: dict = dict(query)
            sent_at: dict[str, str] = {}
            if from_at:
                sent_at["$gte"] = from_at
            if until_at:
                sent_at["$lt"] = until_at
            if sent_at:
                mongo_query["sent_at"] = sent_at
            if search:
                mongo_query["$or"] = [
                    {field: {"$regex": re.escape(search), "$options": "i"}}
                    for field in ("product", "provider", "recipient", "subject", "message_id")
                ]
            cursor = (
                collection.find(mongo_query)
                .sort([("sent_at", -1), ("id", -1)])
                .skip((page - 1) * limit)
                .limit(limit)
                .max_time_ms(5000)
            )
            rows, total = await asyncio.wait_for(asyncio.gather(
                cursor.to_list(length=limit),
                collection.count_documents(mongo_query, maxTimeMS=5000),
            ), timeout=7.0)
            records = []
            for doc in rows:
                doc.pop("_id", None)
                records.append(EmailLogRecord.model_validate(doc))
            return EmailLogsResponse(
                logs=records, total=int(total), page=page, limit=limit,
                source="mongodb_mirror",
                mirror_pending_count=await asyncio.to_thread(_email_mirror_outbox_count),
            )
    except Exception as exc:
        logger.warning("MongoDB email history unavailable error_type=%s; using local retention", type(exc).__name__)
    try:
        records, total = await asyncio.to_thread(
            _query_email_logs, query, page, limit, search, from_date, to_date,
        )
        return EmailLogsResponse(
            logs=records, total=total, page=page, limit=limit,
            source="local_retained",
            mirror_pending_count=await asyncio.to_thread(_email_mirror_outbox_count),
        )
    except Exception as exc:
        logger.error("Local email history unavailable error_type=%s", type(exc).__name__)
        raise
