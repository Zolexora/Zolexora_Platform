import enum
import uuid
from sqlalchemy import Boolean, Enum, ForeignKey, Index, String, Integer, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column
from app.db.base import Base, TimestampMixin

class VendorStatus(str, enum.Enum):
    ACTIVE = "ACTIVE"
    INACTIVE = "INACTIVE"


class VendorType(str, enum.Enum):
    FLEET_SUPPLIER = "FLEET_SUPPLIER"
    WORKSHOP = "WORKSHOP"
    FUEL_PARTNER = "FUEL_PARTNER"
    BROKER = "BROKER"
    DCO = "DCO"
    EMI_DRIVER = "EMI_DRIVER"
    OTHER = "OTHER"


class Vendor(Base, TimestampMixin):
    __tablename__ = "vendors"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=False, index=True)
    # Stable public identity shared with AuthGuard. Keep `id` as the internal FK.
    zolexora_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    vendor_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    vendor_type: Mapped[VendorType] = mapped_column(Enum(VendorType, name="vendor_type", create_type=False), nullable=False)
    contact_person: Mapped[str | None] = mapped_column(String(120), nullable=True)
    email: Mapped[str | None] = mapped_column(String(160), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(32), nullable=True)
    address: Mapped[str | None] = mapped_column(String, nullable=True)
    gstin: Mapped[str | None] = mapped_column(String(15), nullable=True)
    pan: Mapped[str | None] = mapped_column(String(10), nullable=True)
    bank_account_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    bank_account_number: Mapped[str | None] = mapped_column(String(64), nullable=True)
    bank_ifsc: Mapped[str | None] = mapped_column(String(20), nullable=True)
    bank_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    status: Mapped[VendorStatus] = mapped_column(Enum(VendorStatus, name="vendor_status", create_type=False), default=VendorStatus.ACTIVE, nullable=False)
    is_zolexora_user: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", nullable=False)
    zolexora_org_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    notes: Mapped[str | None] = mapped_column(String, nullable=True)

    __table_args__ = (
        Index(
            "uq_vendors_org_vendor_code",
            "organisation_id",
            "vendor_code",
            unique=True,
            postgresql_where=text("vendor_code IS NOT NULL"),
        ),
        Index(
            "uq_vendors_org_zolexora_id",
            "organisation_id",
            "zolexora_id",
            unique=True,
            postgresql_where=text("zolexora_id IS NOT NULL AND zolexora_id <> ''"),
        ),
        Index(
            "uq_vendors_org_gstin",
            "organisation_id",
            "gstin",
            unique=True,
            postgresql_where=text("gstin IS NOT NULL AND gstin <> ''"),
        ),
    )
