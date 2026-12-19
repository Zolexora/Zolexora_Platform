import uuid
import pytest
from sqlalchemy import text
from app.db.session import AsyncSessionLocal


@pytest.mark.asyncio
async def test_postgres_engine_row_level_security():
    """
    Verifies that PostgreSQL Row-Level Security (RLS) is strictly enforced at the
    database engine level across multi-tenant tables.
    """
    org_a = uuid.uuid4()
    org_b = uuid.uuid4()
    vendor_a = uuid.uuid4()
    vendor_b = uuid.uuid4()

    async with AsyncSessionLocal() as session:
        # 1. Setup two organizations in bypass mode
        await session.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))
        await session.execute(
            text("INSERT INTO organisations (id, name, organisation_type, status, created_at, updated_at) "
                 "VALUES (:id, :name, 'Private Limited Company', 'ACTIVE', NOW(), NOW())"),
            {"id": org_a, "name": f"Org A {org_a.hex[:6]}"}
        )
        await session.execute(
            text("INSERT INTO organisations (id, name, organisation_type, status, created_at, updated_at) "
                 "VALUES (:id, :name, 'Private Limited Company', 'ACTIVE', NOW(), NOW())"),
            {"id": org_b, "name": f"Org B {org_b.hex[:6]}"}
        )
        for vendor_id, org_id in [(vendor_a, org_a), (vendor_b, org_b)]:
            await session.execute(
                text("INSERT INTO parties (id, organisation_id, name, created_at, updated_at) "
                     "VALUES (:id, :org, 'Test Fleet Supplier', NOW(), NOW())"),
                {"id": vendor_id, "org": org_id},
            )
            await session.execute(
                text("INSERT INTO party_profiles (id, organisation_id, is_vendor, vendor_type, vendor_status, created_at, updated_at) "
                     "VALUES (:id, :org, true, 'FLEET_SUPPLIER', 'ACTIVE', NOW(), NOW())"),
                {"id": vendor_id, "org": org_id},
            )

        # Insert vehicles for both orgs
        veh_a_id = uuid.uuid4()
        veh_b_id = uuid.uuid4()
        await session.execute(
            text("INSERT INTO vehicles (id, organisation_id, vendor_id, registration_number, vehicle_type, ownership_type, fuel_type, odometer_km, status, documents, created_at, updated_at) "
                 "VALUES (:id, :org_id, :vendor_id, :reg, 'TRUCK', 'ATTACHED', 'DIESEL', 0.0, 'AVAILABLE', '{}', NOW(), NOW())"),
            {"id": veh_a_id, "org_id": org_a, "vendor_id": vendor_a, "reg": f"DL-{org_a.hex[:4]}"}
        )
        await session.execute(
            text("INSERT INTO vehicles (id, organisation_id, vendor_id, registration_number, vehicle_type, ownership_type, fuel_type, odometer_km, status, documents, created_at, updated_at) "
                 "VALUES (:id, :org_id, :vendor_id, :reg, 'TRUCK', 'ATTACHED', 'DIESEL', 0.0, 'AVAILABLE', '{}', NOW(), NOW())"),
            {"id": veh_b_id, "org_id": org_b, "vendor_id": vendor_b, "reg": f"MH-{org_b.hex[:4]}"}
        )
        await session.commit()

    # 2. Test Tenant A Scope
    async with AsyncSessionLocal() as session:
        await session.execute(text("SELECT set_config('app.current_organisation_id', :org_id, true)"), {"org_id": str(org_a)})
        result = await session.execute(text("SELECT id, organisation_id FROM vehicles"))
        rows = result.fetchall()
        
        # Must only see Org A's vehicle
        assert len(rows) == 1
        assert rows[0][0] == veh_a_id
        assert rows[0][1] == org_a

    # 3. Test Tenant B Scope
    async with AsyncSessionLocal() as session:
        await session.execute(text("SELECT set_config('app.current_organisation_id', :org_id, true)"), {"org_id": str(org_b)})
        result = await session.execute(text("SELECT id, organisation_id FROM vehicles"))
        rows = result.fetchall()
        
        # Must only see Org B's vehicle
        assert len(rows) == 1
        assert rows[0][0] == veh_b_id
        assert rows[0][1] == org_b

    # 4. Test Unset Context (Deny-by-default)
    async with AsyncSessionLocal() as session:
        # No app.current_organisation_id set
        result = await session.execute(text("SELECT id FROM vehicles"))
        rows = result.fetchall()
        # Zero rows must be returned when no tenant context is set
        assert len(rows) == 0

    # 5. Test Cross-Tenant Tampering (WITH CHECK violation)
    async with AsyncSessionLocal() as session:
        await session.execute(text("SELECT set_config('app.current_organisation_id', :org_id, true)"), {"org_id": str(org_a)})
        
        # Org A attempts to insert a record pretending to be Org B
        tamper_id = uuid.uuid4()
        with pytest.raises(Exception) as excinfo:
            await session.execute(
                text("INSERT INTO vehicles (id, organisation_id, vendor_id, registration_number, vehicle_type, ownership_type, fuel_type, odometer_km, status, documents, created_at, updated_at) "
                     "VALUES (:id, :org_id, :vendor_id, 'HACK-01', 'TRUCK', 'ATTACHED', 'DIESEL', 0.0, 'AVAILABLE', '{}', NOW(), NOW())"),
                {"id": tamper_id, "org_id": org_b, "vendor_id": vendor_b}
            )
            await session.flush()
        
        # PostgreSQL must reject with RLS check violation
        assert "violates row-level security policy" in str(excinfo.value).lower()

    # 6. Test Commander Bypass Mode
    async with AsyncSessionLocal() as session:
        await session.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))
        result = await session.execute(text(f"SELECT id FROM vehicles WHERE id IN ('{veh_a_id}', '{veh_b_id}')"))
        rows = result.fetchall()
        assert len(rows) == 2

    # Cleanup
    async with AsyncSessionLocal() as session:
        await session.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))
        await session.execute(text(f"DELETE FROM vehicles WHERE id IN ('{veh_a_id}', '{veh_b_id}')"))
        await session.execute(text(f"DELETE FROM parties WHERE id IN ('{vendor_a}', '{vendor_b}')"))
        await session.execute(text(f"DELETE FROM organisations WHERE id IN ('{org_a}', '{org_b}')"))
        await session.commit()


