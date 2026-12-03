from app.modules.operations.bookings.schemas import BookingCreate
from app.modules.operations.bookings.service import _normalize_route_info, extract_primary_route_summary


def test_passenger_routes_stay_at_passenger_level_with_coords_and_actual_times():
    booking = BookingCreate.model_validate({
        "customer_id": "00000000-0000-0000-0000-000000000001",
        "duty_start_time": "2026-12-01T09:00:00Z",
        "route_info": {
            "route_code": "RT-01",
            "start_odometer": "42100.5",
            "end_odometer": 42155,
            "passengers": [{
                "name": "First passenger",
                "gender": "FEMALE",
                "phone": "+919800000001",
                "email": "first@example.com",
                "pickup_address": "First passenger pickup",
                "pickup_lat": 12.91,
                "pickup_lng": 77.61,
                "drop_address": "Office destination",
                "drop_lat": 12.97,
                "drop_lng": 77.64,
                "actual_pickup_time": "2026-12-01T09:05:00Z",
                "actual_drop_time": "2026-12-01T09:45:00Z",
                "start_odometer": 42102,
                "end_odometer": "42128.5",
                "same_as_first": True,
            }, {
                "name": "Second passenger",
                "gender": "MALE",
                "pickup_address": "Second passenger pickup",
                "drop_address": "Second drop",
            }],
        },
    })

    normalized = _normalize_route_info("PASSENGER", booking.route_info)
    for forbidden in ("pickup_address", "pickup_lat", "pickup_lng", "drop_address", "drop_lat", "drop_lng", "name", "phone"):
        assert forbidden not in normalized

    assert normalized["route_code"] == "RT-01"
    assert normalized["start_odometer"] == 42100.5
    assert normalized["end_odometer"] == 42155.0
    assert normalized["count"] == 2
    assert "same_as_first" not in normalized["passengers"][0]
    assert normalized["passengers"][0]["gender"] == "FEMALE"
    assert normalized["passengers"][0]["start_odometer"] == 42102.0
    assert normalized["passengers"][0]["end_odometer"] == 42128.5
    assert normalized["passengers"][0]["email"] == "first@example.com"
    assert normalized["passengers"][0]["pickup_lat"] == 12.91
    assert normalized["passengers"][0]["actual_pickup_time"] == "2026-12-01T09:05:00Z"
    assert normalized["passengers"][1]["pickup_address"] == "Second passenger pickup"
    assert normalized["passengers"][1]["gender"] == "MALE"


def test_cargo_routes_move_to_item_level_with_summary_material_and_weight():
    normalized = _normalize_route_info("CARGO", {
        "route_code": "CARGO-WEST-1",
        "start_odometer": 10000,
        "end_odometer": 10120,
        "pickup_address": "Warehouse A",
        "pickup_lat": "19.1",
        "pickup_lng": "72.8",
        "drop_address": "JNPT Terminal",
        "cargo_items": [
            {"material": "Electronics", "weight_kg": 450, "start_odometer": "10005", "end_odometer": 10080},
            {"material": "Batteries", "weight_kg": 150, "pickup_address": "Depot B", "drop_address": "Port Gate 3"},
        ],
    })

    for forbidden in ("pickup_address", "pickup_lat", "pickup_lng", "drop_address", "drop_lat", "drop_lng", "name", "phone"):
        assert forbidden not in normalized

    assert normalized["route_code"] == "CARGO-WEST-1"
    assert normalized["start_odometer"] == 10000.0
    assert normalized["end_odometer"] == 10120.0
    assert normalized["cargo_items"][0]["start_odometer"] == 10005.0
    assert normalized["cargo_items"][0]["end_odometer"] == 10080.0
    assert normalized["material"] == "Electronics, Batteries"
    assert normalized["weight_kg"] == 600.0
    assert normalized["cargo_items"][0]["pickup_address"] == "Warehouse A"
    assert normalized["cargo_items"][0]["pickup_lat"] == 19.1
    assert normalized["cargo_items"][1]["pickup_address"] == "Depot B"

    summary = extract_primary_route_summary(normalized, "CARGO")
    assert summary["pickup_address"] == "Warehouse A"
    assert summary["drop_address"] == "JNPT Terminal"
