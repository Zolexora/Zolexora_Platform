"""Employee (ZX-ORG) and platform-admin access as issued by the Zolexora auth service."""
import uuid

from httpx import ASGITransport, AsyncClient
from app.main import app
from auth_support import token


def auth(t: str) -> dict:
    return {"Authorization": f"Bearer {t}"}


async def test_employee_needs_provisioned_role_before_joining_linked_workspace():
    zx_org = f"ZX-ORG-{uuid.uuid4().hex[:4].upper()}-TEST-0001"
    owner, admin, employee = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        res = await client.post(
            "/api/v1/onboarding",
            json={"name": "Linked Fleet", "organisation_type": "Private Limited Company"},
            headers=auth(token(owner, "owner@fleet.test")),
        )
        assert res.status_code == 201
        org_id = res.json()["organisation"]["id"]

        emp = auth(token(employee, "driver@fleet.test", org_id=zx_org))
        # Not linked yet: no workspace, and employees can't create one
        me = await client.get("/api/v1/auth/me", headers=emp)
        assert me.status_code == 200 and me.json()["organisation_id"] is None
        assert me.json()["zolexora_org_id"] == zx_org
        assert (await client.get("/api/v1/organisations/me", headers=emp)).status_code == 403
        res = await client.post("/api/v1/onboarding", json={"name": "Nope", "organisation_type": "Startup"}, headers=emp)
        assert res.status_code == 403

        # Only platform admins (auth-service flag) can link
        link = f"/api/v1/admin/organisations/{org_id}/zolexora-org"
        res = await client.put(link, json={"zolexora_org_id": zx_org}, headers=auth(token(owner, "owner@fleet.test")))
        assert res.status_code == 403
        res = await client.put(
            link,
            json={"zolexora_org_id": zx_org},
            headers=auth(token(admin, "admin@zolexora.test", is_platform_admin=True)),
        )
        assert res.status_code == 200

        # Linking a workspace does not let an identity with no AuthGuard role enter.
        me = await client.get("/api/v1/auth/me", headers={**emp, "X-Organization-Id": str(uuid.uuid4())})
        assert me.json()["organisation_id"] is None
        assert (await client.get("/api/v1/organisations/me", headers=emp)).status_code == 403

        from app.db.session import AsyncSessionLocal, rls_bypass
        from sqlalchemy import text

        async with AsyncSessionLocal() as db:
            async with rls_bypass(db):
                member_count = (await db.execute(
                    text("SELECT count(*) FROM organisation_members WHERE organisation_id = :org AND user_id = :user"),
                    {"org": org_id, "user": employee},
                )).scalar_one()
        assert member_count == 0

        # AuthGuard members carry their required organisation role in the business session.
        assigned_emp = auth(token(
            employee,
            "driver@fleet.test",
            org_id=zx_org,
            account_type="member",
            role="Dispatcher",
            is_business_session=True,
        ))
        joined = await client.get("/api/v1/organisations/me", headers=assigned_emp)
        assert joined.status_code == 200 and joined.json()["id"] == org_id


async def test_invalid_or_missing_token_is_401():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get("/api/v1/auth/me", headers=auth("not-a-token"))).status_code == 401
        assert (await client.get("/api/v1/auth/me")).status_code == 401


async def test_mobile_bootstrap_resolves_driver_and_vendor_by_zolexora_id():
    from sqlalchemy import update
    from app.db.session import AsyncSessionLocal, rls_bypass
    from app.modules.crm.clients.models import PartyProfile
    from app.modules.fleet.drivers.models import Driver
    from app.modules.identity.organisations.membership_models import MemberStatus, OrganisationMember

    owner = uuid.uuid4()
    drv_uid = uuid.uuid4()
    vnd_uid = uuid.uuid4()
    drv_zxid = f"d{uuid.uuid4().hex[:6]}@zolexora.com"
    vnd_zxid = f"v{uuid.uuid4().hex[:6]}@zolexora.com"

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        cdr_headers = auth(token(owner, "owner-zx@fleet.test"))
        onboard = await client.post(
            "/api/v1/onboarding",
            json={"name": f"Mobile ZxId {uuid.uuid4().hex[:6]}", "organisation_type": "Private Limited Company"},
            headers=cdr_headers,
        )
        assert onboard.status_code == 201, onboard.text
        org_id = uuid.UUID(onboard.json()["organisation"]["id"])
        org_headers = {**cdr_headers, "X-Organization-Id": str(org_id)}

        drv_res = await client.post(
            "/api/v1/drivers",
            json={"full_name": "Zx Driver", "phone": "+919911002200"},
            headers=org_headers,
        )
        assert drv_res.status_code == 201, drv_res.text
        drv_id = uuid.UUID(drv_res.json()["id"])

        vnd_res = await client.post(
            "/api/v1/vendors",
            json={"name": "Zx Vendor"},
            headers=org_headers,
        )
        assert vnd_res.status_code == 201, vnd_res.text
        vnd_id = uuid.UUID(vnd_res.json()["id"])

        async with AsyncSessionLocal() as db:
            async with rls_bypass(db):
                await db.execute(update(Driver).where(Driver.id == drv_id).values(zolexora_id=drv_zxid))
                await db.execute(update(PartyProfile).where(PartyProfile.id == vnd_id).values(zolexora_id=vnd_zxid))
                for uid in (drv_uid, vnd_uid):
                    db.add(
                        OrganisationMember(
                            id=uuid.uuid4(),
                            organisation_id=org_id,
                            user_id=uid,
                            status=MemberStatus.ACTIVE,
                            is_creator=False,
                            is_commander=False,
                        )
                    )
                await db.commit()

        # Token with ONLY zolexora_id (no email or phone_number) resolves linked driver/vendor profiles
        drv_boot = await client.get(
            "/api/v1/auth/mobile-bootstrap",
            headers={**auth(token(drv_uid, None, zolexora_id=drv_zxid.upper())), "X-Organization-Id": str(org_id)},
        )
        assert drv_boot.status_code == 200, drv_boot.text
        assert drv_boot.json()["driver"]["id"] == str(drv_id)
        assert drv_boot.json()["vendor"] is None

        vnd_boot = await client.get(
            "/api/v1/auth/mobile-bootstrap",
            headers={**auth(token(vnd_uid, None, zolexora_id=vnd_zxid.upper())), "X-Organization-Id": str(org_id)},
        )
        assert vnd_boot.status_code == 200, vnd_boot.text
        assert vnd_boot.json()["vendor"]["id"] == str(vnd_id)
        assert vnd_boot.json()["driver"] is None