@pytest.mark.asyncio
async def test_booking_templates_rls_isolation():
    """Template booking rows (merged shift rosters) must be invisible across tenants."""
    org_a = uuid.uuid4()
    org_b = uuid.uuid4()

    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))
        for org_id, name in [(org_a, f"RLS-A-{org_a.hex[:6]}"), (org_b, f"RLS-B-{org_b.hex[:6]}")]:
            await s.execute(
                text("INSERT INTO organisations (id, name, organisation_type, status, created_at, updated_at) "
                     "VALUES (:id, :name, 'Private Limited Company', 'ACTIVE', NOW(), NOW())"),
                {"id": org_id, "name": name},
            )
        client_a = uuid.uuid4()
        client_b = uuid.uuid4()
        rc_a = uuid.uuid4()
        rc_b = uuid.uuid4()
        rcv_a = uuid.uuid4()
        rcv_b = uuid.uuid4()
        for cid, oid, rcid, rcvid in [(client_a, org_a, rc_a, rcv_a), (client_b, org_b, rc_b, rcv_b)]:
            await s.execute(
                text("INSERT INTO parties (id, organisation_id, name, created_at, updated_at) "
                     "VALUES (:id, :org, :name, NOW(), NOW())"),
                {"id": cid, "org": oid, "name": f"Client-{cid.hex[:6]}"},
            )
            await s.execute(
                text("INSERT INTO party_profiles (id, organisation_id, is_client, client_status, payment_terms_days, credit_limit, created_at, updated_at) "
                     "VALUES (:id, :org, true, 'ACTIVE', 30, 0, NOW(), NOW())"),
                {"id": cid, "org": oid},
            )
            await s.execute(
                text("INSERT INTO rate_cards (id, organisation_id, customer_id, name, booking_type, vehicle_type, is_active, created_at, updated_at) "
                     "VALUES (:rcid, :org, :cid, 'RLS RC', 'ETS', 'STANDARD', true, NOW(), NOW())"),
                {"rcid": rcid, "org": oid, "cid": cid},
            )
            await s.execute(
                text("INSERT INTO rate_card_versions (id, rate_card_id, version_number, is_immutable, effective_from) "
                     "VALUES (:rcvid, :rcid, 1, false, NOW())"),
                {"rcvid": rcvid, "rcid": rcid},
            )
        roster_a = uuid.uuid4()
        roster_b = uuid.uuid4()
        for rid, oid, cid, rcvid in [(roster_a, org_a, client_a, rcv_a), (roster_b, org_b, client_b, rcv_b)]:
            await s.execute(
                text("INSERT INTO bookings "
                     "(id, booking_number, service_provider_id, customer_id, rate_card_version_id, booking_type, service_type, route_info, vehicle_requirements, driver_requirements, status, source, metadata, audit_timestamps, stops, escort_required, custom_fields, is_template, active, route_code, route_name, shift_label, shift_time, duration_minutes, weekdays) "
                     "VALUES (:id, :bn, :org, :cid, :rcvid, 'ETS', 'PASSENGER', '{\"pickup_address\":\"HQ\",\"drop_address\":\"Office\"}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'TEMPLATE', 'ROSTER_TEMPLATE', '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, false, '{}'::jsonb, true, true, :rc, :rn, 'Morning', '08:00', 120, '[1,2,3,4,5]'::jsonb)"),
                {"id": rid, "bn": f"TPL-{rid.hex[:6]}", "org": oid, "cid": cid, "rcvid": rcvid, "rc": f"R-{rid.hex[:4]}", "rn": f"Route-{rid.hex[:4]}"},
            )
        await s.commit()

    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'off', true)"))
        await s.execute(text("SELECT set_config('app.current_organisation_id', :o, true)"), {"o": str(org_a)})
        rows = (await s.execute(text(f"SELECT id FROM bookings WHERE id IN ('{roster_a}', '{roster_b}')"))).fetchall()
        assert len(rows) == 1 and rows[0][0] == roster_a

    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'off', true)"))
        await s.execute(text("SELECT set_config('app.current_organisation_id', :o, true)"), {"o": str(org_b)})
        rows = (await s.execute(text(f"SELECT id FROM bookings WHERE id IN ('{roster_a}', '{roster_b}')"))).fetchall()
        assert len(rows) == 1 and rows[0][0] == roster_b

    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'off', true)"))
        rows = (await s.execute(text(f"SELECT id FROM bookings WHERE id IN ('{roster_a}', '{roster_b}')"))).fetchall()
        assert len(rows) == 0

    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))
        await s.execute(text(f"DELETE FROM bookings WHERE id IN ('{roster_a}', '{roster_b}')"))
        await s.execute(text(f"DELETE FROM rate_card_versions WHERE id IN ('{rcv_a}', '{rcv_b}')"))
        await s.execute(text(f"DELETE FROM rate_cards WHERE id IN ('{rc_a}', '{rc_b}')"))
        await s.execute(text(f"DELETE FROM parties WHERE id IN ('{client_a}', '{client_b}')"))
        await s.execute(text(f"DELETE FROM organisations WHERE id IN ('{org_a}', '{org_b}')"))
        await s.commit()


