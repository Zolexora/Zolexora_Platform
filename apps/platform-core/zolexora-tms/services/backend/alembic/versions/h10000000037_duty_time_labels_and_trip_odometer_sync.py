"""Rename pickup_datetime/drop_datetime Master Sheet labels to Duty Start/End Time and backfill route_info odometers from trips.

Revision ID: h10000000037
Revises: h10000000036
Create Date: 2026-12-02
"""
import json
from typing import Any

from alembic import op
from sqlalchemy import text

revision = "h10000000037"
down_revision = "h10000000036"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.execute(text("SET LOCAL app.bypass_rls = 'on'"))

    schema_rows = bind.execute(
        text(
            "SELECT id, standard_fields FROM booking_field_schemas "
            "WHERE schema_scope = 'ORG_SELF' "
            "AND schema_name IN ('__MASTER_SHEET__', '__MASTER_SHEET_PASSENGER__', '__MASTER_SHEET_CARGO__')"
        )
    ).fetchall()
    for row_id, std_fields in schema_rows:
        raw_std = dict(std_fields) if isinstance(std_fields, dict) else {}
        cols = dict(raw_std.get("columns") or {}) if isinstance(raw_std.get("columns"), dict) else {}
        changed = False
        for key, old_label, new_label in (
            ("pickup_datetime", "Pickup Date & Time", "Duty Start Time"),
            ("drop_datetime", "Drop Date & Time", "Duty End Time"),
        ):
            col_cfg = cols.get(key)
            if isinstance(col_cfg, dict) and col_cfg.get("label") == old_label:
                cols[key] = {**col_cfg, "label": new_label}
                changed = True
        if changed:
            raw_std["columns"] = cols
            bind.execute(
                text("UPDATE booking_field_schemas SET standard_fields = CAST(:std AS jsonb), updated_at = now() WHERE id = :id"),
                {"id": row_id, "std": json.dumps(raw_std)},
            )

    trip_rows = bind.execute(
        text(
            "SELECT b.id, b.route_info, t.start_odometer, t.end_odometer "
            "FROM bookings b "
            "JOIN duties d ON d.booking_id = b.id "
            "JOIN trips t ON t.duty_id = d.id "
            "WHERE t.start_odometer IS NOT NULL OR t.end_odometer IS NOT NULL"
        )
    ).fetchall()
    for booking_id, raw_ri, start_odo, end_odo in trip_rows:
        ri: dict[str, Any] = dict(raw_ri) if isinstance(raw_ri, dict) else {}
        changed = False
        if start_odo is not None and ri.get("start_odometer") in (None, ""):
            ri["start_odometer"] = float(start_odo)
            changed = True
        if end_odo is not None and ri.get("end_odometer") in (None, ""):
            ri["end_odometer"] = float(end_odo)
            changed = True
        if changed:
            bind.execute(
                text("UPDATE bookings SET route_info = CAST(:ri AS jsonb) WHERE id = :id"),
                {"id": booking_id, "ri": json.dumps(ri)},
            )


def downgrade() -> None:
    pass
