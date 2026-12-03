from datetime import datetime
from typing import Optional
import uuid
from pydantic import BaseModel, ConfigDict, Field, field_validator
from app.modules.identity.organisations.models import OrganisationStatus, OrganisationType, WorkspaceType
from app.modules.identity.organisations.membership_models import MemberStatus


# AuthGuard issues canonical organisation handles such as
# ``acme-logistics@zolexora.com``. Keep accepting legacy ZX-ORG IDs so
# existing FleetCores rows can still be linked while they are migrated.
ZOLEXORA_ORG_ID_PATTERN = (
    r"^(?:[A-Za-z0-9][A-Za-z0-9._-]{1,48}[A-Za-z0-9]@zolexora\.com|ZX-ORG-[A-Za-z0-9_-]+)$"
)


class OrganisationBase(BaseModel):
    name: str = Field(..., min_length=2, max_length=160, description="Legal business/organisation name")
    organisation_type: OrganisationType = Field(..., description="Legal classification of organisation")
    workspace_type: WorkspaceType = Field(
        default=WorkspaceType.SERVICE_PROVIDER,
        description="Interface mode for this workspace: SERVICE_PROVIDER or CLIENT",
    )


class OrganisationCreate(OrganisationBase):
    pass


class OrganisationResponse(OrganisationBase):
    id: uuid.UUID
    status: OrganisationStatus
    zolexora_org_id: Optional[str] = None
    auto_confirm_requested_bookings: bool = False
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)


class BookingAutomationSettings(BaseModel):
    auto_confirm_requested_bookings: bool = False


class OnboardingRequest(OrganisationBase):
    zolexora_org_id: Optional[str] = Field(None, min_length=3, max_length=64, pattern=ZOLEXORA_ORG_ID_PATTERN)


class ZolexoraOrgLinkRequest(BaseModel):
    zolexora_org_id: str = Field(..., min_length=3, max_length=64, pattern=ZOLEXORA_ORG_ID_PATTERN)
    name: Optional[str] = Field(None, min_length=2, max_length=160)


class OnboardingResponse(BaseModel):
    organisation: OrganisationResponse
    role_code: str
    message: str


class MemberInviteRequest(BaseModel):
    email: str = Field(..., description="Email address of user to invite")


class MemberResponse(BaseModel):
    id: uuid.UUID
    organisation_id: uuid.UUID
    user_id: uuid.UUID
    status: MemberStatus
    is_creator: bool
    is_commander: bool
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)

class InvitationResponse(BaseModel):
    id: uuid.UUID
    organisation_id: uuid.UUID
    email: str
    status: str
    expires_at: datetime
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)

class CommanderTransferRequest(BaseModel):
    new_commander_user_id: uuid.UUID
    former_commander_role: str = Field(..., description="Role code assigned to the former commander after transfer")
    password: Optional[str] = Field(None, description="Current password for re-authentication confirmation if applicable")
