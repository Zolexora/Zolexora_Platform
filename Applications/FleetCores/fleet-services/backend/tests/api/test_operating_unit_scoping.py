import datetime
import uuid
import pytest
from httpx import ASGITransport, AsyncClient

from app.db.session import AsyncSessionLocal, rls_bypass
from app.main import app
from app.modules.identity.organisations.membership_models import MemberStatus, OrganisationMember
from auth_support import token as make_test_token


@pytest.mark.asyncio
async def test_operating_unit_scoping_and_client_vehicle_required_for_duty():
    """Verifies OU member assignment, hierarchy scoping, Driver/Vendor/Client exemptions,
    and strict enforcement that a duty cannot be created without a client (booking) and vehicle."""
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        commander_uid = uuid.uuid4()
        sub_a_staff_uid = uuid.uuid4()
        sub_a_staff_mid = uuid.uuid4()
        parent_staff_uid = uuid.uuid4()
        parent_staff_mid = uuid.uuid4()
        unassigned_staff_uid = uuid.uuid4()
        unassigned_staff_mid = uuid.uuid4()
        driver_uid = uuid.uuid4()
        driver_mid = uuid.uuid4()
        vendor_uid = uuid.uuid4()
        vendor_mid = uuid.uuid4()
        client_uid = uuid.uuid4()
        client_mid = uuid.uuid4()

        cdr_token = make_test_token(commander_uid, "cdr@test.com")
        onboard_res = await client.post(
            "/api/v1/onboarding",
            json={"name": f"OU Scope Test {uuid.uuid4().hex[:6]}", "organisation_type": "Private Limited Company"},
            headers={"Authorization": f"Bearer {cdr_token}"},
        )
        assert onboard_res.status_code == 201, onboard_res.text
        org_id = uuid.UUID(onboard_res.json()["organisation"]["id"])

        async with AsyncSessionLocal() as db:
            async with rls_bypass(db):
                for mid, uid in (
                    (sub_a_staff_mid, sub_a_staff_uid),
                    (parent_staff_mid, parent_staff_uid),
                    (unassigned_staff_mid, unassigned_staff_uid),
                    (driver_mid, driver_uid),
                    (vendor_mid, vendor_uid),
                    (client_mid, client_uid),
                ):
                    db.add(
                        OrganisationMember(
                            id=mid,
                            organisation_id=org_id,
                            user_id=uid,
                            status=MemberStatus.ACTIVE,
                            is_creator=False,
                            is_commander=False,
                        )
                    )
                await db.commit()

        cdr_headers = {"Authorization": f"Bearer {cdr_token}", "X-Organization-Id": str(org_id)}
        sub_a_headers = {"Authorization": f"Bearer {make_test_token(sub_a_staff_uid, 'suba@test.com')}", "X-Organization-Id": str(org_id)}
        parent_headers = {"Authorization": f"Bearer {make_test_token(parent_staff_uid, 'parent@test.com')}", "X-Organization-Id": str(org_id)}
        unassigned_headers = {"Authorization": f"Bearer {make_test_token(unassigned_staff_uid, 'unassigned@test.com')}", "X-Organization-Id": str(org_id)}
        drv_headers = {"Authorization": f"Bearer {make_test_token(driver_uid, 'drv@test.com')}", "X-Organization-Id": str(org_id)}
        vnd_headers = {"Authorization": f"Bearer {make_test_token(vendor_uid, 'vnd@test.com')}", "X-Organization-Id": str(org_id)}
        cli_headers = {"Authorization": f"Bearer {make_test_token(client_uid, 'cli@test.com')}", "X-Organization-Id": str(org_id)}

        ops_role_res = await client.post(
            "/api/v1/organisations/roles",
            json={
                "name": f"OpsStaff-{uuid.uuid4().hex[:4]}",
                "permissions": [
                    {"module_code": "operations", "page_code": "bookings", "action_code": "view"},
                    {"module_code": "operations", "page_code": "bookings", "action_code": "create"},
                    {"module_code": "operations", "page_code": "bookings", "action_code": "edit"},
                    {"module_code": "operations", "page_code": "bookings", "action_code": "confirm"},
                    {"module_code": "operations", "page_code": "dispatch", "action_code": "view"},
                    {"module_code": "operations", "page_code": "dispatch", "action_code": "assign"},
                    {"module_code": "operations", "page_code": "duties", "action_code": "view"},
                    {"module_code": "operations", "page_code": "duties", "action_code": "create"},
                    {"module_code": "operations", "page_code": "duties", "action_code": "edit"},
                    {"module_code": "operations", "page_code": "vehicle_driver_assignments", "action_code": "view"},
                    {"module_code": "operations", "page_code": "vehicle_driver_assignments", "action_code": "assign"},
                    {"module_code": "fleet", "page_code": "vehicles", "action_code": "create"},
                    {"module_code": "fleet", "page_code": "vehicles", "action_code": "edit"},
                ],
            },
            headers=cdr_headers,
        )
        assert ops_role_res.status_code == 201, ops_role_res.text
        ops_role_id = ops_role_res.json()["id"]

        for mid in (sub_a_staff_mid, parent_staff_mid, unassigned_staff_mid):
            r = await client.put(f"/api/v1/organisations/members/{mid}/role", json={"role_id": ops_role_id}, headers=cdr_headers)
            assert r.status_code == 200

        # Create Parent OU and two Sub OUs (Sub-A, Sub-B)
        ou_parent = (await client.post("/api/v1/operations/operating-units", json={"code": "NORTH", "name": "North HQ"}, headers=cdr_headers)).json()["id"]
        ou_sub_a = (await client.post("/api/v1/operations/operating-units", json={"code": "DEL-A", "name": "Delhi Zone A", "parent_operating_unit_id": ou_parent}, headers=cdr_headers)).json()["id"]
        ou_sub_b = (await client.post("/api/v1/operations/operating-units", json={"code": "DEL-B", "name": "Delhi Zone B", "parent_operating_unit_id": ou_parent}, headers=cdr_headers)).json()["id"]

        # Assign sub_a_staff to Sub-A and parent_staff to Parent
        res_m1 = await client.post(
            f"/api/v1/operations/operating-units/{ou_sub_a}/members",
            json={"member_id": str(sub_a_staff_mid), "user_id": str(sub_a_staff_uid), "member_email": "suba@test.com"},
            headers=cdr_headers,
        )
        assert res_m1.status_code == 201, res_m1.text
        res_m2 = await client.post(
            f"/api/v1/operations/operating-units/{ou_parent}/members",
            json={"member_id": str(parent_staff_mid), "user_id": str(parent_staff_uid), "member_email": "parent@test.com"},
            headers=cdr_headers,
        )
        assert res_m2.status_code == 201, res_m2.text

        # Create Clients, Vendor, Driver, Vehicles, Services & Rate Cards
        client_id = (await client.post("/api/v1/crm/clients", json={"name": "Acme Corp", "email": "cli@test.com"}, headers=cdr_headers)).json()["id"]
        beta_client_id = (await client.post("/api/v1/crm/clients", json={"name": "Beta Corp", "email": "beta@test.com"}, headers=cdr_headers)).json()["id"]
        vendor_create_res = await client.post(
            "/api/v1/vendors",
            json={
                "name": "Metro Fleet Vendor",
                "email": "vnd@test.com",
                "bank_account_number": "1234567890",
            },
            headers=cdr_headers,
        )
        assert vendor_create_res.status_code == 201, vendor_create_res.text
        vendor_data = vendor_create_res.json()
        assert vendor_data["vendor_code"].startswith("VND-")
        vendor_id = vendor_data["id"]
        create_history_res = await client.get(f"/api/v1/vendors/{vendor_id}/history", headers=cdr_headers)
        assert create_history_res.status_code == 200, create_history_res.text
        create_history = next(item for item in create_history_res.json() if item["action"] == "VENDOR_CREATED")
        assert create_history["metadata"]["new_values"]["name"] == "Metro Fleet Vendor"
        assert create_history["metadata"]["new_values"]["bank_account_number"] == "******7890"
        vendor_update_res = await client.patch(
            f"/api/v1/vendors/{vendor_id}",
            json={"bank_name": "Updated Test Bank"},
            headers=cdr_headers,
        )
        assert vendor_update_res.status_code == 200, vendor_update_res.text
        update_history_res = await client.get(f"/api/v1/vendors/{vendor_id}/history", headers=cdr_headers)
        update_history = next(item for item in update_history_res.json() if item["action"] == "VENDOR_UPDATED")
        assert update_history["metadata"]["old_values"]["bank_name"] is None
        assert update_history["metadata"]["new_values"]["bank_name"] == "Updated Test Bank"
        other_vendor_id = (await client.post("/api/v1/vendors", json={"name": "Other Fleet Vendor", "email": "other-vnd@test.com"}, headers=cdr_headers)).json()["id"]
        driver_id = (await client.post("/api/v1/drivers", json={"full_name": "Raju Driver", "phone": "+919900001111", "email": "drv@test.com"}, headers=cdr_headers)).json()["id"]
        vehicle_a_reg = f"DL01A{uuid.uuid4().hex[:4].upper()}"
        vehicle_a_res = await client.post("/api/v1/vehicles", json={"registration_number": vehicle_a_reg, "vehicle_type": "SEDAN", "vendor_id": other_vendor_id, "operating_unit_id": ou_sub_a}, headers=cdr_headers)
        assert vehicle_a_res.status_code == 201, vehicle_a_res.text
        assert vehicle_a_res.json()["operating_unit_id"] == ou_sub_a
        assert vehicle_a_res.json()["operating_unit_code"] == "DEL-A"
        vehicle_a_id = vehicle_a_res.json()["id"]
        vehicle_b_reg = f"DL01B{uuid.uuid4().hex[:4].upper()}"
        vehicle_b_res = await client.post("/api/v1/vehicles", json={"registration_number": vehicle_b_reg, "vehicle_type": "SEDAN", "vendor_id": vendor_id, "operating_unit_id": ou_sub_b}, headers=cdr_headers)
        assert vehicle_b_res.status_code == 201, vehicle_b_res.text
        vehicle_b_id = vehicle_b_res.json()["id"]

        svc_a_res = await client.post(
            "/api/v1/services",
            json={"name": f"SubA Service {uuid.uuid4().hex[:4]}", "operating_unit_id": ou_sub_a, "client_id": client_id, "service_category": "PASSENGER"},
            headers=cdr_headers,
        )
        assert svc_a_res.status_code == 201, svc_a_res.text
        svc_a_id = svc_a_res.json()["id"]
        svc_a_code = svc_a_res.json()["code"]

        svc_b_res = await client.post(
            "/api/v1/services",
            json={"name": f"SubB Service {uuid.uuid4().hex[:4]}", "operating_unit_id": ou_sub_b, "client_id": client_id, "service_category": "PASSENGER"},
            headers=cdr_headers,
        )
        assert svc_b_res.status_code == 201, svc_b_res.text
        svc_b_id = svc_b_res.json()["id"]
        svc_b_code = svc_b_res.json()["code"]

        svc_beta_b_res = await client.post(
            "/api/v1/services",
            json={"name": f"Beta SubB Service {uuid.uuid4().hex[:4]}", "operating_unit_id": ou_sub_b, "client_id": beta_client_id, "service_category": "PASSENGER"},
            headers=cdr_headers,
        )
        assert svc_beta_b_res.status_code == 201, svc_beta_b_res.text
        svc_beta_b_id = svc_beta_b_res.json()["id"]
        svc_beta_b_code = svc_beta_b_res.json()["code"]

        for svc_id, svc_code, cust_id in (
            (svc_a_id, svc_a_code, client_id),
            (svc_b_id, svc_b_code, client_id),
            (svc_beta_b_id, svc_beta_b_code, beta_client_id),
        ):
            rc = await client.post(
                "/api/v1/rate-cards",
                json={
                    "name": f"RC-{svc_code}",
                    "customer_id": cust_id,
                    "service_id": svc_id,
                    "initial_version": {
                        "customer_rules": [{"rule_type": "FIXED_TRIP", "name": "Flat", "base_amount": 1000}],
                    },
                },
                headers=cdr_headers,
            )
            assert rc.status_code in (200, 201), rc.text

        now = datetime.datetime.now(datetime.timezone.utc)
        end = now + datetime.timedelta(hours=2)

        # 1. Creating a booking WITHOUT client is rejected (422)
        bad_booking = await client.post(
            "/api/v1/bookings",
            json={"booking_type": svc_a_code, "service_type": "PASSENGER", "operating_unit_id": ou_sub_a},
            headers=sub_a_headers,
        )
        assert bad_booking.status_code == 422

        # Create & confirm Booking A in Sub-A
        # First verify OU-scoped supervisor WITHOUT crm.clients.view / finance.rate_cards.view / fleet.vehicles.view
        # can still load all Create Booking / Generate Duty dropdowns, strictly scoped via OU services
        sub_a_clients = await client.get("/api/v1/crm/clients", headers=sub_a_headers)
        assert sub_a_clients.status_code == 200
        assert {c["id"] for c in sub_a_clients.json()} == {client_id}
        assert (await client.get(f"/api/v1/crm/clients/{client_id}", headers=sub_a_headers)).status_code == 200
        assert (await client.get(f"/api/v1/crm/clients/{beta_client_id}", headers=sub_a_headers)).status_code == 403
        sub_a_svcs = await client.get(f"/api/v1/services?active_only=true&client_id={client_id}", headers=sub_a_headers)
        assert sub_a_svcs.status_code == 200
        assert {s["code"] for s in sub_a_svcs.json()} == {svc_a_code}
        sub_a_rcs = await client.get("/api/v1/rate-cards", headers=sub_a_headers)
        assert sub_a_rcs.status_code == 200
        assert {r["name"] for r in sub_a_rcs.json()} == {f"RC-{svc_a_code}"}
        sub_a_vehicles = await client.get("/api/v1/vehicles", headers=sub_a_headers)
        assert sub_a_vehicles.status_code == 200
        assert {v["id"] for v in sub_a_vehicles.json()} == {vehicle_a_id}
        assert (await client.get(f"/api/v1/vehicles/{vehicle_b_id}", headers=sub_a_headers)).status_code == 403
        assert (await client.patch(f"/api/v1/vehicles/{vehicle_b_id}", json={"make": "Hack"}, headers=sub_a_headers)).status_code == 403
        assert (await client.patch(f"/api/v1/vehicles/{vehicle_a_id}", json={"operating_unit_id": ou_sub_b}, headers=sub_a_headers)).status_code == 403
        assert (await client.post("/api/v1/vehicles", json={"registration_number": f"DL01X{uuid.uuid4().hex[:4].upper()}", "vehicle_type": "SEDAN", "vendor_id": vendor_id, "operating_unit_id": ou_sub_b}, headers=sub_a_headers)).status_code == 403

        booking_a_res = await client.post(
            "/api/v1/bookings",
            json={
                "customer_id": client_id,
                "operating_unit_id": ou_sub_a,
                "booking_type": svc_a_code,
                "service_type": "PASSENGER",
                "duty_start_time": now.isoformat(),
                "route_info": {"pickup_address": "Connaught Place", "drop_address": "Terminal 3"},
            },
            headers=sub_a_headers,
        )
        assert booking_a_res.status_code == 201, booking_a_res.text
        booking_a_id = booking_a_res.json()["id"]
        assert (await client.post(f"/api/v1/bookings/{booking_a_id}/confirm", headers=sub_a_headers)).status_code == 200

        # Sub-A member CANNOT create booking in Sub-B
        blocked_booking_b = await client.post(
            "/api/v1/bookings",
            json={
                "customer_id": client_id,
                "operating_unit_id": ou_sub_b,
                "booking_type": svc_b_code,
                "service_type": "PASSENGER",
            },
            headers=sub_a_headers,
        )
        assert blocked_booking_b.status_code == 403

        # 2. Creating a Duty WITHOUT vehicle OR WITHOUT booking_id/client is rejected (422)
        assert (
            await client.post(
                "/api/v1/duties",
                json={"booking_id": booking_a_id, "scheduled_start_time": now.isoformat(), "scheduled_end_time": end.isoformat()},
                headers=sub_a_headers,
            )
        ).status_code == 422
        assert (
            await client.post(
                f"/api/v1/bookings/{booking_a_id}/create-duty",
                json={"scheduled_start_time": now.isoformat(), "scheduled_end_time": end.isoformat()},
                headers=sub_a_headers,
            )
        ).status_code == 422
        assert (
            await client.post(
                "/api/v1/duties",
                json={"vehicle_id": vehicle_a_id, "scheduled_start_time": now.isoformat(), "scheduled_end_time": end.isoformat()},
                headers=sub_a_headers,
            )
        ).status_code == 422

        # 3. Sub-A member CANNOT assign Sub-B vehicle to Booking A duty or pair it with a driver
        assert (
            await client.post(
                "/api/v1/duties",
                json={
                    "booking_id": booking_a_id,
                    "vehicle_id": vehicle_b_id,
                    "scheduled_start_time": now.isoformat(),
                    "scheduled_end_time": end.isoformat(),
                },
                headers=sub_a_headers,
            )
        ).status_code == 403
        assert (
            await client.post(
                "/api/v1/operations/vehicle-driver-assignments",
                json={"vehicle_id": vehicle_b_id, "driver_id": driver_id},
                headers=sub_a_headers,
            )
        ).status_code == 403

        # Create Duty A with Booking (Client) + Vehicle in Sub-A
        duty_a_res = await client.post(
            "/api/v1/duties",
            json={
                "booking_id": booking_a_id,
                "vehicle_id": vehicle_a_id,
                "scheduled_start_time": now.isoformat(),
                "scheduled_end_time": end.isoformat(),
            },
            headers=sub_a_headers,
        )
        assert duty_a_res.status_code == 201, duty_a_res.text
        duty_a_id = duty_a_res.json()["id"]

        driver_a_id = (await client.post("/api/v1/drivers", json={"full_name": "SubA Driver", "phone": "+919900002222", "email": "drva@test.com"}, headers=cdr_headers)).json()["id"]
        pair_a_res = await client.post(
            "/api/v1/operations/vehicle-driver-assignments",
            json={"vehicle_id": vehicle_a_id, "driver_id": driver_a_id, "assigned_at": now.isoformat()},
            headers=sub_a_headers,
        )
        assert pair_a_res.status_code == 201, pair_a_res.text
        pair_b_res = await client.post(
            "/api/v1/operations/vehicle-driver-assignments",
            json={"vehicle_id": vehicle_b_id, "driver_id": driver_id, "assigned_at": now.isoformat()},
            headers=cdr_headers,
        )
        assert pair_b_res.status_code == 201, pair_b_res.text
        assert {a["vehicle_id"] for a in (await client.get("/api/v1/operations/vehicle-driver-assignments", headers=sub_a_headers)).json()} == {vehicle_a_id}

        # 4. Commander creates Booking B & Duty B in Sub-B with Client, Driver, and Vendor's Vehicle
        booking_b_id = (
            await client.post(
                "/api/v1/bookings",
                json={
                    "customer_id": client_id,
                    "operating_unit_id": ou_sub_b,
                    "booking_type": svc_b_code,
                    "service_type": "PASSENGER",
                    "duty_start_time": now.isoformat(),
                    "route_info": {"pickup_address": "Cyber Hub", "drop_address": "Noida Sec 62"},
                },
                headers=cdr_headers,
            )
        ).json()["id"]
        assert (await client.post(f"/api/v1/bookings/{booking_b_id}/confirm", headers=cdr_headers)).status_code == 200
        duty_b_res = await client.post(
            "/api/v1/duties",
            json={
                "booking_id": booking_b_id,
                "vehicle_id": vehicle_b_id,
                "scheduled_start_time": now.isoformat(),
                "scheduled_end_time": end.isoformat(),
            },
            headers=cdr_headers,
        )
        assert duty_b_res.status_code == 201, duty_b_res.text
        duty_b_id = duty_b_res.json()["id"]
        assert duty_b_res.json()["driver_id"] == driver_id

        # Sub-A staff ONLY sees Duty A, gets 403 on Duty B detail, and dashboard KPIs reflect only Sub-A
        assert {d["id"] for d in (await client.get("/api/v1/duties", headers=sub_a_headers)).json()} == {duty_a_id}
        assert (await client.get(f"/api/v1/duties/{duty_b_id}", headers=sub_a_headers)).status_code == 403
        sub_a_dash = (await client.get("/api/v1/auth/dashboard-summary", headers=sub_a_headers)).json()
        assert sub_a_dash["counts"]["duties_total"] == 1
        assert sub_a_dash["counts"]["bookings_total"] == 1
        assert sub_a_dash["counts"]["vehicles_total"] == 1
        assert sub_a_dash["counts"]["customers_total"] == 1
        assert len(sub_a_dash["recent_active_duties"]) == 1

        # Parent OU staff sees BOTH Sub-A and Sub-B duties, vehicles, clients, rate cards, and dashboard totals
        assert {d["id"] for d in (await client.get("/api/v1/duties", headers=parent_headers)).json()} == {duty_a_id, duty_b_id}
        assert {v["id"] for v in (await client.get("/api/v1/vehicles", headers=parent_headers)).json()} == {vehicle_a_id, vehicle_b_id}
        assert {a["vehicle_id"] for a in (await client.get("/api/v1/operations/vehicle-driver-assignments", headers=parent_headers)).json()} == {vehicle_a_id, vehicle_b_id}
        parent_clients = (await client.get("/api/v1/crm/clients", headers=parent_headers)).json()
        assert {c["id"] for c in parent_clients} == {client_id, beta_client_id}
        first_client_page = await client.get("/api/v1/crm/clients?skip=0&limit=1", headers=parent_headers)
        second_client_page = await client.get("/api/v1/crm/clients?skip=1&limit=1", headers=parent_headers)
        assert first_client_page.status_code == second_client_page.status_code == 200
        assert len(first_client_page.json()) == len(second_client_page.json()) == 1
        assert {c["id"] for c in first_client_page.json() + second_client_page.json()} == {client_id, beta_client_id}
        assert {r["name"] for r in (await client.get("/api/v1/rate-cards", headers=parent_headers)).json()} == {
            f"RC-{svc_a_code}",
            f"RC-{svc_b_code}",
            f"RC-{svc_beta_b_code}",
        }
        parent_dash = (await client.get("/api/v1/auth/dashboard-summary", headers=parent_headers)).json()
        assert parent_dash["counts"]["duties_total"] == 2
        assert parent_dash["counts"]["bookings_total"] == 2
        assert parent_dash["counts"]["vehicles_total"] == 2
        assert parent_dash["counts"]["customers_total"] == 2

        # Staff member NOT assigned to any Operating Unit sees ZERO duties/bookings/services/clients/rate-cards/vehicles/dashboard counts and gets 403 on mutations/detail
        assert (await client.get("/api/v1/duties", headers=unassigned_headers)).json() == []
        assert (await client.get("/api/v1/bookings", headers=unassigned_headers)).json() == []
        assert (await client.get("/api/v1/services", headers=unassigned_headers)).json() == []
        assert (await client.get("/api/v1/crm/clients", headers=unassigned_headers)).json() == []
        assert (await client.get("/api/v1/rate-cards", headers=unassigned_headers)).json() == []
        assert (await client.get("/api/v1/vehicles", headers=unassigned_headers)).json() == []
        assert (await client.get("/api/v1/operations/vehicle-driver-assignments", headers=unassigned_headers)).json() == []
        unassigned_dash = (await client.get("/api/v1/auth/dashboard-summary", headers=unassigned_headers)).json()
        assert unassigned_dash["counts"]["duties_total"] == 0
        assert unassigned_dash["counts"]["active_duties"] == 0
        assert unassigned_dash["counts"]["bookings_total"] == 0
        assert unassigned_dash["counts"]["vehicles_total"] == 0
        assert unassigned_dash["counts"]["customers_total"] == 0
        assert unassigned_dash["recent_active_duties"] == []
        assert unassigned_dash["recent_pending_requests"] == []
        assert (await client.get(f"/api/v1/duties/{duty_a_id}", headers=unassigned_headers)).status_code == 403
        assert (
            await client.post(
                "/api/v1/duties",
                json={
                    "booking_id": booking_a_id,
                    "vehicle_id": vehicle_a_id,
                    "scheduled_start_time": now.isoformat(),
                    "scheduled_end_time": end.isoformat(),
                },
                headers=unassigned_headers,
            )
        ).status_code == 403

        # Driver & Vendor are EXEMPT from OU restriction and each sees Duty B; Client sees BOTH client bookings/duties across OUs
        assert {d["id"] for d in (await client.get("/api/v1/duties", headers=drv_headers)).json()} == {duty_b_id}
        assert {d["id"] for d in (await client.get("/api/v1/duties", headers=vnd_headers)).json()} == {duty_b_id}
        assert {d["id"] for d in (await client.get("/api/v1/duties", headers=cli_headers)).json()} == {duty_a_id, duty_b_id}

        # Bulk Edit Existing Vehicles: Sub-A can bulk-update Sub-A vehicle, is blocked on Sub-B/unknown/cross-OU move; unassigned is 403
        assert (
            await client.post(
                "/api/v1/vehicles/bulk-update",
                json={"vehicles": [{"registration_number": vehicle_a_reg, "make": "Blocked"}]},
                headers=unassigned_headers,
            )
        ).status_code == 403

        bulk_edit_res = await client.post(
            "/api/v1/vehicles/bulk-update",
            json={
                "vehicles": [
                    {"registration_number": vehicle_a_reg, "make": "Maruti", "model": "Dzire Tour", "operating_unit_code": "NORTH", "sub_operating_unit_code": "DEL-A"},
                    {"registration_number": vehicle_b_reg, "make": "CrossOU"},
                    {"registration_number": vehicle_a_reg + "X", "make": "Missing"},
                ]
            },
            headers=sub_a_headers,
        )
        assert bulk_edit_res.status_code == 200, bulk_edit_res.text
        assert bulk_edit_res.json()["succeeded"] == 1
        assert bulk_edit_res.json()["failed"] == 2
        updated_a = (await client.get(f"/api/v1/vehicles/{vehicle_a_id}", headers=sub_a_headers)).json()
        assert updated_a["make"] == "Maruti"
        assert updated_a["model"] == "Dzire Tour"
        assert updated_a["operating_unit_id"] == ou_sub_a

        # Bulk Edit with create_missing=True creates missing vehicle in allowed OU & rejects cross-OU creation
        new_bulk_reg = f"DL01C{uuid.uuid4().hex[:4].upper()}"
        upsert_res = await client.post(
            "/api/v1/vehicles/bulk-update",
            json={
                "create_missing": True,
                "vehicles": [
                    {"registration_number": new_bulk_reg, "make": "Hyundai", "sub_operating_unit_code": "DEL-A", "vendor_code": vendor_data["vendor_code"]},
                    {"registration_number": f"DL01D{uuid.uuid4().hex[:4].upper()}", "make": "Kia", "sub_operating_unit_code": "DEL-B"},
                ],
            },
            headers=sub_a_headers,
        )
        assert upsert_res.status_code == 200, upsert_res.text
        assert upsert_res.json()["succeeded"] == 1
        assert upsert_res.json()["failed"] == 1
