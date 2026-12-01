import uuid
import pytest
from httpx import ASGITransport, AsyncClient
from jose import jwt
from sqlalchemy import text

from app.core.config import settings
from app.db.session import AsyncSessionLocal, rls_bypass
from app.main import app


def _make_token(user_id: uuid.UUID, email: str, full_name: str = "Test User") -> str:
    payload = {
        "sub": str(user_id),
        "email": email,
        "full_name": full_name,
        "aud": "authenticated",
        "exp": 9999999999,
    }
    secret = settings.JWT_SECRET or "test-jwt-secret-for-testing"
    return jwt.encode(payload, secret, algorithm="HS256")


@pytest.mark.asyncio
async def test_yatraago_corporate_and_captain_market_live_db():
    """Live DB test across YatraaGo rider, Corporate SP claim-to-booking, and Individual Captain execution."""
    transport = ASGITransport(app=app)
    rider_id = uuid.uuid4()
    corp_user_id = uuid.uuid4()
    captain_id = uuid.uuid4()
    org_id = None
    created_ride_ids: list[str] = []

    try:
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            rider_headers = {"Authorization": f"Bearer {_make_token(rider_id, 'rider@yatraago.test', 'Aarav Rider')}"}
            corp_headers = {"Authorization": f"Bearer {_make_token(corp_user_id, 'ops@corp.test', 'Ops Lead')}"}
            captain_headers = {"Authorization": f"Bearer {_make_token(captain_id, 'captain@yatraago.test', 'Vikram Captain')}"}

            # 1. Track 1 personal rider profile works with zero org memberships
            me_res = await client.get("/api/v1/yatraago/me", headers=rider_headers)
            assert me_res.status_code == 200, me_res.text
            assert me_res.json()["id"] == str(rider_id)

            # 2. YatraaGo rider creates two ride requests (one for Corp take, one for Captain direct)
            ride1_res = await client.post(
                "/api/v1/yatraago/rides",
                json={
                    "pickup_address": "MG Road Metro Station, Bengaluru",
                    "drop_address": "Kempegowda International Airport T2",
                    "vehicle_category": "SEDAN",
                    "boarding_pin": "4321",
                    "offered_fare": 850,
                    "notes": "Call on arrival at Gate 2",
                },
                headers=rider_headers,
            )
            assert ride1_res.status_code == 201, ride1_res.text
            ride1 = ride1_res.json()
            created_ride_ids.append(ride1["id"])
            assert ride1["status"] == "OPEN"
            assert ride1["boarding_pin"] == "4321"
            assert ride1["request_number"].startswith("YG-")

            ride2_res = await client.post(
                "/api/v1/yatraago/rides",
                json={
                    "pickup_address": "Indiranagar 100ft Road",
                    "drop_address": "Koramangala 4th Block",
                    "vehicle_category": "AUTO",
                    "boarding_pin": "7788",
                    "offered_fare": 140,
                },
                headers=rider_headers,
            )
            assert ride2_res.status_code == 201, ride2_res.text
            ride2 = ride2_res.json()
            created_ride_ids.append(ride2["id"])

            # Rider sees both in my-rides
            my_rides_res = await client.get("/api/v1/yatraago/my-rides", headers=rider_headers)
            assert my_rides_res.status_code == 200, my_rides_res.text
            assert {r["id"] for r in my_rides_res.json()} >= {ride1["id"], ride2["id"]}

            # 3. Corporate SP onboards, views open YatraaGo rides, and takes ride1 into bookings
            onb_res = await client.post(
                "/api/v1/onboarding",
                json={"name": f"Yatraa Corp SP {uuid.uuid4().hex[:6]}", "organisation_type": "Private Limited Company"},
                headers=corp_headers,
            )
            assert onb_res.status_code == 201, onb_res.text
            org_id = onb_res.json()["organisation"]["id"]

            corp_list = await client.get("/api/v1/bookings/yatraago-requests?status=OPEN", headers=corp_headers)
            assert corp_list.status_code == 200, corp_list.text
            assert any(r["id"] == ride1["id"] for r in corp_list.json())

            take_res = await client.post(f"/api/v1/bookings/yatraago-requests/{ride1['id']}/take", headers=corp_headers)
            assert take_res.status_code == 200, take_res.text
            claim = take_res.json()
            assert claim["booking_status"] == "REQUESTED"
            assert claim["ride_request"]["status"] == "CLAIMED_BY_CORP"

            # Double-claim fails cleanly with 409
            dup_take = await client.post(f"/api/v1/bookings/yatraago-requests/{ride1['id']}/take", headers=corp_headers)
            assert dup_take.status_code == 409

            # Configure a paired YATRAAGO rate card so Corporate confirmation succeeds
            svcs_res = await client.get("/api/v1/services", headers=corp_headers)
            assert svcs_res.status_code == 200, svcs_res.text
            yatraa_svc = next(s for s in svcs_res.json() if s["code"] == "YATRAAGO")
            clients_res = await client.get("/api/v1/crm/clients", headers=corp_headers)
            yatraa_client = next(c for c in clients_res.json() if c.get("client_code") == "YATRAAGO")
            v_res = await client.post(
                "/api/v1/vendors",
                json={"name": "Yatraa Fleet Partner", "phone": "+919900033344"},
                headers=corp_headers,
            )
            assert v_res.status_code == 201, v_res.text
            rc_res = await client.post(
                "/api/v1/rate-cards",
                json={
                    "name": f"YatraaGo Paired RC {uuid.uuid4().hex[:5]}",
                    "customer_id": yatraa_client["id"],
                    "service_id": yatraa_svc["id"],
                    "initial_version": {
                        "customer_rules": [{"rule_type": "FIXED_TRIP", "name": "Trip Base", "base_amount": 850}],
                        "vendor_schedules": [
                            {
                                "vendor_id": v_res.json()["id"],
                                "rules": [{"rule_type": "FIXED_TRIP", "name": "Vendor Base", "base_amount": 700}],
                            }
                        ],
                    },
                },
                headers=corp_headers,
            )
            assert rc_res.status_code == 201, rc_res.text

            # Confirm the claimed corporate booking
            confirm_res = await client.post(f"/api/v1/bookings/{claim['booking_id']}/confirm", headers=corp_headers)
            assert confirm_res.status_code == 200, confirm_res.text
            assert confirm_res.json()["status"] == "CONFIRMED"

            # Corporate publishes a Corporate -> Captain request linked to that confirmed booking
            corp_cap_res = await client.post(
                "/api/v1/captain-market/requests",
                json={
                    "booking_id": claim["booking_id"],
                    "vehicle_category": "SEDAN",
                    "offered_fare": 750,
                    "notes": "Corporate VIP airport transfer",
                },
                headers=corp_headers,
            )
            assert corp_cap_res.status_code == 201, corp_cap_res.text
            corp_cap = corp_cap_res.json()
            created_ride_ids.append(corp_cap["id"])
            assert corp_cap["kind"] == "CORPORATE_CAPTAIN_REQUEST"
            assert corp_cap["boarding_pin"] is None
            assert corp_cap["boarding_pin_required"] is True

            # 4. Individual Captain sees open rides WITHOUT leaking rider boarding_pin
            cap_open = await client.get("/api/v1/captain-market/requests?tab=open", headers=captain_headers)
            assert cap_open.status_code == 200, cap_open.text
            open_by_id = {r["id"]: r for r in cap_open.json()}
            assert ride2["id"] in open_by_id
            assert corp_cap["id"] in open_by_id
            assert open_by_id[ride2["id"]]["boarding_pin"] is None
            assert open_by_id[ride2["id"]]["boarding_pin_required"] is True

            # Captain accepts ride2, checks wrong PIN rejection, starts with 7788, completes
            acc2 = await client.post(f"/api/v1/captain-market/requests/{ride2['id']}/accept", headers=captain_headers)
            assert acc2.status_code == 200, acc2.text
            assert acc2.json()["status"] == "ACCEPTED_BY_CAPTAIN"

            bad_pin = await client.post(
                f"/api/v1/captain-market/requests/{ride2['id']}/status",
                json={"status": "IN_PROGRESS", "boarding_pin": "0000"},
                headers=captain_headers,
            )
            assert bad_pin.status_code == 400

            start2 = await client.post(
                f"/api/v1/captain-market/requests/{ride2['id']}/status",
                json={"status": "IN_PROGRESS", "boarding_pin": "7788"},
                headers=captain_headers,
            )
            assert start2.status_code == 200, start2.text
            assert start2.json()["status"] == "IN_PROGRESS"

            done2 = await client.post(
                f"/api/v1/captain-market/requests/{ride2['id']}/status",
                json={"status": "COMPLETED"},
                headers=captain_headers,
            )
            assert done2.status_code == 200, done2.text
            assert done2.json()["status"] == "COMPLETED"

            # Captain accepts & completes Corporate Captain Request with shared booking PIN (4321)
            acc_corp = await client.post(
                f"/api/v1/captain-market/requests/{corp_cap['id']}/accept",
                headers=captain_headers,
            )
            assert acc_corp.status_code == 200, acc_corp.text
            start_corp = await client.post(
                f"/api/v1/captain-market/requests/{corp_cap['id']}/status",
                json={"status": "IN_PROGRESS", "boarding_pin": "4321"},
                headers=captain_headers,
            )
            assert start_corp.status_code == 200, start_corp.text
            done_corp = await client.post(
                f"/api/v1/captain-market/requests/{corp_cap['id']}/status",
                json={"status": "COMPLETED"},
                headers=captain_headers,
            )
            assert done_corp.status_code == 200, done_corp.text
            assert done_corp.json()["status"] == "COMPLETED"

            # Verify linked Corporate Booking auto-synced to COMPLETED and Payable generated
            bk_after = await client.get(f"/api/v1/bookings/{claim['booking_id']}", headers=corp_headers)
            assert bk_after.status_code == 200, bk_after.text
            assert bk_after.json()["status"] == "COMPLETED"

            payables_res = await client.get("/api/v1/payables", headers=corp_headers)
            assert payables_res.status_code == 200, payables_res.text
            cap_pay = next(
                (p for p in payables_res.json() if p["reference_number"] == f"CAP-{corp_cap['request_number']}"),
                None,
            )
            assert cap_pay is not None, payables_res.json()
            assert cap_pay["status"] == "APPROVED"
            assert float(cap_pay["grand_total"]) == 750.0
    finally:
        async with AsyncSessionLocal() as db:
            async with rls_bypass(db):
                for rid in created_ride_ids:
                    await db.execute(text("DELETE FROM ride_requests WHERE id = :id"), {"id": rid})
                if org_id:
                    await db.execute(
                        text("DELETE FROM payable_lines WHERE payable_id IN (SELECT id FROM payables WHERE organisation_id = :org)"),
                        {"org": org_id},
                    )
                    await db.execute(text("DELETE FROM payables WHERE organisation_id = :org"), {"org": org_id})
                    await db.execute(text("DELETE FROM booking_sequences WHERE service_provider_id = :org"), {"org": org_id})
                    await db.execute(text("DELETE FROM financial_snapshot_lines WHERE snapshot_id IN (SELECT id FROM financial_snapshots WHERE organisation_id = :org)"), {"org": org_id})
                    await db.execute(text("DELETE FROM financial_snapshots WHERE organisation_id = :org"), {"org": org_id})
                    await db.execute(text("DELETE FROM bookings WHERE service_provider_id = :org"), {"org": org_id})
                    await db.execute(
                        text(
                            "DELETE FROM rate_card_rules WHERE rate_card_version_id IN "
                            "(SELECT v.id FROM rate_card_versions v JOIN rate_cards c ON c.id = v.rate_card_id WHERE c.organisation_id = :org)"
                        ),
                        {"org": org_id},
                    )
                    await db.execute(
                        text("DELETE FROM rate_card_versions WHERE rate_card_id IN (SELECT id FROM rate_cards WHERE organisation_id = :org)"),
                        {"org": org_id},
                    )
                    await db.execute(text("DELETE FROM rate_cards WHERE organisation_id = :org"), {"org": org_id})
                    await db.execute(text("DELETE FROM vendors WHERE organisation_id = :org"), {"org": org_id})
                    await db.execute(text("DELETE FROM organisation_services WHERE organisation_id = :org"), {"org": org_id})
                    await db.execute(text("DELETE FROM clients WHERE organisation_id = :org"), {"org": org_id})
                    await db.execute(text("DELETE FROM role_assignments WHERE organisation_id = :org"), {"org": org_id})
                    await db.execute(text("DELETE FROM organisation_members WHERE organisation_id = :org"), {"org": org_id})
                    await db.execute(text("DELETE FROM organisation_roles WHERE organisation_id = :org"), {"org": org_id})
                    await db.execute(text("DELETE FROM organisations WHERE id = :org"), {"org": org_id})
            await db.commit()
