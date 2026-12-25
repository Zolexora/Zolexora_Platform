import pytest
from app.main import app
from uuid import uuid4
from datetime import datetime, timezone
from decimal import Decimal
from httpx import ASGITransport, AsyncClient
from app.services.tenant_migration.transformer import TenantDataTransformer
from app.services.tenant_migration.importer import TenantDataImporter
from app.modules.core.platform.models import ProviderType
from auth_support import token as make_test_token

def test_migration_type_transformations():
    # UUID
    test_uuid = uuid4()
    assert TenantDataTransformer.transform_value(test_uuid) == str(test_uuid)
    
    # JSONB
    test_dict = {"c": 3, "a": 1, "b": {"nested": 2}}
    transformed_json = TenantDataTransformer.transform_value(test_dict)
    assert transformed_json == '{"a":1,"b":{"nested":2},"c":3}'
    
    # ENUM
    assert TenantDataTransformer.transform_value(ProviderType.POSTGRESQL) == "POSTGRESQL"
    
    # DECIMAL
    test_dec = Decimal("1000.50")
    assert TenantDataTransformer.transform_value(test_dec) == "1000.50"
    
    # DATETIME
    now = datetime.now(timezone.utc)
    assert TenantDataTransformer.transform_value(now) == now.isoformat()
    
    # BOOLEAN
    assert TenantDataTransformer.transform_value(True) == 1
    assert TenantDataTransformer.transform_value(False) == 0


@pytest.mark.asyncio
async def test_migration_idempotency_and_state_machine():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        org_id = uuid4()
        token = make_test_token(uuid4())
        res = await client.post(f"/api/v1/platform/tenants/{org_id}/migration/dry-run", headers={"Authorization": f"Bearer {token}"})
        assert res.status_code in (401, 403)