@pytest.mark.asyncio
async def test_fastag_transactions_rls_isolation():
    """fastag_transactions rows must be invisible across tenants (migration p10000000012)."""
    org_a = uuid.uuid4()
    org_b = uuid.uuid4()

    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))
        for org_id, name in [(org_a, f"FT-A-{org_a.hex[:6]}"), (org_b, f"FT-B-{org_b.hex[:6]}")]:
            await s.execute(
                text("INSERT INTO organisations (id, name, organisation_type, status, created_at, updated_at) "
                     "VALUES (:id, :name, 'Private Limited Company', 'ACTIVE', NOW(), NOW())"),
                {"id": org_id, "name": name},
            )
        # Insert one FASTag transaction per org (vehicle_id & trip_id are nullable)
        ft_a = uuid.uuid4()
        ft_b = uuid.uuid4()
        for fid, oid in [(ft_a, org_a), (ft_b, org_b)]:
            await s.execute(
                text("INSERT INTO fastag_transactions "
                     "(id, organisation_id, transaction_ref, plaza_name, amount, transacted_at, raw_payload) "
                     "VALUES (:id, :org, :ref, 'RLS Test Plaza', 60.0, NOW(), '{}')"),
                {"id": fid, "org": oid, "ref": f"RLS-TXN-{fid.hex[:8]}"},
            )
        await s.commit()

    # Org A sees only its own
    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'off', true)"))
        await s.execute(text("SELECT set_config('app.current_organisation_id', :o, true)"), {"o": str(org_a)})
        rows = (await s.execute(text(f"SELECT id FROM fastag_transactions WHERE id IN ('{ft_a}', '{ft_b}')"))).fetchall()
        assert len(rows) == 1 and rows[0][0] == ft_a

    # Org B sees only its own
    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'off', true)"))
        await s.execute(text("SELECT set_config('app.current_organisation_id', :o, true)"), {"o": str(org_b)})
        rows = (await s.execute(text(f"SELECT id FROM fastag_transactions WHERE id IN ('{ft_a}', '{ft_b}')"))).fetchall()
        assert len(rows) == 1 and rows[0][0] == ft_b

    # Deny-by-default
    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'off', true)"))
        rows = (await s.execute(text(f"SELECT id FROM fastag_transactions WHERE id IN ('{ft_a}', '{ft_b}')"))).fetchall()
        assert len(rows) == 0

    # Cleanup
    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))
        await s.execute(text(f"DELETE FROM fastag_transactions WHERE id IN ('{ft_a}', '{ft_b}')"))
        await s.execute(text(f"DELETE FROM organisations WHERE id IN ('{org_a}', '{org_b}')"))
        await s.commit()


