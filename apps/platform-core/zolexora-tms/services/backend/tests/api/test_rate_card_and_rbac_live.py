import uuid
import pytest
from httpx import ASGITransport, AsyncClient
from jose import jwt
from sqlalchemy import text

from app.core.config import settings
from app.db.session import AsyncSessionLocal, rls_bypass
from app.main import app


def _make_token(user_id: uuid.UUID, email: str) -> str:
    payload = {
        "sub": str(user_id),
        "email": email,
        "aud": "authenticated",
        "exp": 9999999999,
    }
    secret = settings.JWT_SECRET or "test-jwt-secret-for-testing"
    return jwt.encode(payload, secret, algorithm="HS256")


@pytest.mark.asyncio
async def test_separate_rate_cards_csv_and_margin_live_db():
    """Live DB test: separate Client Rate Card + Vendor Schedule + Vendor CSV import (with rate_card_id) + Quote margin + Booking confirmation."""
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        commander_id = uuid.uuid4()
        headers = {"Authorization": f"Bearer {_make_token(commander_id, 'rc-live@test.com')}"}

        onb = await client.post(
            "/api/v1/onboarding",
            json={"name": f"RateCard Margin Org {uuid.uuid4().hex[:6]}", "organisation_type": "Private Limited Company"},
            headers=headers,
        )
        assert onb.status_code == 201, onb.text

        # Configure Master Sheet calculated columns so client/vendor rate rules remain separate
        ms_res = await client.put(
            "/api/v1/booking-field-schemas/master-sheet",
            json={
                "service_category": "CARGO",
                "database_columns": [
                    {"key": "duty_start_time", "label": "Duty Start Time", "use_in_export": True},
                ],
                "custom_columns": [
                    {
                        "key": "client_sell_amount",
                        "label": "Client Sell Amount",
                        "type": "number",
                        "field_mode": "CALCULATED",
                        "use_in_export": True,
                    },
                    {
                        "key": "vendor_cost_a",
                        "label": "Vendor Cost A",
                        "type": "number",
                        "field_mode": "CALCULATED",
                        "use_in_export": True,
                    },
                    {
                        "key": "vendor_cost_b",
                        "label": "Vendor Cost B",
                        "type": "number",
                        "field_mode": "CALCULATED",
                        "use_in_export": True,
                    },
                ],
            },
            headers=headers,
        )
        assert ms_res.status_code == 200, ms_res.text

        c_res = await client.post(
            "/api/v1/crm/clients",
            json={"name": "RateCard Live Client", "email": "rc-client@test.com", "phone": "+919900011122"},
            headers=headers,
        )
        assert c_res.status_code == 201, c_res.text
        client_id = c_res.json()["id"]

        v1_name = f"Vendor Alpha {uuid.uuid4().hex[:5]}"
        v1_res = await client.post("/api/v1/vendors", json={"name": v1_name, "phone": "+919900022211"}, headers=headers)
        assert v1_res.status_code == 201, v1_res.text
        vendor1_id = v1_res.json()["id"]

        v2_name = f"Vendor Beta {uuid.uuid4().hex[:5]}"
        v2_res = await client.post("/api/v1/vendors", json={"name": v2_name, "phone": "+919900022233"}, headers=headers)
        assert v2_res.status_code == 201, v2_res.text
        vendor2_id = v2_res.json()["id"]

        ou_res = await client.post(
            "/api/v1/operations/operating-units",
            json={"code": f"OU-{uuid.uuid4().hex[:6].upper()}", "name": "Live Margin Unit"},
            headers=headers,
        )
        assert ou_res.status_code == 201, ou_res.text
        operating_unit_id = ou_res.json()["id"]

        svc_res = await client.post(
            "/api/v1/services",
            json={
                "name": f"Live Margin Service {uuid.uuid4().hex[:5]}",
                "service_category": "CARGO",
                "operating_unit_id": operating_unit_id,
                "client_id": client_id,
                "custom_fields": [
                    {"key": "client_sell_amount", "label": "Client Sell Amount", "type": "number", "field_mode": "CALCULATED"},
                    {"key": "vendor_cost_a", "label": "Vendor Cost A", "type": "number", "field_mode": "CALCULATED"},
                    {"key": "vendor_cost_b", "label": "Vendor Cost B", "type": "number", "field_mode": "CALCULATED"},
                ],
            },
            headers=headers,
        )
        assert svc_res.status_code == 201, svc_res.text
        service_id = svc_res.json()["id"]
        service_code = svc_res.json()["code"]

        # 1. Create Client Rate Card WITHOUT vendor schedules
        rc_name = f"Live Paired RC {uuid.uuid4().hex[:5]}"
        rc_res = await client.post(
            "/api/v1/rate-cards",
            json={
                "name": rc_name,
                "customer_id": client_id,
                "service_id": service_id,
                "initial_version": {
                    "customer_rules": [
                        {
                            "rule_type": "FIXED_TRIP",
                            "name": "client_sell_amount",
                            "base_amount": 1500,
                            "conditions": {"output_field_key": "client_sell_amount"},
                        }
                    ],
                    "vendor_schedules": [],
                },
            },
            headers=headers,
        )
        assert rc_res.status_code == 201, rc_res.text
        rc_id = rc_res.json()["id"]
        assert rc_res.json()["vendor_schedules"] == []

        # 2. Attach first Vendor Schedule separately via POST /rate-cards/{rate_card_id}/vendor-schedules
        vs_res = await client.post(
            f"/api/v1/rate-cards/{rc_id}/vendor-schedules",
            json={
                "vendor_id": vendor1_id,
                "rules": [
                    {
                        "rule_type": "FIXED_TRIP",
                        "name": "vendor_cost_a",
                        "base_amount": 1050,
                        "conditions": {"output_field_key": "vendor_cost_a"},
                    }
                ],
            },
            headers=headers,
        )
        assert vs_res.status_code == 201, vs_res.text
        assert len(vs_res.json()["vendor_schedules"]) == 1

        # 3. Attach second Vendor Schedule via POST /api/v1/rate-cards/import-csv linked to rate_card_id
        vendor_csv = (
            "rate_card_name,client_id,service_id,vendor_name,calculated_value_column,base_amount,currency\n"
            f"{rc_name},{client_id},{service_id},{v2_name},vendor_cost_b,1200,INR\n"
        )
        csv_res = await client.post(
            "/api/v1/rate-cards/import-csv",
            data={"rate_card_id": rc_id},
            files={"vendor_file": ("vendor_rates.csv", vendor_csv.encode("utf-8"), "text/csv")},
            headers=headers,
        )
        assert csv_res.status_code == 201, csv_res.text
        linked_card = csv_res.json()["rate_card"]
        assert len(linked_card["vendor_schedules"]) == 2
        latest_version_id = linked_card["versions"][0]["id"]

        # 4. Quote margin check across both vendors
        quote_res = await client.post(
            f"/api/v1/rate-cards/{rc_id}/quote",
            json={"service_code": service_code, "service_type": "CARGO"},
            headers=headers,
        )
        assert quote_res.status_code == 200, quote_res.text
        q = quote_res.json()
        assert float(q["customer"]["grand_total"]) == 1500.0
        margins = {entry["vendor_id"]: float(entry["gross_margin"]) for entry in q["vendors"]}
        assert margins[vendor1_id] == 450.0
        assert margins[vendor2_id] == 300.0

        # 5. Confirm Booking locking rate_card_version_id
        bk_res = await client.post(
            "/api/v1/bookings",
            json={
                "customer_id": client_id,
                "booking_type": service_code,
                "service_type": "CARGO",
                "rate_card_version_id": latest_version_id,
                "duty_start_time": "2026-12-10T10:00:00Z",
                "route_info": {"pickup_address": "Hub A", "drop_address": "Hub B"},
            },
            headers=headers,
        )
        assert bk_res.status_code == 201, bk_res.text
        conf_res = await client.post(f"/api/v1/bookings/{bk_res.json()['id']}/confirm", headers=headers)
        assert conf_res.status_code == 200, conf_res.text
        assert conf_res.json()["status"] == "CONFIRMED"
        assert conf_res.json()["rate_card_version_id"] == latest_version_id


