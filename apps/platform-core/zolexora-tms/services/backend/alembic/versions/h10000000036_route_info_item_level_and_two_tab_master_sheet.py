"""Move booking route_info pickup/drop/lat/lng/time to item level and split Master Sheet by service category.

Revision ID: h10000000036
Revises: g10000000035
Create Date: 2026-12-02
"""
import json
import uuid
from typing import Any

from alembic import op
from sqlalchemy import text

revision = "h10000000036"
down_revision = "g10000000035"
branch_labels = None
depends_on = None

_ROOT_REMOVED_KEYS = (
    "pickup_address",
    "pickup_lat",
    "pickup_lng",
    "drop_address",
    "drop_lat",
    "drop_lng",
    "name",
    "phone",
)
_PASSENGER_ONLY_DB_KEYS = {"escort_required", "escort_guard_name", "boarding_pin"}
_CARGO_ONLY_DB_KEYS = {"eway_bill_number", "eway_bill_valid_until", "safe_drop_confirmed_at"}


def _migrate_booking_route_info(service_type: str, route_code: str | None, raw_ri: Any) -> dict[str, Any]:
    ri = dict(raw_ri) if isinstance(raw_ri, dict) else {}
    root_vals = {k: ri.pop(k, None) for k in _ROOT_REMOVED_KEYS}
    if route_code and not ri.get("route_code"):
        ri["route_code"] = route_code

    route_fields = ("pickup_address", "pickup_lat", "pickup_lng", "drop_address", "drop_lat", "drop_lng")

    if service_type == "PASSENGER":
        raw_pax = ri.get("passengers")
        pax_list = [dict(p) for p in raw_pax if isinstance(p, dict)] if isinstance(raw_pax, list) else []
        for idx, p in enumerate(pax_list):
            p.pop("same_as_first", None)
            for rk in route_fields:
                if p.get(rk) in (None, "") and root_vals.get(rk) not in (None, ""):
                    p[rk] = root_vals[rk]
            if idx == 0:
                if not p.get("name") and root_vals.get("name"):
                    p["name"] = root_vals["name"]
                if not p.get("phone") and root_vals.get("phone"):
                    p["phone"] = root_vals["phone"]
        if not pax_list and any(root_vals.get(k) not in (None, "") for k in (*route_fields, "name", "phone")):
            entry: dict[str, Any] = {}
            for k in ("name", "phone", *route_fields):
                if root_vals.get(k) not in (None, ""):
                    entry[k] = root_vals[k]
            pax_list = [entry]
        if pax_list:
            ri["passengers"] = pax_list
            ri["count"] = len(pax_list)
    elif service_type == "CARGO":
        raw_cargo = ri.get("cargo_items")
        cargo_list = [dict(c) for c in raw_cargo if isinstance(c, dict)] if isinstance(raw_cargo, list) else []
        for c in cargo_list:
            for rk in route_fields:
                if c.get(rk) in (None, "") and root_vals.get(rk) not in (None, ""):
                    c[rk] = root_vals[rk]
        if not cargo_list and (
            any(root_vals.get(k) not in (None, "") for k in route_fields)
            or ri.get("material") not in (None, "")
            or ri.get("weight_kg") not in (None, "")
        ):
            item: dict[str, Any] = {}
            if ri.get("material") not in (None, ""):
                item["material"] = ri["material"]
            if ri.get("weight_kg") not in (None, ""):
                item["weight_kg"] = ri["weight_kg"]
            for rk in route_fields:
                if root_vals.get(rk) not in (None, ""):
                    item[rk] = root_vals[rk]
            cargo_list = [item]
        if cargo_list:
            ri["cargo_items"] = cargo_list
            mats = [str(c["material"]).strip() for c in cargo_list if str(c.get("material") or "").strip()]
            if mats and not ri.get("material"):
                ri["material"] = ", ".join(mats)
            weights = [float(c["weight_kg"]) for c in cargo_list if c.get("weight_kg") not in (None, "")]
            if weights and ri.get("weight_kg") in (None, ""):
                ri["weight_kg"] = sum(weights)

    return ri


def upgrade() -> None:
    bind = op.get_bind()
    bind.execute(text("SET LOCAL app.bypass_rls = 'on'"))

    rows = bind.execute(text("SELECT id, service_type, route_code, route_info FROM bookings")).fetchall()
    for booking_id, service_type, route_code, raw_ri in rows:
        updated_ri = _migrate_booking_route_info(str(service_type or "PASSENGER").upper(), route_code, raw_ri)
        if updated_ri != (raw_ri if isinstance(raw_ri, dict) else {}):
            bind.execute(
                text("UPDATE bookings SET route_info = CAST(:ri AS jsonb) WHERE id = :id"),
                {"id": booking_id, "ri": json.dumps(updated_ri)},
            )

    legacy_schemas = bind.execute(
        text(
            "SELECT id, organisation_id, standard_fields, custom_fields, is_active "
            "FROM booking_field_schemas "
            "WHERE schema_scope = 'ORG_SELF' AND schema_name = '__MASTER_SHEET__'"
        )
    ).fetchall()
    for row_id, org_id, std_fields, custom_fields, is_active in legacy_schemas:
        org_uuid = uuid.UUID(str(org_id))
        raw_std = dict(std_fields) if isinstance(std_fields, dict) else {}
        cols = dict(raw_std.get("columns") or {}) if isinstance(raw_std.get("columns"), dict) else {}

        for category, excluded_db_keys, schema_name, preset, partner_seed in (
            ("PASSENGER", _CARGO_ONLY_DB_KEYS, "__MASTER_SHEET_PASSENGER__", "PASSENGER_STANDARD", "master-sheet-passenger"),
            ("CARGO", _PASSENGER_ONLY_DB_KEYS, "__MASTER_SHEET_CARGO__", "CARGO_STANDARD", "master-sheet-cargo"),
        ):
            filtered_cols = {}
            for k, v in cols.items():
                if k in excluded_db_keys or not isinstance(v, dict):
                    continue
                col_copy = dict(v)
                if k == "route_info" and isinstance(col_copy.get("json_fields"), dict):
                    jf = {
                        jk: jv
                        for jk, jv in col_copy["json_fields"].items()
                        if jk not in _ROOT_REMOVED_KEYS and jk != "passengers[].same_as_first"
                    }
                    if jf:
                        col_copy["json_fields"] = jf
                    else:
                        col_copy.pop("json_fields", None)
                filtered_cols[k] = col_copy

            partner_id = str(uuid.uuid5(org_uuid, partner_seed))
            bind.execute(
                text(
                    "INSERT INTO booking_field_schemas "
                    "(id, organisation_id, schema_scope, partner_id, schema_name, preset_type, standard_fields, custom_fields, is_active, created_at, updated_at) "
                    "VALUES (:id, :org_id, 'ORG_SELF', :partner_id, :schema_name, :preset_type, CAST(:std AS jsonb), CAST(:custom AS jsonb), :is_active, now(), now()) "
                    "ON CONFLICT (organisation_id, schema_scope, partner_id) DO NOTHING"
                ),
                {
                    "id": str(uuid.uuid4()),
                    "org_id": str(org_id),
                    "partner_id": partner_id,
                    "schema_name": schema_name,
                    "preset_type": preset,
                    "std": json.dumps({"columns": filtered_cols, "service_category": category}),
                    "custom": json.dumps(custom_fields if isinstance(custom_fields, list) else []),
                    "is_active": bool(is_active),
                },
            )

        bind.execute(text("DELETE FROM booking_field_schemas WHERE id = :id"), {"id": row_id})


def downgrade() -> None:
    pass
