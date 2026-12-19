"""Regression tests for unified Party/PartyProfile client & vendor roles."""

from decimal import Decimal
import uuid

import pytest
from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.tenant import TenantContext
from app.db.session import AsyncSessionLocal, rls_bypass
from app.modules.crm.clients.schemas import ClientCreate, ClientUpdate
from app.modules.crm.clients.service import ClientService
from app.modules.crm.vendors import service as vendor_service
from app.modules.crm.vendors.schemas import VendorCreate, VendorUpdate


def _make_tenant(org_id: uuid.UUID, actor_id: uuid.UUID) -> TenantContext:
    return TenantContext(
        organisation_id=org_id,
        user_id=actor_id,
        tenant_database_provider="POSTGRESQL",
        tenant_database_identifier="shared",
        cloudinary_prefix=f"zolexora/{org_id}",
        r2_prefix=f"zolexora/{org_id}",
    )


async def _create_org(db, org_id: uuid.UUID, label: str) -> None:
    await db.execute(
        text(
            "INSERT INTO organisations (id, name, organisation_type, status, created_at, updated_at) "
            "VALUES (:id, :name, 'Private Limited Company', 'ACTIVE', NOW(), NOW())"
        ),
        {"id": org_id, "name": f"Party Test {label} {org_id.hex[:6]}"},
    )


async def _cleanup_orgs(org_ids: list[uuid.UUID]) -> None:
    async with AsyncSessionLocal() as db:
        async with rls_bypass(db):
            for org_id in org_ids:
                await db.execute(text("DELETE FROM audit_logs WHERE organisation_id = :o"), {"o": org_id})
                await db.execute(text("DELETE FROM vehicles WHERE organisation_id = :o"), {"o": org_id})
                await db.execute(text("DELETE FROM party_profiles WHERE organisation_id = :o"), {"o": org_id})
                await db.execute(text("DELETE FROM parties WHERE organisation_id = :o"), {"o": org_id})
                await db.execute(text("DELETE FROM organisations WHERE id = :o"), {"o": org_id})
            await db.commit()


@pytest.mark.asyncio
async def test_dual_role_party_links_updates_and_soft_deactivates_independently():
    org_id = uuid.uuid4()
    actor_id = uuid.uuid4()
    gstin = f"29{uuid.uuid4().hex[:13].upper()}"
    pan = f"ABCDE{1000 + (uuid.uuid4().int % 8999)}F"
    zx_id = f"party-{uuid.uuid4().hex[:8]}@zolexora.com"
    tenant = _make_tenant(org_id, actor_id)

    async with AsyncSessionLocal() as db:
        async with rls_bypass(db):
            await _create_org(db, org_id, "DualRole")
            await db.commit()

    try:
        async with AsyncSessionLocal() as db:
            async with rls_bypass(db):
                client_svc = ClientService(db, tenant, current_user_id=actor_id)
                client = await client_svc.create_client(
                    ClientCreate(
                        name="Dual Role Logistics",
                        zolexora_id=zx_id,
                        gstin=gstin,
                        pan=pan,
                        payment_terms_days=45,
                        credit_limit=Decimal("250000.00"),
                    )
                )
                await db.commit()

                vendor = await vendor_service.create_vendor(
                    org_id=org_id,
                    actor_id=actor_id,
                    req=VendorCreate(
                        name="Dual Role Logistics",
                        zolexora_id=zx_id,
                        gstin=gstin,
                        pan=pan,
                        bank_account_number="998877665544",
                    ),
                    db=db,
                )

                assert vendor.id == client.id

                profile = (
                    await db.execute(
                        text(
                            "SELECT is_client, is_vendor, client_status, vendor_status, "
                            "payment_terms_days, bank_account_number "
                            "FROM public.party_profiles WHERE id = :id AND organisation_id = :o"
                        ),
                        {"id": client.id, "o": org_id},
                    )
                ).one()
                assert profile.is_client is True
                assert profile.is_vendor is True
                assert profile.client_status == "ACTIVE"
                assert profile.vendor_status == "ACTIVE"
                assert profile.payment_terms_days == 45
                assert profile.bank_account_number == "998877665544"

                # Updating vendor preserves client fields.
                updated_vendor = await vendor_service.update_vendor(
                    org_id=org_id,
                    vendor_id=vendor.id,
                    actor_id=actor_id,
                    req=VendorUpdate(bank_name="HDFC Bank"),
                    db=db,
                )
                assert updated_vendor.bank_name == "HDFC Bank"

                # Updating client preserves vendor fields.
                await client_svc.update_client(client.id, ClientUpdate(payment_terms_days=60))
                await db.commit()

                # Soft-deactivating vendor leaves client ACTIVE.
                await vendor_service.delete_vendor(
                    org_id=org_id,
                    vendor_id=vendor.id,
                    actor_id=actor_id,
                    db=db,
                )

                after = (
                    await db.execute(
                        text(
                            "SELECT is_client, is_vendor, client_status, vendor_status, "
                            "payment_terms_days, bank_name "
                            "FROM public.party_profiles WHERE id = :id AND organisation_id = :o"
                        ),
                        {"id": client.id, "o": org_id},
                    )
                ).one()
                assert after.is_client is True
                assert after.is_vendor is True
                assert after.client_status == "ACTIVE"
                assert after.vendor_status == "INACTIVE"
                assert after.payment_terms_days == 60
                assert after.bank_name == "HDFC Bank"
    finally:
        await _cleanup_orgs([org_id])


