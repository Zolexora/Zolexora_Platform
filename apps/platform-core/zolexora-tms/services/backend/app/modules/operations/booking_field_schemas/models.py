import datetime
import uuid

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKeyConstraint, Index, PrimaryKeyConstraint, String, UniqueConstraint, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


def _now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


class BookingFieldSchema(Base):
    __tablename__ = "booking_field_schemas"
    __table_args__ = (
        ForeignKeyConstraint(["organisation_id"], ["organisations.id"], ondelete="CASCADE", name="fk_booking_field_schemas_organisation_id_organisations"),
        PrimaryKeyConstraint("id", name="pk_booking_field_schemas"),
        CheckConstraint("schema_scope IN ('ORG_SELF', 'PARTNER_CLIENT', 'PARTNER_VENDOR')", name="chk_booking_field_schemas_scope"),
        CheckConstraint("preset_type IN ('PASSENGER_STANDARD', 'CARGO_STANDARD', 'CUSTOM')", name="chk_booking_field_schemas_preset"),
        UniqueConstraint("organisation_id", "schema_scope", "partner_id", name="uq_booking_field_schemas_org_scope_partner"),
        UniqueConstraint("organisation_id", "schema_name", name="uq_booking_field_schemas_org_name"),
        Index("ix_booking_field_schemas_organisation_id", "organisation_id"),
        Index("ix_booking_field_schemas_partner_id", "partner_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    schema_scope: Mapped[str] = mapped_column(String(32), nullable=False)
    partner_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    schema_name: Mapped[str] = mapped_column(String(120), nullable=False)
    preset_type: Mapped[str] = mapped_column(String(32), nullable=False, default="CUSTOM")
    standard_fields: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    custom_fields: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime.datetime] = mapped_column(DateTime(True), default=_now, nullable=False)
    updated_at: Mapped[datetime.datetime] = mapped_column(DateTime(True), default=_now, onupdate=_now, nullable=False)
