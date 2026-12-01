from app.modules.operations.bookings.schemas import BookingCreate


def test_first_passenger_route_becomes_the_booking_route():
    booking = BookingCreate.model_validate({
        "customer_id": "00000000-0000-0000-0000-000000000001",
        "pickup_datetime": "2026-12-01T09:00:00Z",
        "route_info": {
            "passengers": [{
                "name": "First passenger",
                "email": "first@example.com",
                "pickup_address": "First passenger pickup",
                "drop_address": "Office destination",
            }, {
                "name": "Second passenger",
                "pickup_address": "Second passenger pickup",
                "drop_address": "Office destination",
            }],
        },
    })

    assert booking.route_info["pickup_address"] == "First passenger pickup"
    assert booking.route_info["drop_address"] == "Office destination"
    assert booking.route_info["passengers"][0]["email"] == "first@example.com"
    assert booking.route_info["passengers"][1]["pickup_address"] == "Second passenger pickup"
