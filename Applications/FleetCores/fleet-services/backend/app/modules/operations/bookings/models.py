"""SQLAlchemy models for bookings (source of truth: alembic/versions)."""
from typing import Optional
import datetime
import uuid

from sqlalchemy import Boolean, DateTime, Enum, ForeignKeyConstraint, Index, Integer, PrimaryKeyConstraint, String, Text, UniqueConstraint, Uuid, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.modules.operations.bookings.enums import BookingServiceType, BookingStatus


class BookingSequence(Base):
    __tablename__ = 'booking_sequences'
    __table_args__ = (
        ForeignKeyConstraint(['service_provider_id'], ['organisations.id'], ondelete='CASCADE', name='fk_booking_sequences_service_provider_id_organisations'),
        PrimaryKeyConstraint('service_provider_id', 'year', name='pk_booking_sequences'),
    )

    service_provider_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    year: Mapped[int] = mapped_column(Integer, primary_key=True)
    last_seq: Mapped[int] = mapped_column(Integer, default=0, nullable=False)


class Booking(Base):
    __tablename__ = 'bookings'
    __table_args__ = (
        ForeignKeyConstraint(['customer_id'], ['clients.id'], ondelete='RESTRICT', name='fk_bookings_customer_id_clients'),
        ForeignKeyConstraint(['service_provider_id'], ['organisations.id'], ondelete='RESTRICT', name='fk_bookings_service_provider_id_organisations'),
        ForeignKeyConstraint(['operating_unit_id', 'service_provider_id'], ['operating_units.id', 'operating_units.organisation_id'], ondelete='SET NULL', name='fk_bookings_ou_org'),
        ForeignKeyConstraint(['rate_card_version_id'], ['rate_card_versions.id'], ondelete='RESTRICT', name='fk_bookings_rate_card_version_id_rate_card_versions'),
        ForeignKeyConstraint(['default_driver_id'], ['drivers.id'], ondelete='SET NULL', name='fk_bookings_default_driver_id_drivers'),
        ForeignKeyConstraint(['default_vehicle_id'], ['vehicles.id'], ondelete='SET NULL', name='fk_bookings_default_vehicle_id_vehicles'),
        ForeignKeyConstraint(['parent_booking_id'], ['bookings.id'], ondelete='SET NULL', name='fk_bookings_parent_booking_id_bookings'),
        PrimaryKeyConstraint('id', name='pk_bookings'),
        UniqueConstraint('service_provider_id', 'booking_number', name='uq_booking_sp_num'),
        Index('ix_bookings_customer_id', 'customer_id'),
        Index('ix_bookings_service_provider_id', 'service_provider_id'),
        Index('ix_bookings_operating_unit_id', 'operating_unit_id'),
        Index('ix_bookings_is_template', 'is_template'),
        Index('ix_bookings_parent_booking_id', 'parent_booking_id'),
        Index('uq_booking_sp_route_code', 'service_provider_id', 'route_code', unique=True, postgresql_where=text('is_template = true')),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    booking_number: Mapped[str] = mapped_column(String(64), nullable=False)
    service_provider_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    customer_id: Mapped[Optional[uuid.UUID]] = mapped_column(Uuid, nullable=True)
    operating_unit_id: Mapped[Optional[uuid.UUID]] = mapped_column(Uuid, nullable=True)
    rate_card_version_id: Mapped[Optional[uuid.UUID]] = mapped_column(Uuid, nullable=True)
    booking_type: Mapped[str] = mapped_column(String(64), nullable=False)
    service_type: Mapped[BookingServiceType] = mapped_column(
        Enum(BookingServiceType, name='booking_service_type', create_type=False, values_callable=lambda e: [m.value for m in e]),
        nullable=False,
    )
    # nullable on templates (no actual duty start time — shift_time is used instead)
    duty_start_time: Mapped[Optional[datetime.datetime]] = mapped_column(DateTime(True))
    duty_end_time: Mapped[Optional[datetime.datetime]] = mapped_column(DateTime(True))
    route_info: Mapped[object] = mapped_column(JSONB, default=dict, nullable=False)
    vehicle_requirements: Mapped[object] = mapped_column(JSONB, default=dict, nullable=False)
    driver_requirements: Mapped[object] = mapped_column(JSONB, default=dict, nullable=False)
    status: Mapped[BookingStatus] = mapped_column(
        Enum(BookingStatus, name='booking_operational_status', create_type=False, values_callable=lambda e: [m.value for m in e]),
        default=BookingStatus.DRAFT,
        nullable=False,
    )
    source: Mapped[str] = mapped_column(String(64), default='MANUAL', nullable=False)
    metadata_: Mapped[object] = mapped_column('metadata', JSONB, default=dict, nullable=False)
    audit_timestamps: Mapped[object] = mapped_column(JSONB, default=list, nullable=False)
    operational_instructions: Mapped[Optional[str]] = mapped_column(Text)
    eway_bill_number: Mapped[Optional[str]] = mapped_column(String(32))
    eway_bill_valid_until: Mapped[Optional[datetime.datetime]] = mapped_column(DateTime(True))
    stops: Mapped[object] = mapped_column(JSONB, default=list, nullable=False)
    boarding_pin: Mapped[Optional[str]] = mapped_column(String(8))
    escort_required: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    escort_guard_name: Mapped[Optional[str]] = mapped_column(String(128))
    safe_drop_confirmed_at: Mapped[Optional[datetime.datetime]] = mapped_column(DateTime(True))
    schema_name: Mapped[Optional[str]] = mapped_column(String(120))
    custom_fields: Mapped[object] = mapped_column(JSONB, default=dict, nullable=False)
    # ── Roster template fields (is_template=True rows only) ──────────────────
    is_template: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    route_code: Mapped[Optional[str]] = mapped_column(String(64))
    route_name: Mapped[Optional[str]] = mapped_column(String(128))
    shift_label: Mapped[Optional[str]] = mapped_column(String(64))
    shift_time: Mapped[Optional[str]] = mapped_column(String(16))
    duration_minutes: Mapped[Optional[int]] = mapped_column(Integer)
    weekdays: Mapped[Optional[object]] = mapped_column(JSONB)
    default_driver_id: Mapped[Optional[uuid.UUID]] = mapped_column(Uuid)
    default_vehicle_id: Mapped[Optional[uuid.UUID]] = mapped_column(Uuid)
    parent_booking_id: Mapped[Optional[uuid.UUID]] = mapped_column(Uuid)
