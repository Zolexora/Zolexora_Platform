import uuid
from typing import List, Optional
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.repository import BaseTenantRepository
from app.core.tenant import TenantContext
from app.modules.operations.operating_units.models import (
    OperatingUnit,
    OperatingUnitLocation,
    OperatingUnitMember,
)

class OperatingUnitRepository(BaseTenantRepository[OperatingUnit]):
    def __init__(self, db: AsyncSession, tenant: TenantContext):
        super().__init__(OperatingUnit, db, tenant)

    async def list_units(
        self,
        parent_operating_unit_id: Optional[uuid.UUID] = None,
        limit: int = 500,
    ) -> List[OperatingUnit]:
        stmt = select(self.model).where(self._tenant_filter())
        if parent_operating_unit_id is not None:
            stmt = stmt.where(self.model.parent_operating_unit_id == parent_operating_unit_id)
        stmt = stmt.order_by(
            self.model.parent_operating_unit_id.is_not(None),
            self.model.name,
            self.model.code,
        ).limit(limit)
        result = await self.db.execute(stmt)
        return list(result.scalars().all())

class OperatingUnitLocationRepository(BaseTenantRepository[OperatingUnitLocation]):
    def __init__(self, db: AsyncSession, tenant: TenantContext):
        super().__init__(OperatingUnitLocation, db, tenant)
        
    async def list_by_operating_unit(self, operating_unit_id: uuid.UUID) -> List[OperatingUnitLocation]:
        stmt = select(self.model).where(
            self._tenant_filter(),
            self.model.operating_unit_id == operating_unit_id
        )
        result = await self.db.execute(stmt)
        return list(result.scalars().all())


class OperatingUnitMemberRepository(BaseTenantRepository[OperatingUnitMember]):
    def __init__(self, db: AsyncSession, tenant: TenantContext):
        super().__init__(OperatingUnitMember, db, tenant)

    async def list_members(
        self,
        operating_unit_id: Optional[uuid.UUID] = None,
    ) -> List[OperatingUnitMember]:
        stmt = select(self.model).where(self._tenant_filter())
        if operating_unit_id is not None:
            stmt = stmt.where(self.model.operating_unit_id == operating_unit_id)
        stmt = stmt.order_by(self.model.created_at.asc())
        result = await self.db.execute(stmt)
        return list(result.scalars().all())
