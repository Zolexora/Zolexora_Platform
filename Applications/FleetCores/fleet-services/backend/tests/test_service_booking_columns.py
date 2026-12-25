import uuid
import datetime
import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from types import SimpleNamespace

from app.modules.operations.booking_field_schemas.master_sheet import get_service_configurable_jsonb_paths
from app.modules.operations.bookings.schemas import BookingBulkCreateRequest
from app.modules.operations.bookings.service import validate_booking_standard_fields
from app.modules.operations.bookings.services_catalog import ServiceCatalogCreate, _validate_standard_fields


def test_booking_bulk_create_accepts_up_to_50000_rows_and_rejects_more():
    rows = [{}] * 50000
    assert len(BookingBulkCreateRequest(bookings=rows).bookings) == 50000
    with pytest.raises(ValidationError):
        BookingBulkCreateRequest(bookings=[*rows, {}])


def test_booking_bulk_create_response_contains_counts_and_errors_only():
    from app.modules.operations.bookings.schemas import BookingBulkCreateResponse

    response = BookingBulkCreateResponse(created_count=50000, failed_count=0, errors=[])

    assert response.model_dump() == {"created_count": 50000, "failed_count": 0, "errors": []}


def test_service_code_is_not_a_client_input_field():
    payload = ServiceCatalogCreate.model_validate({
        "name": "Airport Transfer",
        "operating_unit_id": str(uuid.uuid4()),
        "code": "MANUAL_CODE",
    })
    assert not hasattr(payload, "code")


def test_service_creation_requires_operating_unit_id():
    with pytest.raises(ValidationError):
        ServiceCatalogCreate.model_validate({"name": "Airport Transfer"})


def test_service_required_and_hidden_fields_are_enforced():
    schema = SimpleNamespace(standard_fields={
        "duty_end_time": "REQUIRED",
        "operational_instructions": "HIDDEN",
    })
    with pytest.raises(HTTPException, match="Duty end time"):
        validate_booking_standard_fields(schema, {"duty_end_time": None})
    with pytest.raises(HTTPException, match="not enabled"):
        validate_booking_standard_fields(schema, {
            "duty_end_time": "2026-12-01T10:00:00Z",
            "operational_instructions": "Do not send",
        })

    validate_booking_standard_fields(schema, {"duty_end_time": "2026-12-01T10:00:00Z"})


def test_legacy_unknown_standard_field_keys_do_not_block_bookings():
    schema = SimpleNamespace(standard_fields={
        "passenger_name": "REQUIRED",
        "special_instructions": "OPTIONAL",
    })
    validate_booking_standard_fields(schema, {"duty_end_time": None})


def test_configurable_jsonb_paths_include_editable_and_exclude_system_paths():
    paths = get_service_configurable_jsonb_paths()
    assert "route_info.route_code" in paths
    assert "route_info.passengers[].employee_id" in paths
    assert "vehicle_requirements.vehicle_type" in paths
    assert "driver_requirements.license_class" in paths
    assert "stops[].address" in paths

    assert "route_info.count" not in paths
    assert "metadata.captain_status" not in paths
    assert "weekdays[]" not in paths


def test_validate_standard_fields_accepts_jsonb_subfields_and_rejects_unknown():
    validated = _validate_standard_fields({
        "route_info": "REQUIRED",
        "route_info.route_code": "OPTIONAL",
        "route_info.passengers[].employee_id": "REQUIRED",
        "vehicle_requirements": "OPTIONAL",
        "vehicle_requirements.vehicle_type": "REQUIRED",
        "stops[].address": "REQUIRED",
    })
    assert validated["vehicle_requirements.vehicle_type"] == "REQUIRED"

    with pytest.raises(HTTPException) as exc:
        _validate_standard_fields({"vehicle_requirements.not_a_real_subfield": "REQUIRED"})
    assert exc.value.status_code == 422