@pytest.mark.asyncio
async def test_ambiguous_party_identity_returns_409():
    org_id = uuid.uuid4()
    actor_id = uuid.uuid4()
    gstin_a = f"27{uuid.uuid4().hex[:13].upper()}"
    pan_b = f"PQRSX{1000 + (uuid.uuid4().int % 8999)}K"
    tenant = _make_tenant(org_id, actor_id)

    async with AsyncSessionLocal() as db:
        async with rls_bypass(db):
            await _create_org(db, org_id, "Ambiguous")
            await db.commit()

    try:
        async with AsyncSessionLocal() as db:
            async with rls_bypass(db):
                client_svc = ClientService(db, tenant, current_user_id=actor_id)
                await client_svc.create_client(ClientCreate(name="Client One", gstin=gstin_a))
                await client_svc.create_client(ClientCreate(name="Client Two", pan=pan_b))
                await db.commit()

                with pytest.raises(HTTPException) as exc:
                    await vendor_service.create_vendor(
                        org_id=org_id,
                        actor_id=actor_id,
                        req=VendorCreate(name="Ambiguous Vendor", gstin=gstin_a, pan=pan_b),
                        db=db,
                    )
                assert exc.value.status_code == 409
                assert "ambiguous" in exc.value.detail.lower()
    finally:
        await _cleanup_orgs([org_id])


@pytest.mark.asyncio
async def test_db_enforces_party_role_and_same_organisation_fk():
    org_a = uuid.uuid4()
    org_b = uuid.uuid4()
    client_only_a = uuid.uuid4()
    vendor_b = uuid.uuid4()

    async with AsyncSessionLocal() as db:
        async with rls_bypass(db):
            await _create_org(db, org_a, "OrgA")
            await _create_org(db, org_b, "OrgB")
            await db.execute(
                text("INSERT INTO parties (id, organisation_id, name, created_at, updated_at) VALUES (:id, :o, 'Client Only', NOW(), NOW())"),
                {"id": client_only_a, "o": org_a},
            )
            await db.execute(
                text(
                    "INSERT INTO party_profiles (id, organisation_id, is_client, is_vendor, client_status, payment_terms_days, credit_limit, created_at, updated_at) "
                    "VALUES (:id, :o, true, false, 'ACTIVE', 30, 0, NOW(), NOW())"
                ),
                {"id": client_only_a, "o": org_a},
            )
            await db.execute(
                text("INSERT INTO parties (id, organisation_id, name, created_at, updated_at) VALUES (:id, :o, 'Vendor B', NOW(), NOW())"),
                {"id": vendor_b, "o": org_b},
            )
            await db.execute(
                text(
                    "INSERT INTO party_profiles (id, organisation_id, is_client, is_vendor, vendor_type, vendor_status, created_at, updated_at) "
                    "VALUES (:id, :o, false, true, 'FLEET_SUPPLIER', 'ACTIVE', NOW(), NOW())"
                ),
                {"id": vendor_b, "o": org_b},
            )
            await db.commit()

    try:
        # 1. Client-only party cannot be assigned to vehicles.vendor_id.
        async with AsyncSessionLocal() as db:
            async with rls_bypass(db):
                with pytest.raises(IntegrityError):
                    await db.execute(
                        text(
                            "INSERT INTO vehicles (id, organisation_id, vendor_id, registration_number, vehicle_type, ownership_type, fuel_type, odometer_km, status, documents, created_at, updated_at) "
                            "VALUES (:id, :o, :v, :reg, 'SEDAN', 'ATTACHED', 'DIESEL', 0, 'AVAILABLE', '{}', NOW(), NOW())"
                        ),
                        {"id": uuid.uuid4(), "o": org_a, "v": client_only_a, "reg": f"KA01{uuid.uuid4().hex[:5].upper()}"},
                    )
                    await db.flush()
                await db.rollback()

        # 2. Vendor from org B cannot be assigned to vehicle in org A.
        async with AsyncSessionLocal() as db:
            async with rls_bypass(db):
                with pytest.raises(IntegrityError):
                    await db.execute(
                        text(
                            "INSERT INTO vehicles (id, organisation_id, vendor_id, registration_number, vehicle_type, ownership_type, fuel_type, odometer_km, status, documents, created_at, updated_at) "
                            "VALUES (:id, :o, :v, :reg, 'SEDAN', 'ATTACHED', 'DIESEL', 0, 'AVAILABLE', '{}', NOW(), NOW())"
                        ),
                        {"id": uuid.uuid4(), "o": org_a, "v": vendor_b, "reg": f"MH01{uuid.uuid4().hex[:5].upper()}"},
                    )
                    await db.flush()
                await db.rollback()
    finally:
        await _cleanup_orgs([org_a, org_b])
