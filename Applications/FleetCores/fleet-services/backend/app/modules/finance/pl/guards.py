"""Financial period enforcement helpers."""
import datetime
import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.finance.pl.enums import PeriodStatus
from app.modules.finance.pl.models import FinancialPeriod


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
