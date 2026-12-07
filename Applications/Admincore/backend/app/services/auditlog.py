"""Durable, content-free audit events for Admincore admin actions."""
import asyncio
import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

from ..connections import admin_data_dir
from ..schemas.auditlog import AdminAuditEvent, AdminAuditResponse

AUDIT_EVENT_LIMIT = 10_000


def _database_path() -> Path:
    return admin_data_dir() / "admin_audit.sqlite3"


@contextmanager
def _database() -> Iterator[sqlite3.Connection]:
    path = _database_path()
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    db = sqlite3.connect(path, timeout=5, isolation_level=None)
    try:
        db.execute("PRAGMA busy_timeout = 5000")
        db.execute("""
            CREATE TABLE IF NOT EXISTS admin_audit_events (
                id TEXT PRIMARY KEY,
                actor_id TEXT NOT NULL,
                action TEXT NOT NULL,
                resource TEXT NOT NULL,
                status_code INTEGER NOT NULL,
                occurred_at TEXT NOT NULL
            )
        """)
        db.execute("""
            CREATE INDEX IF NOT EXISTS admin_audit_events_time
            ON admin_audit_events (occurred_at DESC)
        """)
        os.chmod(path, 0o600)
        yield db
    finally:
        db.close()


async def record_admin_activity(
    actor_id: str,
    action: str,
    resource: str,
    status_code: int,
) -> None:
    await asyncio.to_thread(_record_admin_activity, actor_id, action, resource, status_code)


def _record_admin_activity(actor_id: str, action: str, resource: str, status_code: int) -> None:
    event = (
        str(uuid.uuid4()), actor_id[:160], action[:16], resource[:300], status_code,
        datetime.now(timezone.utc).isoformat(),
    )
    with _database() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute(
            "INSERT INTO admin_audit_events (id, actor_id, action, resource, status_code, occurred_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            event,
        )
        db.execute(
            "DELETE FROM admin_audit_events WHERE id IN ("
            "SELECT id FROM admin_audit_events ORDER BY occurred_at DESC LIMIT -1 OFFSET ?)",
            (AUDIT_EVENT_LIMIT,),
        )
        db.commit()


async def list_admin_activity(page: int, limit: int) -> AdminAuditResponse:
    return await asyncio.to_thread(_list_admin_activity, page, limit)


def _list_admin_activity(page: int, limit: int) -> AdminAuditResponse:
    offset = (page - 1) * limit
    with _database() as db:
        rows = db.execute(
            "SELECT id, actor_id, action, resource, status_code, occurred_at "
            "FROM admin_audit_events ORDER BY occurred_at DESC LIMIT ? OFFSET ?",
            (limit, offset),
        ).fetchall()
        total = db.execute("SELECT COUNT(*) FROM admin_audit_events").fetchone()[0]
    events = [AdminAuditEvent(
        id=row[0], actor_id=row[1], action=row[2], resource=row[3],
        status_code=row[4], occurred_at=row[5],
    ) for row in rows]
    return AdminAuditResponse(events=events, total=total, page=page, limit=limit)