@pytest.mark.asyncio
async def test_live_db_rbac_guards_enforce_403_and_allow_custom_roles():
    """Live DB test: verifies route permission enforcement for unauthorized member vs custom role."""
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        commander_id = uuid.uuid4()
        member_uid = uuid.uuid4()
        member_id = uuid.uuid4()

        cdr_headers = {"Authorization": f"Bearer {_make_token(commander_id, 'rbac-cdr@test.com')}"}
        onb = await client.post(
            "/api/v1/onboarding",
            json={"name": f"RBAC Guard Org {uuid.uuid4().hex[:6]}", "organisation_type": "Private Limited Company"},
            headers=cdr_headers,
        )
        assert onb.status_code == 201, onb.text
        org_id = uuid.UUID(onb.json()["organisation"]["id"])

        async with AsyncSessionLocal() as db:
            async with rls_bypass(db):
                await db.execute(
                    text("""
                        INSERT INTO organisation_members
                            (id, organisation_id, user_id, status, is_creator, is_commander, created_at, updated_at)
                        VALUES (:mid, :oid, :uid, 'ACTIVE', false, false, now(), now())
                    """),
                    {"mid": member_id, "oid": org_id, "uid": member_uid},
                )
                await db.commit()

        mem_headers = {
            "Authorization": f"Bearer {_make_token(member_uid, 'rbac-member@test.com')}",
            "X-Organization-Id": str(org_id),
        }

        # Member with no role gets 403 across guarded endpoints
        assert (
            await client.put(
                "/api/v1/application/service-config",
                json={"service_provider": True, "cargo": True, "passenger": True, "client": False},
                headers=mem_headers,
            )
        ).status_code == 403
        assert (await client.post("/api/v1/crm/clients", json={"name": "Blocked Client"}, headers=mem_headers)).status_code == 403
        assert (await client.post("/api/v1/vendors", json={"name": "Blocked Vendor"}, headers=mem_headers)).status_code == 403
        assert (await client.get("/api/v1/bookings", headers=mem_headers)).status_code == 403
        assert (await client.get("/api/v1/compliance/records", headers=mem_headers)).status_code == 403

        # Commander creates custom Dispatch Viewer role & assigns to Member
        role_res = await client.post(
            "/api/v1/organisations/roles",
            json={
                "name": f"DispatchOps-{uuid.uuid4().hex[:4]}",
                "description": "Bookings + Dispatch view only",
                "permissions": [
                    {"module_code": "operations", "page_code": "bookings", "action_code": "view"},
                    {"module_code": "operations", "page_code": "dispatch", "action_code": "view"},
                ],
            },
            headers=cdr_headers,
        )
        assert role_res.status_code == 201, role_res.text
        role_id = role_res.json()["id"]

        assign_res = await client.put(
            f"/api/v1/organisations/members/{member_id}/role",
            json={"role_id": role_id},
            headers=cdr_headers,
        )
        assert assign_res.status_code == 200, assign_res.text

        # Granted permissions succeed; ungranted remain blocked
        assert (await client.get("/api/v1/bookings", headers=mem_headers)).status_code == 200
        assert (await client.get("/api/v1/dispatch/board", headers=mem_headers)).status_code == 200
        assert (await client.post("/api/v1/crm/clients", json={"name": "Still Blocked"}, headers=mem_headers)).status_code == 403
        assert (
            await client.put(
                "/api/v1/application/service-config",
                json={"service_provider": True, "cargo": True, "passenger": True, "client": False},
                headers=mem_headers,
            )
        ).status_code == 403