def test_jsonb_subfield_required_and_hidden_rules_are_enforced():
    req_schema = SimpleNamespace(standard_fields={
        "vehicle_requirements": "OPTIONAL",
        "vehicle_requirements.vehicle_type": "REQUIRED",
        "route_info": "OPTIONAL",
        "route_info.passengers[].employee_id": "REQUIRED",
        "intermediate_stops": "OPTIONAL",
        "stops[].address": "REQUIRED",
    })

    with pytest.raises(HTTPException) as exc:
        validate_booking_standard_fields(req_schema, {
            "vehicle_requirements": {},
            "route_info": {"passengers": [{"name": "Asha"}]},
            "stops": [{"address": "Gate 1"}],
        })
    assert exc.value.status_code == 422

    with pytest.raises(HTTPException) as exc:
        validate_booking_standard_fields(req_schema, {
            "vehicle_requirements": {"vehicle_type": "SUV"},
            "route_info": {"passengers": [{"name": "Asha"}]},
            "stops": [{"address": "Gate 1"}],
        })
    assert exc.value.status_code == 422

    with pytest.raises(HTTPException) as exc:
        validate_booking_standard_fields(req_schema, {
            "vehicle_requirements": {"vehicle_type": "SUV"},
            "route_info": {"passengers": [{"name": "Asha", "employee_id": "E-1"}]},
            "stops": [{"contact_name": "Front Desk"}],
        })
    assert exc.value.status_code == 422

    validate_booking_standard_fields(req_schema, {
        "vehicle_requirements": {"vehicle_type": "SUV"},
        "route_info": {"passengers": [{"name": "Asha", "employee_id": "E-1"}]},
        "stops": [{"address": "Gate 1"}],
    })

    hidden_sub_schema = SimpleNamespace(standard_fields={
        "vehicle_requirements": "OPTIONAL",
        "vehicle_requirements.vehicle_type": "HIDDEN",
    })
    with pytest.raises(HTTPException) as exc:
        validate_booking_standard_fields(hidden_sub_schema, {
            "vehicle_requirements": {"vehicle_type": "SUV"},
        })
    assert exc.value.status_code == 422

    hidden_parent_schema = SimpleNamespace(standard_fields={
        "vehicle_requirements": "HIDDEN",
        "vehicle_requirements.vehicle_type": "REQUIRED",
    })
    validate_booking_standard_fields(hidden_parent_schema, {})


def test_rate_card_version_is_system_managed_and_not_service_configurable():
    from app.modules.operations.booking_field_schemas.master_sheet import _db_column_specs
    from app.modules.operations.booking_field_schemas.service import _merge_standard_fields
    from app.modules.operations.bookings.services_catalog import SERVICE_CONFIGURABLE_BOOKING_FIELDS

    specs = {spec["key"]: spec for spec in _db_column_specs("PASSENGER")}
    rc_spec = specs["rate_card_version_id"]
    assert rc_spec["system_managed"] is True
    assert rc_spec["service_configurable"] is False
    assert "rate_card_version" not in SERVICE_CONFIGURABLE_BOOKING_FIELDS

    # Legacy service saves carrying rate_card_version are stripped cleanly rather than failing or hiding it
    assert _validate_standard_fields({"rate_card_version": "HIDDEN", "duty_start_time": "REQUIRED"}) == {
        "duty_start_time": "REQUIRED"
    }
    assert _merge_standard_fields({"rate_card_version": "HIDDEN"}, {"duty_start_time": "REQUIRED"}) == {
        "duty_start_time": "REQUIRED"
    }


def test_extract_bulk_row_fields_parses_jsonb_dot_paths_and_custom_fields():
    from app.modules.operations.bookings.service import _extract_bulk_row_fields

    extracted = _extract_bulk_row_fields(
        {
            "route_info.route_code": "RT-42",
            "route_info.passengers[].name": "Asha",
            "route_info.passengers[].pickup_address": "MG Road, BLR",
            "route_info.passengers[].drop_address": "Whitefield, BLR",
            "route_info.passengers[].start_odometer": "1200",
            "vehicle_requirements.vehicle_type": "SUV",
            "vehicle_requirements.min_capacity": "6",
            "vehicle_requirements.ac_required": "true",
            "driver_requirements.license_class": "LMV",
            "driver_requirements.uniform_required": "yes",
            "stops[].address": "Silk Board Junction",
            "custom_fields.cost_center": "OPS",
        },
        "PASSENGER",
    )

    assert extracted["route_info"]["route_code"] == "RT-42"
    assert extracted["route_info"]["passengers"] == [{
        "name": "Asha",
        "pickup_address": "MG Road, BLR",
        "drop_address": "Whitefield, BLR",
        "start_odometer": 1200,
    }]
    assert extracted["vehicle_requirements"] == {
        "vehicle_type": "SUV",
        "min_capacity": 6,
        "ac_required": True,
    }
    assert extracted["driver_requirements"] == {
        "license_class": "LMV",
        "uniform_required": True,
    }
    assert extracted["stops"] == [{
        "seq": 1,
        "stop_type": "PICKUP",
        "address": "Silk Board Junction",
    }]
    assert extracted["custom_fields"] == {"cost_center": "OPS"}