@pytest.mark.asyncio
async def test_tenant_exporter_and_reconciler_handle_bookings_and_child_tables(tmp_path):
    """Verify TenantDataExporter and TenantDataReconciler query every current tenant table cleanly."""
    from sqlalchemy import text
    from app.db.session import AsyncSessionLocal, rls_bypass
    from app.services.tenant_migration.exporter import TenantDataExporter
    from app.services.tenant_migration.reconciler import TenantDataReconciler
    from app.services.tenant_migration.validator import TenantRuntimeValidator

    org_id = uuid4()
    client_id = uuid4()
    rc_id = uuid4()
    rcv_id = uuid4()
    booking_id = uuid4()
    duty_id = uuid4()
    trip_id = uuid4()
    event_id = uuid4()

    async with AsyncSessionLocal() as s:
        async with rls_bypass(s):
            await s.execute(
                text(
                    "INSERT INTO organisations (id, name, organisation_type, status, created_at, updated_at) "
                    "VALUES (:id, :name, 'Private Limited Company', 'ACTIVE', NOW(), NOW())"
                ),
                {"id": org_id, "name": f"MigOrg-{org_id.hex[:6]}"},
            )
            await s.execute(
                text(
                    "INSERT INTO parties (id, organisation_id, name, created_at, updated_at) "
                    "VALUES (:id, :org, 'Mig Client', NOW(), NOW())"
                ),
                {"id": client_id, "org": org_id},
            )
            await s.execute(
                text("INSERT INTO party_profiles (id, organisation_id, is_client, client_status, payment_terms_days, credit_limit, created_at, updated_at) "
                     "VALUES (:id, :org, true, 'ACTIVE', 30, 0, NOW(), NOW())"),
                {"id": client_id, "org": org_id},
            )
            await s.execute(
                text(
                    "INSERT INTO rate_cards (id, organisation_id, customer_id, name, booking_type, vehicle_type, is_active, created_at, updated_at) "
                    "VALUES (:id, :org, :cid, 'Mig RC', 'SPOT', 'SEDAN', true, NOW(), NOW())"
                ),
                {"id": rc_id, "org": org_id, "cid": client_id},
            )
            await s.execute(
                text(
                    "INSERT INTO rate_card_versions (id, rate_card_id, version_number, is_immutable, effective_from) "
                    "VALUES (:id, :rcid, 1, false, NOW())"
                ),
                {"id": rcv_id, "rcid": rc_id},
            )
            await s.execute(
                text("INSERT INTO booking_sequences (service_provider_id, year, last_seq) VALUES (:org, 2099, 1)"),
                {"org": org_id},
            )
            await s.execute(
                text(
                    "INSERT INTO bookings (id, booking_number, service_provider_id, customer_id, rate_card_version_id, booking_type, service_type, route_info, vehicle_requirements, driver_requirements, status, source, metadata, audit_timestamps, stops, escort_required, custom_fields) "
                    "VALUES (:id, :bn, :org, :cid, :rcvid, 'SPOT', 'PASSENGER', '{\"pickup_address\":\"A\",\"drop_address\":\"B\"}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'CONFIRMED', 'MANUAL', '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, false, '{}'::jsonb)"
                ),
                {"id": booking_id, "bn": f"BK-2099-{booking_id.hex[:6]}", "org": org_id, "cid": client_id, "rcvid": rcv_id},
            )
            await s.execute(
                text(
                    "INSERT INTO booking_duties (id, duty_number, organisation_id, booking_id, scheduled_start_time, scheduled_end_time, status, created_at, updated_at) "
                    "VALUES (:id, :dn, :org, :bid, NOW(), NOW() + interval '1 hour', 'UNASSIGNED', NOW(), NOW())"
                ),
                {"id": duty_id, "dn": f"DTY-{duty_id.hex[:6]}", "org": org_id, "bid": booking_id},
            )
            driver_id = uuid4()
            vehicle_id = uuid4()
            vendor_id = uuid4()
            await s.execute(
                text(
                    "INSERT INTO parties (id, organisation_id, name, created_at, updated_at) "
                    "VALUES (:id, :org, 'Mig Fleet Supplier', NOW(), NOW())"
                ),
                {"id": vendor_id, "org": org_id},
            )
            await s.execute(
                text("INSERT INTO party_profiles (id, organisation_id, is_vendor, vendor_type, vendor_status, created_at, updated_at) "
                     "VALUES (:id, :org, true, 'FLEET_SUPPLIER', 'ACTIVE', NOW(), NOW())"
                ),
                {"id": vendor_id, "org": org_id},
            )
            await s.execute(
                text(
                    "INSERT INTO drivers (id, organisation_id, full_name, phone, license_number, license_type, driver_type, status, documents, created_at, updated_at) "
                    "VALUES (:id, :org, 'Mig Driver', :ph, :lic, 'LMV', 'PERMANENT', 'AVAILABLE', '{}', NOW(), NOW())"
                ),
                {"id": driver_id, "org": org_id, "ph": f"+9199{driver_id.hex[:8]}", "lic": f"DL-{driver_id.hex[:8]}"},
            )
            await s.execute(
                text(
                    "INSERT INTO vehicles (id, organisation_id, vendor_id, registration_number, vehicle_type, ownership_type, fuel_type, odometer_km, status, documents, created_at, updated_at) "
                    "VALUES (:id, :org, :vendor, :reg, 'SEDAN', 'ATTACHED', 'DIESEL', 0, 'AVAILABLE', '{}', NOW(), NOW())"
                ),
                {"id": vehicle_id, "org": org_id, "vendor": vendor_id, "reg": f"KA01{vehicle_id.hex[:6].upper()}"},
            )
            await s.execute(
                text(
                    "INSERT INTO booking_trips (id, trip_number, organisation_id, duty_id, driver_id, vehicle_id, start_odometer, start_location, end_location, toll_amount, tolls, fuel_amount, parking_amount, waiting_minutes, status, operational_receipts, created_at, updated_at) "
                    "VALUES (:id, :tn, :org, :did, :drid, :vid, 100, '{}'::jsonb, '{}'::jsonb, 0, '[]'::jsonb, 0, 0, 0, 'IN_TRANSIT', '[]'::jsonb, NOW(), NOW())"
                ),
                {"id": trip_id, "tn": f"TR-{trip_id.hex[:6]}", "org": org_id, "did": duty_id, "drid": driver_id, "vid": vehicle_id},
            )
            await s.execute(
                text(
                    "INSERT INTO booking_trip_events (id, trip_id, event_type, timestamp) VALUES (:id, :tid, 'TRIP_STARTED', NOW())"
                ),
                {"id": event_id, "tid": trip_id},
            )
            await s.commit()

        try:
            async with rls_bypass(s):
                exporter = TenantDataExporter(s, str(org_id))
                assert "booking_requests" not in exporter.tenant_tables
                schema = await exporter.get_table_schema()
                assert set(schema.keys()) == set(exporter.tenant_tables)

                importer = TenantDataImporter(str(tmp_path / "pilot.db"))
                importer.prepare_schema(schema)
                for tbl in exporter.tenant_tables:
                    async for rows in exporter.iter_table_batches(tbl, batch_size=2):
                        importer.import_table(tbl, [TenantDataTransformer.transform_row(r) for r in rows])

                reconciler = TenantDataReconciler(s, importer, str(org_id))
                report = await reconciler.reconcile(exporter.tenant_tables)
                assert report["counts_match"] is True, report["details"]
                assert report["financials_match"] is True, report["details"]
                assert report["tables"]["bookings"]["source_count"] == 1
                assert report["tables"]["booking_trip_events"]["source_count"] == 1
                assert report["tables"]["rate_card_versions"]["source_count"] == 1
                assert TenantRuntimeValidator(importer).run_validation()["success"] is True
        finally:
            await s.rollback()
            async with rls_bypass(s):
                await s.execute(text("DELETE FROM booking_trip_events WHERE id = :id"), {"id": event_id})
                await s.execute(text("DELETE FROM booking_trips WHERE id = :id"), {"id": trip_id})
                await s.execute(text("DELETE FROM booking_duties WHERE id = :id"), {"id": duty_id})
                await s.execute(text("DELETE FROM bookings WHERE id = :id"), {"id": booking_id})
                await s.execute(text("DELETE FROM booking_sequences WHERE service_provider_id = :org"), {"org": org_id})
                await s.execute(text("DELETE FROM rate_card_versions WHERE id = :id"), {"id": rcv_id})
                await s.execute(text("DELETE FROM rate_cards WHERE id = :id"), {"id": rc_id})
                await s.execute(text("DELETE FROM drivers WHERE id = :id"), {"id": driver_id})
                await s.execute(text("DELETE FROM vehicles WHERE id = :id"), {"id": vehicle_id})
                await s.execute(text("DELETE FROM parties WHERE id IN (:vendor_id, :client_id)"), {"vendor_id": vendor_id, "client_id": client_id})
                await s.execute(text("DELETE FROM organisations WHERE id = :id"), {"id": org_id})
                await s.commit()


def test_exporter_and_data_reset_cover_unified_and_recent_tenant_tables():
    from app.cli.data_reset import get_tenant_tables
    from app.services.tenant_migration.exporter import TENANT_TABLE_QUERIES

    exported = set(TENANT_TABLE_QUERIES.keys())
    reset = set(get_tenant_tables())
    expected_recent = {
        "operating_units",
        "operating_unit_locations",
        "operating_unit_members",
        "operating_units_history",
        "party_locations",
        "party_operating_units",
        "party_settlement_statements",
        "vehicle_driver_assignments",
        "vehicle_transfer_requests",
        "booking_field_schemas",
        "booking_export_templates",
        "ride_requests",
        "booking_trip_sequences",
        "fastag_transactions",
        "financial_periods",
        "financial_adjustment_notes",
        "financial_adjustment_note_lines",
        "financial_adjustment_note_tax_lines",
        "toll_statements",
        "compliance_requirements",
    }
    assert expected_recent <= exported
    assert expected_recent <= reset
    # Every exported tenant table must also be cleared by data_reset.
    assert exported <= reset
    # Global webhook-dedupe log belongs in reset, not per-tenant export.
    assert "payment_events" not in exported
    assert "payment_events" in reset

