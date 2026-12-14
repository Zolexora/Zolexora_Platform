import datetime
import uuid

from sqlalchemy import DateTime, ForeignKeyConstraint, Index, Integer, PrimaryKeyConstraint, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


def _now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


class TollStatement(Base):
    __tablename__ = "toll_statements"
    __table_args__ = (
        ForeignKeyConstraint(["organisation_id"], ["organisations.id"], ondelete="CASCADE"),
        PrimaryKeyConstraint("id", name="pk_toll_statements"),
        Index("ix_toll_statements_organisation_id", "organisation_id"),
        Index("ix_toll_statements_uploaded_at", "uploaded_at"),
        Index("ix_toll_statements_status", "reconciliation_status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    file_name: Mapped[str] = mapped_column(String(255), nullable=False)
    content_type: Mapped[str] = mapped_column(String(128), nullable=False)
    file_url: Mapped[str] = mapped_column(String(1024), nullable=False)
    file_size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    reconciliation_status: Mapped[str] = mapped_column(String(32), default="PENDING", nullable=False)
    uploaded_by_user_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    uploaded_at: Mapped[datetime.datetime] = mapped_column(DateTime(True), default=_now, nullable=False)