@pytest.mark.asyncio
async def test_update_duty_validates_status_and_schedule(monkeypatch):
    import datetime
    from app.modules.operations.duties import service as duty_service
    from app.modules.operations.duties.schemas import DutyBookingSummary, DutyStatus, DutyUpdateRequest

    summary = DutyBookingSummary(
        id=uuid.uuid4(),
        customer_id=uuid.uuid4(),
        booking_number="BK-2026-000001",
        pickup_address="Point A",
        drop_address="Point B",
        duty_start_time=None,
        vehicle_requirements={"vehicle_type": "SUV"},
        driver_requirements={"license_class": "LMV"},
        custom_fields={"cost_center": "OPS"},
    )
    assert summary.vehicle_requirements["vehicle_type"] == "SUV"
    assert summary.custom_fields["cost_center"] == "OPS"

    now = datetime.datetime(2026, 12, 10, 9, 0, tzinfo=datetime.timezone.utc)
    fake_duty = SimpleNamespace(
        id=uuid.uuid4(),
        duty_number="DTY-2026-1",
        status=DutyStatus.DUTY_COMPLETED,
        scheduled_start_time=now,
        scheduled_end_time=now + datetime.timedelta(hours=2),
    )

    async def fake_get(_ctx, _id, *, scope=None):
        return fake_duty

    monkeypatch.setattr(duty_service, "_get", fake_get)
    ctx = SimpleNamespace(organisation_id=uuid.uuid4(), user_id=uuid.uuid4(), is_commander=True, db=None)

    with pytest.raises(HTTPException) as completed_exc:
        await duty_service.update_duty(ctx, fake_duty.id, DutyUpdateRequest(notes="late note"))
    assert completed_exc.value.status_code == 409

    fake_duty.status = DutyStatus.ASSIGNED
    with pytest.raises(HTTPException) as schedule_exc:
        await duty_service.update_duty(
            ctx,
            fake_duty.id,
            DutyUpdateRequest(
                scheduled_start_time=now + datetime.timedelta(hours=4),
                scheduled_end_time=now + datetime.timedelta(hours=1),
            ),
        )
    assert schedule_exc.value.status_code == 422


