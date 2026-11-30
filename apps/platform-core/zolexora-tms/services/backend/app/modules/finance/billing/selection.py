import datetime
import uuid

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.finance.billing.models import RateCard, RateCardVersion


async def select_rate_card_version(
    db: AsyncSession,
    *,
    organisation_id: uuid.UUID,
    customer_id: uuid.UUID,
    service_code: str,
    effective_at: datetime.datetime,
    requested_version_id: uuid.UUID | None = None,
) -> tuple[RateCard, RateCardVersion] | None:
    if effective_at.tzinfo is None:
        effective_at = effective_at.replace(tzinfo=datetime.timezone.utc)

    query = (
        select(RateCard, RateCardVersion)
        .join(RateCardVersion, RateCardVersion.rate_card_id == RateCard.id)
        .where(
            RateCard.organisation_id == organisation_id,
            (RateCard.customer_id == customer_id) | (RateCard.customer_id.is_(None)),
            RateCard.booking_type == service_code,
            RateCard.is_active.is_(True),
            RateCardVersion.effective_from <= effective_at,
            (RateCardVersion.effective_to.is_(None)) | (RateCardVersion.effective_to > effective_at),
        )
    )
    if requested_version_id:
        query = query.where(RateCardVersion.id == requested_version_id)
    else:
        query = query.order_by(
            RateCard.customer_id.is_(None),
            RateCardVersion.effective_from.desc(),
            RateCardVersion.version_number.desc(),
        ).limit(1)

    row = (await db.execute(query)).first()
    if row:
        return row
    if requested_version_id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="The selected rate card version is inactive, out of date, or does not match this client and service.",
        )
    return None
