from decimal import Decimal
import enum
import uuid
from sqlalchemy import Boolean, CheckConstraint, Enum, ForeignKey, ForeignKeyConstraint, Index, Integer, Numeric, String, UniqueConstraint, select, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship, foreign
from app.db.base import Base, TimestampMixin

class ClientStatus(str, enum.Enum):
    ACTIVE = "ACTIVE"
    INACTIVE = "INACTIVE"
    ONBOARDING = "ONBOARDING"
    SUSPENDED = "SUSPENDED"


class Party(Base, TimestampMixin):
    """Shared legal identity referenced by role-specific CRM records."""
    __tablename__ = "parties"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    organisation_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    contact_person: Mapped[str | None] = mapped_column(String(120))
    email: Mapped[str | None] = mapped_column(String(160))
    phone: Mapped[str | None] = mapped_column(String(32))
    address: Mapped[str | None] = mapped_column(String)
    billing_address: Mapped[str | None] = mapped_column(String)

    __table_args__ = (UniqueConstraint("id", "organisation_id", name="uq_parties_id_organisation_id"),)


class PartyProfile(Base, TimestampMixin):
    """Single role-aware profile for a shared Party identity."""
    __tablename__ = "party_profiles"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    organisation_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False)
    is_client: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_vendor: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_self: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    client_code: Mapped[str | None] = mapped_column(String(64))
    vendor_code: Mapped[str | None] = mapped_column(String(64))
    zolexora_id: Mapped[str | None] = mapped_column(String(64))
    gstin: Mapped[str | None] = mapped_column(String(15))
    pan: Mapped[str | None] = mapped_column(String(10))
    payment_terms_days: Mapped[int | None] = mapped_column(Integer)
    credit_limit: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    client_status: Mapped[ClientStatus | None] = mapped_column(Enum(ClientStatus, name="client_status", create_type=False))
    is_zolexora_user: Mapped[bool | None] = mapped_column(Boolean)
    zolexora_org_id: Mapped[str | None] = mapped_column(String(64))
    vendor_type: Mapped[str | None] = mapped_column(Enum("FLEET_SUPPLIER", "WORKSHOP", "FUEL_PARTNER", "BROKER", "DCO", "EMI_DRIVER", "OTHER", name="vendor_type", create_type=False))
    bank_account_name: Mapped[str | None] = mapped_column(String(120))
    bank_account_number: Mapped[str | None] = mapped_column(String(64))
    bank_ifsc: Mapped[str | None] = mapped_column(String(20))
    bank_name: Mapped[str | None] = mapped_column(String(120))
    vendor_status: Mapped[str | None] = mapped_column(Enum("ACTIVE", "INACTIVE", name="vendor_status", create_type=False))
    client_notes: Mapped[str | None] = mapped_column(String)
    vendor_notes: Mapped[str | None] = mapped_column(String)

    __table_args__ = (
        ForeignKeyConstraint(["id", "organisation_id"], ["parties.id", "parties.organisation_id"], ondelete="CASCADE", name="fk_party_profiles_party_org"),
        UniqueConstraint("id", "organisation_id", name="uq_party_profiles_id_organisation_id"),
        CheckConstraint("is_client OR is_vendor OR is_self", name="ck_party_profiles_has_role"),
        CheckConstraint("NOT is_self OR id = organisation_id", name="ck_party_profiles_self_matches_org"),
        CheckConstraint("credit_limit IS NULL OR credit_limit >= 0", name="ck_party_profiles_credit_limit_non_neg"),
        CheckConstraint("payment_terms_days IS NULL OR payment_terms_days >= 0", name="ck_party_profiles_payment_terms_non_neg"),
        Index("ix_party_profiles_organisation_id", "organisation_id"),
        Index("ix_party_profiles_client_status_created", "organisation_id", "client_status", text("created_at DESC"), postgresql_where=text("is_client")),
        Index("ix_party_profiles_vendor_status_created", "organisation_id", "vendor_status", text("created_at DESC"), postgresql_where=text("is_vendor")),
        Index("uq_party_profiles_self_org", "organisation_id", unique=True, postgresql_where=text("is_self")),
        Index("uq_party_profiles_client_code", "organisation_id", text("upper(btrim(client_code))"), unique=True, postgresql_where=text("is_client AND client_code IS NOT NULL AND btrim(client_code) <> ''")),
        Index("uq_party_profiles_vendor_code", "organisation_id", text("upper(btrim(vendor_code))"), unique=True, postgresql_where=text("is_vendor AND vendor_code IS NOT NULL AND btrim(vendor_code) <> ''")),
        Index("uq_party_profiles_zolexora_id", "organisation_id", text("lower(btrim(zolexora_id))"), unique=True, postgresql_where=text("zolexora_id IS NOT NULL AND btrim(zolexora_id) <> ''")),
        Index("uq_party_profiles_gstin", "organisation_id", text("upper(btrim(gstin))"), unique=True, postgresql_where=text("gstin IS NOT NULL AND btrim(gstin) <> ''")),
        Index("uq_party_profiles_pan", "organisation_id", text("upper(btrim(pan))"), unique=True, postgresql_where=text("pan IS NOT NULL AND btrim(pan) <> ''")),
    )