@pytest.mark.asyncio
async def test_rate_card_fields_filtered_by_service_booking_requirements(monkeypatch):
    from app.modules.operations.booking_field_schemas import master_sheet, service as schema_service
    from app.modules.operations.booking_field_schemas.schemas import (
        CalculationFormula,
        MasterSheetColumnResponse,
        MasterSheetJsonFieldResponse,
        MasterSheetResponse,
        ResolvedBookingFieldSchemaResponse,
    )

    org_id = uuid.uuid4()
    service_a_id = uuid.uuid4()
    service_b_id = uuid.uuid4()

    ms_response = MasterSheetResponse(
        columns=[
            MasterSheetColumnResponse(
                key="duty_start_time",
                label="Duty Start Time",
                source="DATABASE",
                db_type="TIMESTAMPTZ",
                field_type="date",
                service_configurable=True,
                service_field_key="duty_start_time",
                rate_card_role="DECIDING_FACTOR",
            ),
            MasterSheetColumnResponse(
                key="operational_instructions",
                label="Operational Instructions",
                source="DATABASE",
                db_type="TEXT",
                field_type="text",
                service_configurable=True,
                service_field_key="operational_instructions",
                rate_card_role="DECIDING_FACTOR",
            ),
            MasterSheetColumnResponse(
                key="vehicle_requirements",
                label="Vehicle Requirements",
                source="DATABASE",
                db_type="JSONB",
                field_type="text",
                service_configurable=True,
                service_field_key="vehicle_requirements",
                json_fields=[
                    MasterSheetJsonFieldResponse(
                        key="vehicle_type",
                        path="vehicle_requirements.vehicle_type",
                        label="Vehicle Type",
                        data_type="TEXT",
                        field_type="text",
                        rate_card_role="DECIDING_FACTOR",
                    ),
                ],
            ),
            MasterSheetColumnResponse(
                key="driver_requirements",
                label="Driver Requirements",
                source="DATABASE",
                db_type="JSONB",
                field_type="text",
                service_configurable=True,
                service_field_key="driver_requirements",
                json_fields=[
                    MasterSheetJsonFieldResponse(
                        key="license_class",
                        path="driver_requirements.license_class",
                        label="Licence Class",
                        data_type="TEXT",
                        field_type="text",
                        rate_card_role="DECIDING_FACTOR",
                    ),
                ],
            ),
            MasterSheetColumnResponse(
                key="slab_km",
                label="Slab KM",
                source="CUSTOM",
                db_type="JSONB",
                field_type="select",
                field_mode="OPTIONAL",
                rate_card_role="DECIDING_FACTOR",
                allowed=["4HR_40KM", "8HR_80KM"],
            ),
            MasterSheetColumnResponse(
                key="hidden_factor",
                label="Hidden Factor",
                source="CUSTOM",
                db_type="JSONB",
                field_type="text",
                field_mode="OPTIONAL",
                rate_card_role="DECIDING_FACTOR",
            ),
            MasterSheetColumnResponse(
                key="base_amount",
                label="Base Amount",
                source="CUSTOM",
                db_type="JSONB",
                field_type="number",
                field_mode="CALCULATED",
                rate_card_role="VALUE_STORING",
            ),
            MasterSheetColumnResponse(
                key="hidden_amount",
                label="Hidden Amount",
                source="CUSTOM",
                db_type="JSONB",
                field_type="number",
                field_mode="CALCULATED",
                rate_card_role="VALUE_STORING",
            ),
            MasterSheetColumnResponse(
                key="total_calc",
                label="Total Calc",
                source="CUSTOM",
                db_type="JSONB",
                field_type="number",
                field_mode="OPTIONAL",
                rate_card_role="CALCULATE_VALUE",
                calculation_formula=CalculationFormula(expression="base_amount"),
            ),
        ],
    )

    service_a = SimpleNamespace(
        id=service_a_id,
        name="City Sedan",
        service_category="PASSENGER",
        client_id=None,
        standard_fields={
            "duty_start_time": "REQUIRED",
            "operational_instructions": "HIDDEN",
            "vehicle_requirements": "REQUIRED",
            "driver_requirements": "HIDDEN",
        },
        custom_fields=[
            {"key": "slab_km", "label": "Slab KM", "type": "select", "field_mode": "OPTIONAL", "required": False},
            {"key": "base_amount", "label": "Base Amount", "type": "number", "field_mode": "CALCULATED", "required": False},
        ],
    )
    service_b = SimpleNamespace(
        id=service_b_id,
        name="Cargo Charter",
        service_category="PASSENGER",
        client_id=None,
        standard_fields={
            "duty_start_time": "HIDDEN",
            "operational_instructions": "OPTIONAL",
            "vehicle_requirements": "HIDDEN",
            "driver_requirements": "OPTIONAL",
            "driver_requirements.license_class": "HIDDEN",
        },
        custom_fields=[
            {"key": "hidden_factor", "label": "Hidden Factor", "type": "text", "field_mode": "REQUIRED", "required": True},
            {"key": "hidden_amount", "label": "Hidden Amount", "type": "number", "field_mode": "CALCULATED", "required": False},
        ],
    )

    class _ExecResult:
        def __init__(self, obj):
            self._obj = obj

        def scalar_one_or_none(self):
            return self._obj

    class _FakeDb:
        def __init__(self, svc):
            self._svc = svc

        async def execute(self, _stmt):
            return _ExecResult(self._svc)

    async def fake_get_master_sheet(_db, _org_id, category="PASSENGER"):
        return ms_response

    monkeypatch.setattr(master_sheet, "get_master_sheet", fake_get_master_sheet)

    res_a = await schema_service._merge_service_fields(
        _FakeDb(service_a),
        org_id,
        ResolvedBookingFieldSchemaResponse(),
        service_id=service_a_id,
    )
    assert [f.key for f in res_a.deciding_factor_fields] == [
        "duty_start_time",
        "vehicle_requirements.vehicle_type",
        "slab_km",
    ]
    assert [f.key for f in res_a.value_storing_fields] == ["base_amount"]
    assert [f.key for f in res_a.calculated_fields] == ["total_calc"]

    res_b = await schema_service._merge_service_fields(
        _FakeDb(service_b),
        org_id,
        ResolvedBookingFieldSchemaResponse(),
        service_id=service_b_id,
    )
    assert [f.key for f in res_b.deciding_factor_fields] == [
        "operational_instructions",
        "hidden_factor",
    ]
    assert [f.key for f in res_b.value_storing_fields] == ["hidden_amount"]


