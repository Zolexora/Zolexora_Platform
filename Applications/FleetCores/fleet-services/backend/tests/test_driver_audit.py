import datetime
import uuid
from types import SimpleNamespace

from app.modules.fleet.drivers.service import (
    _driver_audit_before,
    _driver_audit_change_metadata,
    _driver_audit_create_metadata,
)


def _driver(**overrides):
    values = {
        "driver_code": "DRV-12345678",
        "vendor_id": uuid.uuid4(),
        "license_type": "HMV",
        "license_expiry": datetime.date(2030, 1, 1),
        "driver_type": "PERMANENT",
        "status": "AVAILABLE",
        "full_name": "Test Driver",
        "phone": "+919999000000",
        "alternate_phone": None,
        "email": "driver@example.test",
        "license_number": "PRIVATE-LICENSE-123",
        "badge_number": None,
        "aadhaar_last4": "1234",
        "pan": "ABCDE1234F",
        "avatar_url": None,
        "documents": {},
        "zolexora_id": "DRIVER@ZOLEXORA.COM",
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def test_driver_creation_audit_omits_sensitive_values():
    metadata = _driver_audit_create_metadata(_driver())
    rendered = str(metadata)

    assert "Test Driver" not in rendered
    assert "+919999000000" not in rendered
    assert "PRIVATE-LICENSE-123" not in rendered
    assert "ABCDE1234F" not in rendered
    assert "aadhaar_last4" in metadata["redacted_fields_present"]
    assert metadata["initial_state"]["license_type"] == "HMV"
    assert "license_number" in metadata["redacted_fields_present"]


def test_driver_update_audit_records_safe_values_and_redacts_identity_values():
    driver = _driver()
    before = _driver_audit_before(driver)
    driver.status = "ON_DUTY"
    driver.phone = "+918888000000"
    driver.license_number = "PRIVATE-LICENSE-456"

    metadata = _driver_audit_change_metadata(before, driver)

    assert metadata["old_values"] == {"status": "AVAILABLE"}
    assert metadata["new_values"] == {"status": "ON_DUTY"}
    assert metadata["redacted_changed_fields"] == ["license_number", "phone"]
    assert "PRIVATE-LICENSE" not in str(metadata)
    assert "+918888000000" not in str(metadata)
