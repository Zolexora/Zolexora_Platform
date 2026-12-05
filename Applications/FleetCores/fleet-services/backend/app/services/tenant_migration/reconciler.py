from decimal import Decimal
from typing import Any, Dict, List
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from .exporter import build_tenant_table_query


class TenantDataReconciler:
    def __init__(self, pg_db: AsyncSession, importer, org_id: str):
        self.pg_db = pg_db
        self.importer = importer
        self.org_id = org_id

    async def reconcile(self, tables: List[str]) -> Dict[str, Any]:
        result: Dict[str, Any] = {
            "tables": {},
            "counts_match": True,
            "financials_match": True,
            "details": [],
        }

        for table in tables:
            pg_query = text(build_tenant_table_query(table, "COUNT(*)"))
            pg_count = (await self.pg_db.execute(pg_query, {"org_id": self.org_id})).scalar()

            sqlite_table = self.importer.get_table(table)
            with self.importer.engine.connect() as conn:
                sqlite_count = conn.execute(select(func.count()).select_from(sqlite_table)).scalar_one()

            matches = pg_count == sqlite_count
            if not matches:
                result["counts_match"] = False
                result["details"].append(f"Count mismatch in {table}: PG={pg_count}, D1={sqlite_count}")

            result["tables"][table] = {
                "source_count": pg_count,
                "dest_count": sqlite_count,
                "matches": matches,
            }

            if table == "invoices":
                pg_sum_q = text("SELECT SUM(grand_total) FROM public.invoices WHERE organisation_id = :org_id")
                pg_sum = (await self.pg_db.execute(pg_sum_q, {"org_id": self.org_id})).scalar() or 0

                invoices_table = self.importer.get_table("invoices")
                with self.importer.engine.connect() as conn:
                    d1_values = conn.execute(select(invoices_table.c.grand_total)).scalars()
                    d1_sum = sum(Decimal(value) for value in d1_values if value is not None)

                if Decimal(str(pg_sum)) != d1_sum:
                    result["financials_match"] = False
                    result["details"].append(f"Financial mismatch in invoices: PG={pg_sum}, D1={d1_sum}")

        return result