def test_prepare_bulk_items_groups_multiple_employees_into_one_booking():
    from app.modules.operations.bookings.service import _parse_bulk_datetime, _prepare_bulk_items

    dt1 = _parse_bulk_datetime("31-10-2026 22:00")
    assert (dt1.year, dt1.month, dt1.day, dt1.hour, dt1.minute) == (2026, 10, 31, 22, 0)
    dt2 = _parse_bulk_datetime("01/11/2026 00:45")
    assert (dt2.year, dt2.month, dt2.day, dt2.hour, dt2.minute) == (2026, 11, 1, 0, 45)

    items = [
        {
            "booking_group": "TRIP-1",
            "booking_type": "AIR_INDIA_ETS",
            "duty_start_time": "31-10-2026 22:00",
            "vehicle_requirements.vehicle_type": "SUV",
            "custom_fields.landmark": "MALVIYA NAGAR",
            "custom_fields.flight_number": "AI111( WB )",
            "route_info.passengers[].employee_id": "EMP-101",
            "route_info.passengers[].name": "Ananya",
            "route_info.passengers[].pickup_address": "Sector 18",
            "route_info.passengers[].drop_address": "IGI T3",
        },
        {
            "booking_group": "TRIP-1",
            "booking_type": "AIR_INDIA_ETS",
            "custom_fields.landmark": "MEHRAULI",
            "custom_fields.flight_number": "NA( NB )",
            "escort_required": True,
            "route_info.passengers[].employee_id": "EMP-102",
            "route_info.passengers[].name": "Rahul",
            "route_info.passengers[].pickup_address": "Sector 62",
            "route_info.passengers[].drop_address": "IGI T3",
        },
        {
            "duty_start_time": "2026-12-10 11:00",
            "route_info.passengers[].name": "Solo Rider",
            "route_info.passengers[].pickup_address": "Dwarka",
            "route_info.passengers[].drop_address": "Aerocity",
        },
        {
            "booking_group": "TRIP-CONFLICT",
            "booking_type": "SVC_A",
            "route_info.passengers[].name": "Emp A",
        },
        {
            "booking_group": "TRIP-CONFLICT",
            "booking_type": "SVC_B",
            "route_info.passengers[].name": "Emp B",
        },
    ]

    prepared = _prepare_bulk_items(items)
    assert len(prepared) == 3

    idx1, grp1, merged1, err1 = prepared[0]
    assert idx1 == 1
    assert grp1 == "TRIP-1"
    assert err1 is None
    assert merged1["duty_start_time"] == "31-10-2026 22:00"
    assert merged1["vehicle_requirements"] == {"vehicle_type": "SUV"}
    assert merged1["escort_required"] is True
    assert merged1["custom_fields"] == {
        "landmark": "MALVIYA NAGAR, MEHRAULI",
        "flight_number": "AI111( WB ), NA( NB )",
    }
    assert merged1["route_info"]["count"] == 2
    assert merged1["route_info"]["passengers"] == [
        {
            "employee_id": "EMP-101",
            "name": "Ananya",
            "pickup_address": "Sector 18",
            "drop_address": "IGI T3",
        },
        {
            "employee_id": "EMP-102",
            "name": "Rahul",
            "pickup_address": "Sector 62",
            "drop_address": "IGI T3",
        },
    ]

    idx2, grp2, single2, err2 = prepared[1]
    assert idx2 == 3
    assert grp2 is None
    assert err2 is None
    assert single2["route_info.passengers[].name"] == "Solo Rider"

    idx3, grp3, _merged3, err3 = prepared[2]
    assert idx3 == 4
    assert grp3 == "TRIP-CONFLICT"
    assert err3 is not None and "conflicting" in err3.lower()


