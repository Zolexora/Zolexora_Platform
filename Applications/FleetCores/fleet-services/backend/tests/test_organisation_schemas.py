import pytest
from pydantic import ValidationError

from app.modules.core.platform.admin_routes import ZolexoraOrgLink
from app.modules.identity.organisations.schemas import OnboardingRequest, ZolexoraOrgLinkRequest


def test_canonical_zolexora_org_handle_is_accepted_for_onboarding_and_links():
    handle = "acme-logistics@zolexora.com"

    onboarding = OnboardingRequest(
        name="Acme Fleet",
        organisation_type="Private Limited Company",
        zolexora_org_id=handle,
    )
    assert onboarding.zolexora_org_id == handle
    assert ZolexoraOrgLinkRequest(zolexora_org_id=handle).zolexora_org_id == handle
    assert ZolexoraOrgLink(zolexora_org_id=handle).zolexora_org_id == handle


def test_legacy_zx_org_handle_remains_accepted():
    handle = "ZX-ORG-AB12-TEST-0001"

    assert OnboardingRequest(
        name="Legacy Fleet",
        organisation_type="Private Limited Company",
        zolexora_org_id=handle,
    ).zolexora_org_id == handle


def test_invalid_zolexora_org_handle_is_rejected():
    with pytest.raises(ValidationError):
        OnboardingRequest(
            name="Invalid Fleet",
            organisation_type="Private Limited Company",
            zolexora_org_id="acme@invalid.example",
        )
