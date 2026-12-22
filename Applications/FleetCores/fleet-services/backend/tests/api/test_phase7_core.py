import uuid

import pytest
from httpx import ASGITransport, AsyncClient
from app.main import app
from auth_support import token as make_test_token

@pytest.mark.asyncio
async def test_booking_to_duty_lifecycle():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # Create Organisation A with User A
        user_a = uuid.uuid4()
        token_a = make_test_token(user_a, "user_a_lifecycle@tenant-a.com")
        res_a = await client.post(
            "/api/v1/onboarding",
            json={"name": f"Lifecycle Tenant {uuid.uuid4().hex[:6]}", "organisation_type": "Private Limited Company"},
            headers={"Authorization": f"Bearer {token_a}"},
        )
        assert res_a.status_code == 201, res_a.text
        
        headers = {"Authorization": f"Bearer {token_a}"}

        # Provision client, driver, and vehicle via REST APIs under Postgres RLS
        c_res = await client.post(
            "/api/v1/crm/clients",
            json={"name": "Phase7 Client", "email": "cust@test.com", "phone": "+919999900001"},
            headers=headers,
        )
        assert c_res.status_code == 201, c_res.text
        cust_id = c_res.json()["id"]

        vendor_res = await client.post(
            "/api/v1/vendors",
            json={"name": "Phase7 Vendor", "phone": "+919999900009"},
            headers=headers,
        )
        assert vendor_res.status_code == 201, vendor_res.text
        vendor_id = vendor_res.json()["id"]

        d_res = await client.post(
            "/api/v1/drivers",
            json={
                "full_name": "Phase7 Driver",
                "phone": "+919999900002",
                "license_number": f"DL-{uuid.uuid4().hex[:8].upper()}",
            },
            headers=headers,
        )
        assert d_res.status_code == 201, d_res.text
        driver_id = d_res.json()["id"]

        v_res = await client.post(
            "/api/v1/vehicles",
            json={
                "registration_number": f"KA01P{uuid.uuid4().int % 9000 + 1000}",
                "vehicle_type": "TEMPO",
                "ownership_type": "OWNED",
                "fuel_type": "DIESEL",
                "vendor_id": vendor_id,
            },
            headers=headers,
        )
        assert v_res.status_code == 201, v_res.text
        vehicle_id = v_res.json()["id"]

        # Provision an operating unit, service, and active rate card for client (required before booking)
        ou_res = await client.post(
            "/api/v1/operations/operating-units",
            json={"code": f"OU-{uuid.uuid4().hex[:6].upper()}", "name": "Phase7 Ops Unit"},
            headers=headers,
        )
        assert ou_res.status_code == 201, ou_res.text
        operating_unit_id = ou_res.json()["id"]

        svc_res = await client.post(
            "/api/v1/services",
            json={
                "name": "Phase7 Cargo Spot",
                "service_category": "CARGO",
                "operating_unit_id": operating_unit_id,
                "client_id": cust_id,
            },
            headers=headers,
        )
        assert svc_res.status_code == 201, svc_res.text
        service_code = svc_res.json()["code"]
        assert service_code == "PHASE7_CARGO_SPOT"
        rc_res = await client.post(
            "/api/v1/rate-cards",
            json={
                "name": "Phase7 RC",
                "customer_id": cust_id,
                "service_id": svc_res.json()["id"],
                "initial_version": {
                    "customer_rules": [{"rule_type": "FIXED_TRIP", "name": "Client rate", "base_amount": 1000}],
                    "vendor_schedules": [{
                        "vendor_id": vendor_id,
                        "rules": [{"rule_type": "FIXED_TRIP", "name": "Vendor cost", "base_amount": 800}],
                    }],
                },
            },
            headers=headers,
        )
        assert rc_res.status_code in (200, 201), rc_res.text
        rate_cards_res = await client.get("/api/v1/rate-cards", headers=headers)
        assert rate_cards_res.status_code == 200, rate_cards_res.text
        selected_version_id = next(
            card for card in rate_cards_res.json() if card["id"] == rc_res.json()["id"]
        )["versions"][0]["id"]

        settings_res = await client.put(
            "/api/v1/organisations/booking-settings",
            json={"auto_confirm_requested_bookings": True},
            headers=headers,
        )
        assert settings_res.status_code == 200, settings_res.text
        assert settings_res.json()["auto_confirm_requested_bookings"] is True

        # 1. Create Booking directly (booking-requests endpoint removed)
        res = await client.post(
            "/api/v1/bookings",
            json={
                "customer_id": cust_id,
                "booking_type": service_code,
                "service_type": "CARGO",
                "status": "REQUESTED",
                "rate_card_version_id": selected_version_id,
                "duty_start_time": "2026-10-01T10:00:00Z",
                "route_info": {
                    "pickup_address": "Test Pickup",
                    "drop_address": "Test Drop",
                },
            },
            headers=headers,
        )
        assert res.status_code == 201, res.text
        booking_id = res.json()["id"]
        assert res.json()["status"] == "CONFIRMED"
        assert res.json()["rate_card_version_id"] == selected_version_id

        amendment = await client.post(
            f"/api/v1/bookings/{booking_id}/amend",
            json={
                "customer_id": cust_id,
                "booking_type": service_code,
                "service_type": "CARGO",
                "duty_start_time": "2026-10-01T11:00:00Z",
                "route_info": {
                    "pickup_address": "Amended Pickup",
                    "drop_address": "Test Drop",
                },
            },
            headers=headers,
        )
        assert amendment.status_code == 201, amendment.text
        assert amendment.json()["status"] == "DRAFT"
        assert amendment.json()["parent_booking_id"] == booking_id
        amendment_id = amendment.json()["id"]

        confirmed_amendment = await client.post(f"/api/v1/bookings/{amendment_id}/confirm", headers=headers)
        assert confirmed_amendment.status_code == 200, confirmed_amendment.text
        assert confirmed_amendment.json()["status"] == "CONFIRMED"
        assert confirmed_amendment.json()["rate_card_version_id"]

        original = await client.get(f"/api/v1/bookings/{booking_id}", headers=headers)
        assert original.status_code == 200, original.text
        assert original.json()["status"] == "CANCELLED"
        booking_id = amendment_id

        # 4. Create Duty from Booking
        duty_payload = {
            "scheduled_start_time": "2026-10-01T10:00:00Z",
            "scheduled_end_time": "2026-10-01T18:00:00Z",
            "vehicle_id": vehicle_id,
        }
        res = await client.post(f"/api/v1/bookings/{booking_id}/create-duty", json=duty_payload, headers=headers)
        assert res.status_code == 201, res.text
        duty = res.json()
        assert duty["status"] == "UNASSIGNED"
        duty_id = duty["id"]

        # 5. Pair Driver & Vehicle, then Assign Vehicle to Duty
        pair_res = await client.post(
            "/api/v1/operations/vehicle-driver-assignments",
            json={
                "vehicle_id": vehicle_id,
                "driver_id": driver_id,
                "assigned_at": "2026-10-01T00:00:00Z",
            },
            headers=headers,
        )
        assert pair_res.status_code == 201, pair_res.text
        res = await client.post(
            f"/api/v1/duties/{duty_id}/assign",
            json={"vehicle_id": vehicle_id},
            headers=headers,
        )
        assert res.status_code == 200, res.text
        assert res.json()["status"] == "ASSIGNED"

        # 6. Dispatch Duty
        res = await client.post(f"/api/v1/duties/{duty_id}/dispatch", headers=headers)
        assert res.status_code == 200, res.text
        assert res.json()["status"] == "DISPATCHED"
        
        # 7. Milestone updates
        res = await client.post(f"/api/v1/duties/{duty_id}/start", headers=headers)
        assert res.status_code == 200, res.text
        assert res.json()["status"] == "STARTED"

        res = await client.post(f"/api/v1/duties/{duty_id}/arrived-pickup", headers=headers)
        assert res.status_code == 200, res.text
        assert res.json()["status"] == "ARRIVED_PICKUP"

        res = await client.post(f"/api/v1/duties/{duty_id}/in-transit", headers=headers)
        assert res.status_code == 200, res.text
        assert res.json()["status"] == "IN_TRANSIT"

        res = await client.post(f"/api/v1/duties/{duty_id}/arrived-drop", headers=headers)
        assert res.status_code == 200, res.text
        assert res.json()["status"] == "ARRIVED_DROP"
        
        res = await client.post(f"/api/v1/duties/{duty_id}/complete", headers=headers)
        assert res.status_code == 200, res.text
        assert res.json()["status"] == "DUTY_COMPLETED"

        blocked_amendment = await client.post(
            f"/api/v1/bookings/{booking_id}/amend",
            json={
                "customer_id": cust_id,
                "booking_type": service_code,
                "service_type": "CARGO",
                "duty_start_time": "2026-10-01T12:00:00Z",
                "route_info": {"pickup_address": "Later Pickup", "drop_address": "Test Drop"},
            },
            headers=headers,
        )
        assert blocked_amendment.status_code == 409, blocked_amendment.text
