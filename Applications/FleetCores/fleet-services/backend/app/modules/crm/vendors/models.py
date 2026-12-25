import enum
import uuid
from sqlalchemy import Enum, ForeignKey, Index, String, text, select
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column
from app.db.base import Base, TimestampMixin
from app.modules.crm.clients.models import Party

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


_vendor_selectable = select(
    Party.id.label("id"), Party.organisation_id.label("organisation_id"), Party.name.label("name"),
    Party.contact_person.label("contact_person"), Party.email.label("email"), Party.phone.label("phone"),
    Party.address.label("address"), Party.zolexora_id.label("zolexora_id"),
    Party.vendor_code.label("vendor_code"), Party.vendor_type.label("vendor_type"),
    Party.gstin.label("gstin"), Party.pan.label("pan"),
    Party.bank_account_name.label("bank_account_name"), Party.bank_account_number.label("bank_account_number"),
    Party.bank_ifsc.label("bank_ifsc"), Party.bank_name.label("bank_name"),
    Party.vendor_status.label("status"), Party.vendor_notes.label("notes"),
    Party.created_at.label("created_at"), Party.updated_at.label("updated_at"),
).where(Party.is_vendor.is_(True)).subquery("vendor_party_records")


class Vendor(Base):
    """Read model for the vendor role, selected directly from Party tables."""
    __table__ = _vendor_selectable
    __mapper_args__ = {"primary_key": [_vendor_selectable.c.id]}