@pytest.mark.asyncio
async def test_bulk_create_bookings_rejects_entire_csv_atomically_on_any_row_error(monkeypatch):
    from app.modules.operations.booking_field_schemas import schemas as field_schemas
    from app.modules.operations.bookings import service as booking_service

    client_id = uuid.uuid4()
    org_id = uuid.uuid4()
    user_id = uuid.uuid4()

    class _FakeExec:
        def __init__(self, rows=None):
            self._rows = rows or []

        def all(self):
            return self._rows

    batch_called = False
    commit_called = False

    class _FakeDb:
        def __init__(self):
            self._call = 0

        async def execute(self, _stmt):
            self._call += 1
            if self._call == 1:
                return _FakeExec([SimpleNamespace(id=client_id, client_code="AI", zolexora_id="AI")])
            return _FakeExec([])

        async def commit(self):
            nonlocal commit_called
            commit_called = True

    async def fake_resolve_schema(_db, _org_id, customer_id=None, service_code=None):
        return field_schemas.ResolvedBookingFieldSchemaResponse(
            standard_fields={
                "duty_start_time": "REQUIRED",
                "route_info": "REQUIRED",
                "route_info.passengers[].pickup_address": "REQUIRED",
                "route_info.passengers[].drop_address": "REQUIRED",
            },
            custom_fields=[
                field_schemas.CustomFieldDefinition(
                    key="landmark",
                    label="LANDMARK",
                    type="text",
                    required=True,
                    field_mode="REQUIRED",
                )
            ],
        )

    async def fake_master_row(_db, _org_id, _cat):
        return None

    async def fake_master_sheet(_db, _org_id, category="PASSENGER"):
        return field_schemas.MasterSheetResponse(columns=[])

    async def fake_batch_numbers(_db, _org_id, count):
        nonlocal batch_called
        batch_called = True
        return [f"BK-2026-{i:06d}" for i in range(1, count + 1)]

    monkeypatch.setattr(booking_service, "resolve_effective_schema", fake_resolve_schema)
    monkeypatch.setattr(
        "app.modules.operations.booking_field_schemas.master_sheet._get_master_sheet_row",
        fake_master_row,
    )
    monkeypatch.setattr(
        "app.modules.operations.booking_field_schemas.master_sheet.get_master_sheet",
        fake_master_sheet,
    )
    monkeypatch.setattr(booking_service, "next_booking_numbers_batch", fake_batch_numbers)

    ctx = SimpleNamespace(organisation_id=org_id, user_id=user_id, is_commander=True, db=_FakeDb())
    items = [
        {
            "booking_group": "Trip-1",
            "customer_id": str(client_id),
            "booking_type": "ETS",
            "service_type": "PASSENGER",
            "duty_start_time": "31-10-2026 22:00",
            "route_info.passengers[].pickup_address": "Gurugram",
            "route_info.passengers[].drop_address": "Terminal-3",
            "custom_fields.landmark": "Sector 82",
        },
        {
            "booking_group": "Trip-26",
            "customer_id": str(client_id),
            "booking_type": "ETS",
            "service_type": "PASSENGER",
            "duty_start_time": "01-11-2026 02:30",
            "route_info.passengers[].pickup_address": "Dwarka",
            "route_info.passengers[].drop_address": "Terminal-3",
            # Missing required landmark!
        },
    ]

    with pytest.raises(HTTPException) as exc:
        await booking_service.bulk_create_bookings(ctx, items)

    assert exc.value.status_code == 422
    detail = str(exc.value.detail)
    assert "No bookings were imported" in detail
    assert "Trip-26" in detail
    assert "LANDMARK" in detail
    assert batch_called is False
    assert commit_called is False


