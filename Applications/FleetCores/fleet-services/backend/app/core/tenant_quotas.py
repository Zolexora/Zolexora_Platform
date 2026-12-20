"""Tenant quota reads and transaction-scoped capacity reservations."""
from __future__ import annotations

import datetime
import uuid
from typing import Literal

from fastapi import HTTPException, status
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

QuotaResource = Literal["members", "vehicles", "duties"]

_QUOTA_FIELDS: dict[QuotaResource, tuple[str, int]] = {
    "members": ("max_members", 50),
    "vehicles": ("max_vehicles", 100),
    "duties": ("max_duties_per_month", 1000),
}


async def lock_tenant_quota(db: AsyncSession, organisation_id: uuid.UUID) -> None:
    """Serialize quota changes and admissions for one tenant until transaction end."""
    await db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(CAST(:organisation_id AS text), 0))"),
        {"organisation_id": str(organisation_id)},
    )


async def quota_snapshot(
    db: AsyncSession,
    organisation_id: uuid.UUID,
    resource: QuotaResource,
) -> tuple[int, int]:
    """Return (remaining, configured limit) while holding the tenant's quota lock."""
    from app.modules.core.platform.models import TenantQuota
    from app.modules.fleet.vehicles.models import Vehicle
    from app.modules.identity.organisations.membership_models import MemberStatus, OrganisationMember
    from app.modules.operations.duties.models import Duty

    await lock_tenant_quota(db, organisation_id)
    field_name, default_limit = _QUOTA_FIELDS[resource]
    quota = (await db.execute(
        select(TenantQuota).where(TenantQuota.organisation_id == organisation_id)
    )).scalar_one_or_none()
    limit = getattr(quota, field_name) if quota is not None else default_limit

    if resource == "members":
        count_stmt = select(func.count(OrganisationMember.id)).where(
            OrganisationMember.organisation_id == organisation_id,
            OrganisationMember.status == MemberStatus.ACTIVE,
        )
    elif resource == "vehicles":
        count_stmt = select(func.count(Vehicle.id)).where(Vehicle.organisation_id == organisation_id)
    else:
        now = datetime.datetime.now(datetime.timezone.utc)
        month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        next_month = (
            month_start.replace(year=month_start.year + 1, month=1)
            if month_start.month == 12
            else month_start.replace(month=month_start.month + 1)
        )
        count_stmt = select(func.count(Duty.id)).where(
            Duty.organisation_id == organisation_id,
            Duty.created_at >= month_start,
            Duty.created_at < next_month,
        )

    current_count = (await db.execute(count_stmt)).scalar_one()
    return max(0, limit - current_count), limit


async def remaining_capacity(
    db: AsyncSession,
    organisation_id: uuid.UUID,
    resource: QuotaResource,
) -> int:
    """Return remaining capacity while holding the tenant's quota lock."""
    remaining, _limit = await quota_snapshot(db, organisation_id, resource)
    return remaining


async def ensure_quota_capacity(
    db: AsyncSession,
    organisation_id: uuid.UUID,
    resource: QuotaResource,
    additional_count: int,
) -> None:
    if additional_count <= 0:
        return
    remaining, limit = await quota_snapshot(db, organisation_id, resource)
    if additional_count > remaining:
        labels = {"members": "active members", "vehicles": "vehicles", "duties": "duties this month"}
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Tenant quota reached: maximum {limit} {labels[resource]}.",
        )
