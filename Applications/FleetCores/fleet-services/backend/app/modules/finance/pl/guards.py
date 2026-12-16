"""Financial period enforcement & audit logging helpers."""
import datetime
from decimal import Decimal
import enum
import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.finance.pl.enums import PeriodStatus
from app.modules.finance.pl.models import FinancialAuditLog, FinancialPeriod


def _to_utc_day_bounds(
    target_date: datetime.date | datetime.datetime,
) -> tuple[datetime.datetime, datetime.datetime]:
    day = (
        target_date.astimezone(datetime.timezone.utc).date()
        if isinstance(target_date, datetime.datetime)
        else target_date
    )
    return (
        datetime.datetime.combine(day, datetime.time.min, tzinfo=datetime.timezone.utc),
        datetime.datetime.combine(day, datetime.time.max, tzinfo=datetime.timezone.utc),
    )


async def ensure_open_financial_period(
    db: AsyncSession,
    organisation_id: uuid.UUID,
    target_date: datetime.date | datetime.datetime,
    *,
    action: str = "record this financial transaction",
) -> None:
    """Reject mutations dated inside a CLOSED financial period for the organisation."""
    day_start, day_end = _to_utc_day_bounds(target_date)
    closed_period = (
        await db.execute(
            select(FinancialPeriod.period_name)
            .where(
                FinancialPeriod.organisation_id == organisation_id,
                FinancialPeriod.status == PeriodStatus.CLOSED,
                FinancialPeriod.start_date <= day_end,
                FinancialPeriod.end_date >= day_start,
            )
            .limit(1)
        )
    ).scalar_one_or_none()
    if isinstance(closed_period, str) and closed_period:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Financial period '{closed_period}' is closed; cannot {action}.",
        )


def _json_safe(value: object) -> object:
    if value is None:
        return None
    if isinstance(value, dict):
        return {str(k): _json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(v) for v in value]
    if isinstance(value, (datetime.datetime, datetime.date)):
        return value.isoformat()
    if isinstance(value, (uuid.UUID, Decimal)):
        return str(value)
    if isinstance(value, enum.Enum):
        return value.value
    return value


def record_financial_audit(
    db: AsyncSession,
    organisation_id: uuid.UUID,
    *,
    entity_type: str,
    entity_id: object,
    action: str,
    actor_id: uuid.UUID | None = None,
    old_values: dict | None = None,
    new_values: dict | None = None,
) -> FinancialAuditLog:
    """Append an immutable entry to financial_audit_logs in the current transaction."""
    entry = FinancialAuditLog(
        organisation_id=organisation_id,
        entity_type=entity_type[:64],
        entity_id=str(entity_id)[:128],
        action=action[:64],
        actor_id=actor_id,
        old_values=_json_safe(old_values),
        new_values=_json_safe(new_values),
    )
    db.add(entry)
    return entry
