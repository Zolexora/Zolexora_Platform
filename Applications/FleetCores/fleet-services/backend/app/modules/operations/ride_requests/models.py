import datetime
import uuid
from sqlalchemy import DateTime, DECIMAL, ForeignKey, String
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column
from app.db.base import Base, TimestampMixin


class RideRequest(Base, TimestampMixin):
    """Cross-org ride & captain booking request bridging YatraaGo, Corporate SP, and Captains."""

    __tablename__ = "ride_requests"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    request_number: Mapped[str] = mapped_column(String(32), unique=True, nullable=False, index=True)
    kind: Mapped[str] = mapped_column(String(32), nullable=False, index=True)  # YATRAAGO_RIDE | CORPORATE_CAPTAIN_REQUEST
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="OPEN", index=True)

    # Originator / Rider identity (Track 1 personal uid or Track 2 corporate user uid)
    requester_user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    requester_name: Mapped[str | None] = mapped_column(String(160), nullable=True)
    requester_phone: Mapped[str | None] = mapped_column(String(32), nullable=True)
    requester_email: Mapped[str | None] = mapped_column(String(160), nullable=True)

    # Corporate org link (set when claimed by Corp or posted as Corporate Captain Request)
    organisation_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("organisations.id", ondelete="CASCADE"), nullable=True, index=True
    )
    source_organisation_name: Mapped[str | None] = mapped_column(String(160), nullable=True)
    booking_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("bookings.id", ondelete="SET NULL"), nullable=True, index=True
    )

    # Assigned individual Captain (yatraago-capt)
    captain_user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True, index=True)
    captain_name: Mapped[str | None] = mapped_column(String(160), nullable=True)
    captain_phone: Mapped[str | None] = mapped_column(String(32), nullable=True)

    # Trip parameters
    vehicle_category: Mapped[str] = mapped_column(String(32), nullable=False, default="SEDAN")
    pickup_address: Mapped[str] = mapped_column(String, nullable=False)
    drop_address: Mapped[str] = mapped_column(String, nullable=False)
    duty_start_time: Mapped[datetime.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    stops: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    boarding_pin: Mapped[str | None] = mapped_column(String(8), nullable=True)
    offered_fare: Mapped[float | None] = mapped_column(DECIMAL(12, 2), nullable=True)
    notes: Mapped[str | None] = mapped_column(String, nullable=True)
    metadata_: Mapped[dict] = mapped_column("metadata", JSONB, default=dict, nullable=False)

    accepted_at: Mapped[datetime.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    started_at: Mapped[datetime.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_at: Mapped[datetime.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