@pytest.mark.asyncio
async def test_services_sequences_and_quotas_rls_isolation():
    """organisation_services, booking_sequences, and tenant_quotas enforce forced RLS with app.current_organisation_id."""
    org_a = uuid.uuid4()
    org_b = uuid.uuid4()
    svc_a = uuid.uuid4()
    svc_b = uuid.uuid4()
    quota_a = uuid.uuid4()
    quota_b = uuid.uuid4()

    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))
        for oid, name in [(org_a, f"RLS-Svc-A-{org_a.hex[:6]}"), (org_b, f"RLS-Svc-B-{org_b.hex[:6]}")]:
            await s.execute(
                text(
                    "INSERT INTO organisations (id, name, organisation_type, status, created_at, updated_at) "
                    "VALUES (:id, :name, 'Private Limited Company', 'ACTIVE', NOW(), NOW())"
                ),
                {"id": oid, "name": name},
            )
        for sid, oid, code in [(svc_a, org_a, f"SVC_A_{svc_a.hex[:6]}"), (svc_b, org_b, f"SVC_B_{svc_b.hex[:6]}")]:
            await s.execute(
                text(
                    "INSERT INTO organisation_services (id, organisation_id, name, code, service_category, is_active) "
                    "VALUES (:id, :org, :name, :code, 'PASSENGER', true)"
                ),
                {"id": sid, "org": oid, "name": f"Service {code}", "code": code},
            )
        for oid in (org_a, org_b):
            await s.execute(
                text("INSERT INTO booking_sequences (service_provider_id, year, last_seq) VALUES (:org, 2099, 1)"),
                {"org": oid},
            )
        for qid, oid in [(quota_a, org_a), (quota_b, org_b)]:
            await s.execute(
                text(
                    "INSERT INTO tenant_quotas (id, organisation_id, tier, max_members, max_vehicles, max_duties_per_month) "
                    "VALUES (:id, :org, 'STANDARD', 50, 100, 1000)"
                ),
                {"id": qid, "org": oid},
            )
        await s.commit()

    # Org A sees only its own rows
    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'off', true)"))
        await s.execute(text("SELECT set_config('app.current_organisation_id', :o, true)"), {"o": str(org_a)})
        svc_rows = (await s.execute(text(f"SELECT id FROM organisation_services WHERE id IN ('{svc_a}', '{svc_b}')"))).fetchall()
        seq_rows = (await s.execute(text(f"SELECT service_provider_id FROM booking_sequences WHERE service_provider_id IN ('{org_a}', '{org_b}')"))).fetchall()
        q_rows = (await s.execute(text(f"SELECT id FROM tenant_quotas WHERE id IN ('{quota_a}', '{quota_b}')"))).fetchall()
        assert [r[0] for r in svc_rows] == [svc_a]
        assert [r[0] for r in seq_rows] == [org_a]
        assert [r[0] for r in q_rows] == [quota_a]

    # Unset context returns 0 rows
    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'off', true)"))
        assert (await s.execute(text(f"SELECT id FROM organisation_services WHERE id IN ('{svc_a}', '{svc_b}')"))).fetchall() == []
        assert (await s.execute(text(f"SELECT service_provider_id FROM booking_sequences WHERE service_provider_id IN ('{org_a}', '{org_b}')"))).fetchall() == []
        assert (await s.execute(text(f"SELECT id FROM tenant_quotas WHERE id IN ('{quota_a}', '{quota_b}')"))).fetchall() == []

    # Cross-tenant insert rejected by WITH CHECK
    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'off', true)"))
        await s.execute(text("SELECT set_config('app.current_organisation_id', :o, true)"), {"o": str(org_a)})
        with pytest.raises(Exception) as excinfo:
            await s.execute(
                text(
                    "INSERT INTO organisation_services (id, organisation_id, name, code, service_category, is_active) "
                    "VALUES (:id, :org, 'Tamper', 'TAMPER_SVC', 'PASSENGER', true)"
                ),
                {"id": uuid.uuid4(), "org": org_b},
            )
            await s.flush()
        assert "violates row-level security policy" in str(excinfo.value).lower()

    async with AsyncSessionLocal() as s:
        await s.execute(text("SELECT set_config('app.bypass_rls', 'on', true)"))
        await s.execute(text(f"DELETE FROM organisation_services WHERE id IN ('{svc_a}', '{svc_b}')"))
        await s.execute(text(f"DELETE FROM booking_sequences WHERE service_provider_id IN ('{org_a}', '{org_b}')"))
        await s.execute(text(f"DELETE FROM tenant_quotas WHERE id IN ('{quota_a}', '{quota_b}')"))
        await s.execute(text(f"DELETE FROM organisations WHERE id IN ('{org_a}', '{org_b}')"))
        await s.commit()
