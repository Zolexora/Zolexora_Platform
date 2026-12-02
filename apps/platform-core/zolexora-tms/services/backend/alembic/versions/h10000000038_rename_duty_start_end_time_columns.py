"""Rename bookings and ride_requests pickup_datetime/drop_datetime keys to duty_start_time/duty_end_time.

Revision ID: h10000000038
Revises: h10000000037
Create Date: 2026-12-02
"""
import json
from typing import Any

from alembic import op
from sqlalchemy import text

revision = "h10000000038"
down_revision = "h10000000037"
branch_labels = None
depends_on = None


def _rename_column_if_exists(bind: Any, table: str, old_name: str, new_name: str) -> None:
    exists_old = bind.execute(
        text(
            "SELECT 1 FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = :t AND column_name = :c"
        ),
        {"t": table, "c": old_name},
    ).first()
    exists_new = bind.execute(
        text(
            "SELECT 1 FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = :t AND column_name = :c"
        ),
        {"t": table, "c": new_name},
    ).first()
    if exists_old and not exists_new:
        op.alter_column(table, old_name, new_column_name=new_name)


def _rewrite_standard_fields(raw_std: Any) -> tuple[dict[str, Any], bool]:
    if not isinstance(raw_std, dict):
        return {}, False
    std = dict(raw_std)
    changed = False

    if isinstance(std.get("columns"), dict):
        cols = dict(std["columns"])
        for old_key, new_key, new_label in (
            ("pickup_datetime", "duty_start_time", "Duty Start Time"),
            ("drop_datetime", "duty_end_time", "Duty End Time"),
        ):
            if old_key in cols and isinstance(cols[old_key], dict):
                cfg = dict(cols.pop(old_key))
                if cfg.get("service_key") == old_key:
                    cfg["service_key"] = new_key
                if cfg.get("label") in (None, "", "Pickup Date & Time", "Drop Date & Time"):
                    cfg["label"] = new_label
                cols.setdefault(new_key, cfg)
                changed = True
            elif new_key in cols and isinstance(cols[new_key], dict):
                cfg = dict(cols[new_key])
                if cfg.get("service_key") == old_key:
                    cfg["service_key"] = new_key
                    cols[new_key] = cfg
                    changed = True
        if changed:
            std["columns"] = cols

    for old_key, new_key in (("pickup_datetime", "duty_start_time"), ("drop_datetime", "duty_end_time")):
        if old_key in std:
            val = std.pop(old_key)
            std.setdefault(new_key, val)
            changed = True

    return std, changed


def upgrade() -> None:
    bind = op.get_bind()
    bind.execute(text("SET LOCAL app.bypass_rls = 'on'"))

    _rename_column_if_exists(bind, "bookings", "pickup_datetime", "duty_start_time")
    _rename_column_if_exists(bind, "bookings", "drop_datetime", "duty_end_time")
    _rename_column_if_exists(bind, "ride_requests", "pickup_datetime", "duty_start_time")

    for table in ("booking_field_schemas", "organisation_services"):
        rows = bind.execute(text(f"SELECT id, standard_fields FROM {table}")).fetchall()
        for row_id, raw_std in rows:
            updated_std, changed = _rewrite_standard_fields(raw_std)
            if changed:
                bind.execute(
                    text(f"UPDATE {table} SET standard_fields = CAST(:std AS jsonb), updated_at = now() WHERE id = :id"),
                    {"id": row_id, "std": json.dumps(updated_std)},
                )


def downgrade() -> None:
    pass