_client_selectable = select(
    Party.id.label("id"), Party.organisation_id.label("organisation_id"), Party.name.label("name"),
    Party.contact_person.label("contact_person"), Party.email.label("email"), Party.phone.label("phone"),
    Party.billing_address.label("billing_address"), PartyProfile.zolexora_id.label("zolexora_id"),
    PartyProfile.client_code.label("client_code"), PartyProfile.gstin.label("gstin"), PartyProfile.pan.label("pan"),
    PartyProfile.payment_terms_days.label("payment_terms_days"), PartyProfile.credit_limit.label("credit_limit"),
    PartyProfile.client_status.label("status"), PartyProfile.is_zolexora_user.label("is_zolexora_user"),
    PartyProfile.zolexora_org_id.label("zolexora_org_id"), PartyProfile.client_notes.label("notes"),
    Party.created_at.label("created_at"), Party.updated_at.label("updated_at"),
).join(PartyProfile, (PartyProfile.id == Party.id) & (PartyProfile.organisation_id == Party.organisation_id)).where(PartyProfile.is_client.is_(True)).subquery("client_party_records")


class Client(Base):
    """Read model for the client role, selected directly from Party tables."""
    __table__ = _client_selectable
    __mapper_args__ = {"primary_key": [_client_selectable.c.id]}

    locations: Mapped[list["ClientLocation"]] = relationship(
        "ClientLocation",
        primaryjoin="and_(Client.id == foreign(ClientLocation.client_id), Client.organisation_id == ClientLocation.organisation_id)",
        back_populates="client",
        viewonly=True,
    )

class ClientLocation(Base, TimestampMixin):
    __tablename__ = "party_locations"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True)
    client_id: Mapped[uuid.UUID] = mapped_column("party_id", UUID(as_uuid=True), nullable=False, index=True)
    operating_unit_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    address: Mapped[str | None] = mapped_column(String, nullable=True)
    city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    state: Mapped[str | None] = mapped_column(String(100), nullable=True)
    pincode: Mapped[str | None] = mapped_column(String(20), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="ACTIVE", nullable=False)

    client: Mapped["Client"] = relationship(
        "Client",
        primaryjoin="and_(foreign(ClientLocation.client_id) == Client.id, ClientLocation.organisation_id == Client.organisation_id)",
        back_populates="locations",
        viewonly=True,
    )
    operating_unit = relationship("app.modules.operations.operating_units.models.OperatingUnit", overlaps="client,locations")

    __table_args__ = (
        ForeignKeyConstraint(
            ["party_id", "organisation_id"],
            ["parties.id", "parties.organisation_id"],
            name="fk_party_location_party_org",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["operating_unit_id", "organisation_id"],
            ["operating_units.id", "operating_units.organisation_id"],
            name="fk_party_location_ou_org",
            ondelete="SET NULL",
        ),
        UniqueConstraint("id", "organisation_id", name="uq_party_location_id_organisation_id"),
    )

class ClientOperatingUnit(Base, TimestampMixin):
    __tablename__ = "party_operating_units"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True)
    client_id: Mapped[uuid.UUID] = mapped_column("party_id", UUID(as_uuid=True), nullable=False, index=True)
    operating_unit_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(20), default="ACTIVE", nullable=False)

    __table_args__ = (
        UniqueConstraint("party_id", "operating_unit_id", name="uq_party_ou"),
        ForeignKeyConstraint(
            ["party_id", "organisation_id"],
            ["parties.id", "parties.organisation_id"],
            name="fk_party_ou_party_org",
            ondelete="CASCADE",
        ),
        # Assuming operating_units has unique constraint on id and organisation_id (added just now)
        ForeignKeyConstraint(
            ["operating_unit_id", "organisation_id"],
            ["operating_units.id", "operating_units.organisation_id"],
            name="fk_party_ou_ou_org",
            ondelete="CASCADE",
        ),
    )

class ClientLocationOUHistory(Base, TimestampMixin):
    __tablename__ = "operating_units_history"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True)
    client_location_id: Mapped[uuid.UUID] = mapped_column("party_location_id", UUID(as_uuid=True), nullable=False, index=True)
    previous_operating_unit_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    new_operating_unit_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    actor_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    reason: Mapped[str | None] = mapped_column(String, nullable=True)

    __table_args__ = (
        ForeignKeyConstraint(
            ["party_location_id", "organisation_id"],
            ["party_locations.id", "party_locations.organisation_id"],
            name="fk_operating_units_history_party_location_org",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["previous_operating_unit_id", "organisation_id"],
            ["operating_units.id", "operating_units.organisation_id"],
            name="fk_history_prev_ou_org",
            ondelete="SET NULL",
        ),
        ForeignKeyConstraint(
            ["new_operating_unit_id", "organisation_id"],
            ["operating_units.id", "operating_units.organisation_id"],
            name="fk_history_new_ou_org",
            ondelete="SET NULL",
        ),
    )


# Generic names for new code; legacy CRM names remain aliases for API/service compatibility.
PartyLocation = ClientLocation
PartyOperatingUnit = ClientOperatingUnit
OperatingUnitsHistory = ClientLocationOUHistory