@pytest.mark.asyncio
async def test_bulk_confirm_bookings_and_create_duties(monkeypatch):
    import datetime
    from app.modules.operations.bookings import service as booking_service
    from app.modules.operations.bookings.enums import BookingStatus
    from app.modules.operations.bookings.schemas import BookingBulkActionRequest
    from app.modules.operations.duties.schemas import DutyStatus

    async def allow_quota(*_args, **_kwargs):
        return None

    org_id = uuid.uuid4()
    cust_id = uuid.uuid4()
    user_id = uuid.uuid4()
    rc_ver_id = uuid.uuid4()
    b1_id = uuid.uuid4()
    b2_id = uuid.uuid4()
    veh_id = uuid.uuid4()
    paired_driver_id = uuid.uuid4()
    start_dt = datetime.datetime(2026, 12, 10, 9, 0, tzinfo=datetime.timezone.utc)

    b1 = SimpleNamespace(
        id=b1_id,
        booking_number="BK-2026-000101",
        customer_id=cust_id,
        booking_type="ETS",
        status=BookingStatus.DRAFT,
        rate_card_version_id=rc_ver_id,
        audit_timestamps=[],
        source="BULK_CSV",
        parent_booking_id=None,
        duty_start_time=start_dt,
        duty_end_time=None,
        operational_instructions="Airport pickup",
    )
    b2 = SimpleNamespace(
        id=b2_id,
        booking_number="BK-2026-000102",
        customer_id=cust_id,
        booking_type="ETS",
        status=BookingStatus.CONFIRMED,
        rate_card_version_id=rc_ver_id,
        audit_timestamps=[],
        source="BULK_CSV",
        parent_booking_id=None,
        duty_start_time=start_dt,
        duty_end_time=start_dt + datetime.timedelta(hours=3),
        operational_instructions=None,
    )

    class _FakeScalarResult:
        def __init__(self, vals):
            self._vals = vals

        def all(self):
            return self._vals

        def first(self):
            return self._vals[0] if self._vals else None

    class _FakeExecResult:
        def __init__(self, vals):
            self._vals = vals

        def scalars(self):
            return _FakeScalarResult(self._vals)

    added_objs = []
    commit_count = 0

    class _FakeDb:
        def __init__(self):
            self._call = 0

        async def execute(self, stmt):
            self._call += 1
            sql = str(stmt)
            if "FROM bookings" in sql:
                return _FakeExecResult([b1, b2])
            if "FROM vehicles" in sql:
                return _FakeExecResult([SimpleNamespace(id=veh_id, organisation_id=org_id, operating_unit_id=uuid.uuid4())])
            if "SELECT booking_duties.booking_id" in sql:
                # b2 already has a duty; b1 does not
                return _FakeExecResult([b2_id])
            return _FakeExecResult([])

        def add(self, obj):
            if getattr(obj, "id", None) is None:
                obj.id = uuid.uuid4()
            added_objs.append(obj)

        async def flush(self):
            pass

        async def commit(self):
            nonlocal commit_count
            commit_count += 1

    async def fake_select_rc(_db, **_kwargs):
        return SimpleNamespace(id=uuid.uuid4()), SimpleNamespace(id=rc_ver_id)

    async def fake_resolve_driver(_db, _org_id, _vehicle_id, *, at_time=None):
        if _vehicle_id == veh_id:
            return SimpleNamespace(driver_id=paired_driver_id)
        return None

    async def fake_broadcast(*_args, **_kwargs):
        pass

    monkeypatch.setattr(booking_service, "select_rate_card_version", fake_select_rc)
    monkeypatch.setattr(booking_service, "ensure_quota_capacity", allow_quota)
    monkeypatch.setattr(booking_service, "resolve_driver_for_vehicle", fake_resolve_driver)
    monkeypatch.setattr(booking_service.ws_manager, "broadcast_to_org", fake_broadcast)

    ctx = SimpleNamespace(organisation_id=org_id, user_id=user_id, is_commander=True, db=_FakeDb())

    # Creating duties in bulk without vehicle_id must be rejected (422)
    with pytest.raises(HTTPException) as no_veh_exc:
        await booking_service.bulk_confirm_bookings(
            ctx,
            BookingBulkActionRequest(booking_ids=[b1_id, b2_id], create_duties=True),
        )
    assert no_veh_exc.value.status_code == 422

    ctx = SimpleNamespace(organisation_id=org_id, user_id=user_id, is_commander=True, db=_FakeDb())
    res = await booking_service.bulk_confirm_bookings(
        ctx,
        BookingBulkActionRequest(booking_ids=[b1_id, b2_id], create_duties=True, vehicle_id=veh_id),
    )

    assert b1.status == BookingStatus.CONFIRMED
    assert res.confirmed_count == 1
    assert res.created_duties_count == 1
    assert res.skipped_count == 1
    assert commit_count == 1
    added_duties = [obj for obj in added_objs if obj.__class__.__name__ == "Duty"]
    assert len(added_duties) == 1
    assert added_duties[0].booking_id == b1_id
    assert added_duties[0].vehicle_id == veh_id
    assert added_duties[0].driver_id == paired_driver_id
    assert added_duties[0].status == DutyStatus.ASSIGNED


