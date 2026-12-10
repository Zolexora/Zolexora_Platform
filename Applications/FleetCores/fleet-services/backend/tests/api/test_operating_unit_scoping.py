import datetime
import uuid
import pytest
from httpx import ASGITransport, AsyncClient

from app.db.session import AsyncSessionLocal, rls_bypass
from app.main import app
from app.modules.identity.organisations.membership_models import MemberStatus, OrganisationMember
from auth_support import token as make_test_token


@pytest.mark.asyncio
async def test_operating_unit_scoping_and_clientless_vehicleless_duty():
    """Verifies OU member assignment, hierarchy scoping, Driver/Vendor/Client exemptions,
    and creating duties without vehicle or client."""
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        commander_uid = uuid.uuid4()
        sub_a_staff_uid = uuid.uuid4()
        sub_a_staff_mid = uuid.uuid4()
        parent_staff_uid = uuid.uuid4()
        parent_staff_mid = uuid.uuid4()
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
        drv_headers = {"Authorization": f"Bearer {make_test_token(driver_uid, 'drv@test.com')}", "X-Organization-Id": str(org_id)}
        vnd_headers = {"Authorization": f"Bearer {make_test_token(vendor_uid, 'vnd@test.com')}", "X-Organization-Id": str(org_id)}
        cli_headers = {"Authorization": f"Bearer {make_test_token(client_uid, 'cli@test.com')}", "X-Organization-Id": str(org_id)}

        # Create ops staff role and assign to both staff members, plus persona read permissions
        ops_role_res = await client.post(
            "/api/v1/organisations/roles",
            json={
                "name": f"OpsStaff-{uuid.uuid4().hex[:4]}",
                "permissions": [
                    {"module_code": "operations", "page_code": "bookings", "action_code": "view"},
                    {"module_code": "operations", "page_code": "bookings", "action_code": "create"},
                    {"module_code": "operations", "page_code": "bookings", "action_code": "edit"},
                    {"module_code": "operations", "page_code": "dispatch", "action_code": "view"},
                    {"module_code": "operations", "page_code": "dispatch", "action_code": "assign"},
                    {"module_code": "operations", "page_code": "duties", "action_code": "view"},
                    {"module_code": "operations", "page_code": "duties", "action_code": "create"},
                    {"module_code": "operations", "page_code": "duties", "action_code": "edit"},
                ],
            },
            headers=cdr_headers,
        )
        assert ops_role_res.status_code == 201, ops_role_res.text
        ops_role_id = ops_role_res.json()["id"]

        for mid in (sub_a_staff_mid, parent_staff_mid):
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

        # Create Client, Vendor, Driver, Vehicle
        client_id = (await client.post("/api/v1/crm/clients", json={"name": "Acme Corp", "email": "cli@test.com"}, headers=cdr_headers)).json()["id"]
        vendor_id = (await client.post("/api/v1/vendors", json={"name": "Metro Fleet Vendor", "email": "vnd@test.com"}, headers=cdr_headers)).json()["id"]
        driver_id = (await client.post("/api/v1/drivers", json={"full_name": "Raju Driver", "phone": "+919900001111", "email": "drv@test.com"}, headers=cdr_headers)).json()["id"]
        vehicle_id = (await client.post("/api/v1/vehicles", json={"registration_number": f"DL01AB{uuid.uuid4().hex[:4].upper()}", "vehicle_type": "SEDAN", "vendor_id": vendor_id}, headers=cdr_headers)).json()["id"]

        now = datetime.datetime.now(datetime.timezone.utc)
        end = now + datetime.timedelta(hours=2)

        # 1. Direct Duty WITHOUT Vehicle and WITHOUT Client in Sub-A
        duty_a_res = await client.post(
            "/api/v1/duties",
            json={
                "operating_unit_id": ou_sub_a,
                "scheduled_start_time": now.isoformat(),
                "scheduled_end_time": end.isoformat(),
                "pickup_address": "Connaught Place",
                "drop_address": "Terminal 3",
                "notes": "Direct duty without vehicle & client",
            },
            headers=sub_a_headers,
        )
        assert duty_a_res.status_code == 201, duty_a_res.text
        duty_a = duty_a_res.json()
        assert duty_a["vehicle_id"] is None
        duty_a_detail = (await client.get(f"/api/v1/duties/{duty_a['id']}", headers=sub_a_headers)).json()
        assert duty_a_detail["booking"]["customer_id"] is None
        assert duty_a_detail["booking"]["operating_unit_id"] == ou_sub_a

        # Sub-A member CANNOT create duty in Sub-B
        blocked_create = await client.post(
            "/api/v1/duties",
            json={
                "operating_unit_id": ou_sub_b,
                "scheduled_start_time": now.isoformat(),
                "scheduled_end_time": end.isoformat(),
            },
            headers=sub_a_headers,
        )
        assert blocked_create.status_code == 403

        # 2. Commander creates a Duty in Sub-B with Client, Driver, and Vendor's Vehicle
        duty_b_res = await client.post(
            "/api/v1/duties",
            json={
                "customer_id": client_id,
                "operating_unit_id": ou_sub_b,
                "vehicle_id": vehicle_id,
                "driver_id": driver_id,
                "scheduled_start_time": now.isoformat(),
                "scheduled_end_time": end.isoformat(),
            },
            headers=cdr_headers,
        )
        assert duty_b_res.status_code == 201, duty_b_res.text
        duty_b_id = duty_b_res.json()["id"]

        # Check Sub-A staff ONLY sees Duty A, not Duty B, and gets 403 on Duty B detail
        sub_a_list = (await client.get("/api/v1/duties", headers=sub_a_headers)).json()
        assert {d["id"] for d in sub_a_list} == {duty_a["id"]}
        assert (await client.get(f"/api/v1/duties/{duty_b_id}", headers=sub_a_headers)).status_code == 403

        # Check Parent OU staff sees BOTH Sub-A and Sub-B duties
        parent_list = (await client.get("/api/v1/duties", headers=parent_headers)).json()
        assert {d["id"] for d in parent_list} == {duty_a["id"], duty_b_id}

        # Check Driver, Vendor, Client are EXEMPT from OU restriction and each sees Duty B (not Duty A)
        assert {d["id"] for d in (await client.get("/api/v1/duties", headers=drv_headers)).json()} == {duty_b_id}
        assert {d["id"] for d in (await client.get("/api/v1/duties", headers=vnd_headers)).json()} == {duty_b_id}
        assert {d["id"] for d in (await client.get("/api/v1/duties", headers=cli_headers)).json()} == {duty_b_id}