@pytest.mark.asyncio
async def test_update_export_template_validates_existing_columns_when_service_changes(monkeypatch):
    from app.modules.operations.bookings import export_templates

    org_id = uuid.uuid4()
    old_service_id = uuid.uuid4()
    new_service_id = uuid.uuid4()
    template_id = uuid.uuid4()

    template = SimpleNamespace(
        id=template_id,
        organisation_id=org_id,
        service_id=old_service_id,
        template_type="MIS",
        name="Monthly Export",
        included_columns=["custom_fields.old_only_field"],
    )
    new_service = SimpleNamespace(
        id=new_service_id,
        organisation_id=org_id,
        name="New Service",
        code="NEW_SVC",
        service_category="PASSENGER",
        standard_fields={},
        custom_fields=[],
    )

    class _FakeScalarResult:
        def __init__(self, first_val=None):
            self._first_val = first_val

        def first(self):
            return self._first_val

    class _FakeExecResult:
        def __init__(self, first_val=None):
            self._first_val = first_val

        def scalars(self):
            return _FakeScalarResult(self._first_val)

        def scalar_one_or_none(self):
            return self._first_val

    class _FakeDb:
        def __init__(self):
            self.committed = False

        async def execute(self, stmt):
            sql = str(stmt)
            if "booking_export_templates.id !=" in sql:
                return _FakeExecResult(None)
            if "FROM booking_export_templates" in sql:
                return _FakeExecResult(template)
            return _FakeExecResult(None)

        async def commit(self):
            self.committed = True

        async def refresh(self, _obj):
            pass

    async def fake_get_service(_ctx, service_id):
        assert service_id == new_service_id
        return new_service

    async def fake_validate_columns(_ctx, service, columns, template_type="MIS"):
        assert service.id == new_service_id
        assert columns == ["custom_fields.old_only_field"]
        assert template_type == "MIS"
        raise HTTPException(status_code=422, detail="Unknown or unavailable export column(s): custom_fields.old_only_field")

    monkeypatch.setattr(export_templates, "_get_service", fake_get_service)
    monkeypatch.setattr(export_templates, "_validate_columns", fake_validate_columns)

    db = _FakeDb()
    ctx = SimpleNamespace(organisation_id=org_id, db=db)

    with pytest.raises(HTTPException) as exc:
        await export_templates.update_export_template(
            template_id,
            export_templates.ExportTemplateUpdate(service_id=new_service_id),
            ctx,
        )
    assert exc.value.status_code == 422
    assert template.service_id == old_service_id
    assert db.committed is False


@pytest.mark.asyncio
async def test_edit_export_template_persists_array_row_modes(monkeypatch):
    from app.modules.operations.bookings import export_templates

    org_id = uuid.uuid4()
    service_id = uuid.uuid4()
    template_id = uuid.uuid4()
    row_modes = {"route_info.passengers[].name": "SEPARATE_ROWS"}
    now = datetime.datetime.now(datetime.timezone.utc)
    template = SimpleNamespace(
        id=template_id,
        organisation_id=org_id,
        service_id=service_id,
        template_type="EDIT",
        array_row_modes={},
        column_headers={},
        name="Editable Passenger Export",
        included_columns=["route_info.passengers[].name"],
        created_at=now,
        updated_at=now,
    )
    service = SimpleNamespace(
        id=service_id,
        name="Airport Passenger",
        code="AIR_PASSENGER",
        service_category="PASSENGER",
    )

    class _FakeScalarResult:
        def first(self):
            return template

    class _FakeExecResult:
        def scalars(self):
            return _FakeScalarResult()

        def scalar_one_or_none(self):
            return None

    class _FakeDb:
        committed = False

        async def execute(self, _stmt):
            return _FakeExecResult()

        async def commit(self):
            self.committed = True

        async def refresh(self, _obj):
            pass

    async def fake_get_service(_ctx, requested_service_id):
        assert requested_service_id == service_id
        return service

    monkeypatch.setattr(export_templates, "_get_service", fake_get_service)
    db = _FakeDb()
    ctx = SimpleNamespace(organisation_id=org_id, db=db)

    response = await export_templates.update_export_template(
        template_id,
        export_templates.ExportTemplateUpdate(array_row_modes=row_modes),
        ctx,
    )

    assert template.array_row_modes == row_modes
    assert response.array_row_modes == row_modes
    assert db.committed is True


def test_export_template_custom_headers_are_normalized_and_unique():
    from app.modules.operations.bookings.export_templates import ExportTemplateCreate

    payload = ExportTemplateCreate(
        name="Renamed Columns",
        service_id=uuid.uuid4(),
        column_headers={"booking_id": "  Reference ID  ", "status": "Current State"},
    )
    assert payload.column_headers == {"booking_id": "Reference ID", "status": "Current State"}
    with pytest.raises(ValidationError):
        ExportTemplateCreate(
            name="Duplicate Headers",
            service_id=uuid.uuid4(),
            column_headers={"booking_id": "Reference", "status": " reference "},
        )
