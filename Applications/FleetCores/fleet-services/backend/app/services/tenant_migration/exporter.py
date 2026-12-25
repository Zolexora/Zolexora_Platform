from typing import Any, AsyncIterator, Dict, List
from sqlalchemy import Table, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.base import Base

# Maps each exported tenant table to (FROM alias + JOINs, WHERE clause on :org_id).
# Order respects parent-before-child dependencies.
TENANT_TABLE_QUERIES: Dict[str, tuple[str, str]] = {
    "operating_units": ("public.operating_units t", "t.organisation_id = :org_id"),
    "operating_unit_locations": ("public.operating_unit_locations t", "t.organisation_id = :org_id"),
    "operating_unit_members": ("public.operating_unit_members t", "t.organisation_id = :org_id"),
    "operating_units_history": ("public.operating_units_history t", "t.organisation_id = :org_id"),
    "parties": ("public.parties t", "t.organisation_id = :org_id"),
    "party_profiles": ("public.party_profiles t", "t.organisation_id = :org_id"),
    "party_locations": ("public.party_locations t", "t.organisation_id = :org_id"),
    "party_operating_units": ("public.party_operating_units t", "t.organisation_id = :org_id"),
    "drivers": ("public.drivers t", "t.organisation_id = :org_id"),
    "vehicles": ("public.vehicles t", "t.organisation_id = :org_id"),
    "vehicle_driver_assignments": ("public.vehicle_driver_assignments t", "t.organisation_id = :org_id"),
    "vehicle_transfer_requests": ("public.vehicle_transfer_requests t", "t.organisation_id = :org_id"),
    "booking_field_schemas": ("public.booking_field_schemas t", "t.organisation_id = :org_id"),
    "booking_export_templates": ("public.booking_export_templates t", "t.organisation_id = :org_id"),
    "rate_cards": ("public.rate_cards t", "t.organisation_id = :org_id"),
    "rate_card_versions": (
        "public.rate_card_versions t JOIN public.rate_cards rc ON rc.id = t.rate_card_id",
        "rc.organisation_id = :org_id",
    ),
    "rate_card_rules": (
        "public.rate_card_rules t "
        "JOIN public.rate_card_versions rcv ON rcv.id = t.rate_card_version_id "
        "JOIN public.rate_cards rc ON rc.id = rcv.rate_card_id",
        "rc.organisation_id = :org_id",
    ),
    "booking_sequences": ("public.booking_sequences t", "t.service_provider_id = :org_id"),
    "bookings": ("public.bookings t", "t.service_provider_id = :org_id"),
    "ride_requests": ("public.ride_requests t", "t.organisation_id = :org_id"),
    "booking_duties": ("public.booking_duties t", "t.organisation_id = :org_id"),
    "duty_assignments": (
        "public.duty_assignments t JOIN public.booking_duties d ON d.id = t.duty_id",
        "d.organisation_id = :org_id",
    ),
    "booking_trip_sequences": ("public.booking_trip_sequences t", "t.organisation_id = :org_id"),
    "booking_trips": ("public.booking_trips t", "t.organisation_id = :org_id"),
    "booking_trip_events": (
        "public.booking_trip_events t JOIN public.booking_trips tr ON tr.id = t.trip_id",
        "tr.organisation_id = :org_id",
    ),
    "fastag_transactions": ("public.fastag_transactions t", "t.organisation_id = :org_id"),
    "financial_periods": ("public.financial_periods t", "t.organisation_id = :org_id"),
    "financial_snapshots": ("public.financial_snapshots t", "t.organisation_id = :org_id"),
    "financial_snapshot_lines": (
        "public.financial_snapshot_lines t JOIN public.financial_snapshots fs ON fs.id = t.snapshot_id",
        "fs.organisation_id = :org_id",
    ),
    "billing_records": ("public.billing_records t", "t.organisation_id = :org_id"),
    "invoices": ("public.invoices t", "t.organisation_id = :org_id"),
    "invoice_lines": (
        "public.invoice_lines t JOIN public.invoices inv ON inv.id = t.invoice_id",
        "inv.organisation_id = :org_id",
    ),
    "invoice_tax_lines": (
        "public.invoice_tax_lines t JOIN public.invoices inv ON inv.id = t.invoice_id",
        "inv.organisation_id = :org_id",
    ),
    "financial_adjustment_notes": ("public.financial_adjustment_notes t", "t.organisation_id = :org_id"),
    "financial_adjustment_note_lines": (
        "public.financial_adjustment_note_lines t "
        "JOIN public.financial_adjustment_notes fan ON fan.id = t.note_id",
        "fan.organisation_id = :org_id",
    ),
    "financial_adjustment_note_tax_lines": (
        "public.financial_adjustment_note_tax_lines t "
        "JOIN public.financial_adjustment_notes fan ON fan.id = t.note_id",
        "fan.organisation_id = :org_id",
    ),
    "payments": ("public.payments t", "t.organisation_id = :org_id"),
    "payment_allocations": (
        "public.payment_allocations t JOIN public.payments p ON p.id = t.payment_id",
        "p.organisation_id = :org_id",
    ),
    "party_settlement_statements": ("public.party_settlement_statements t", "t.organisation_id = :org_id"),
    "payables": ("public.payables t", "t.organisation_id = :org_id"),
    "payable_lines": (
        "public.payable_lines t JOIN public.payables py ON py.id = t.payable_id",
        "py.organisation_id = :org_id",
    ),
    "settlements": (
        "public.settlements t JOIN public.payables py ON py.id = t.payable_id",
        "py.organisation_id = :org_id",
    ),
    "toll_statements": ("public.toll_statements t", "t.organisation_id = :org_id"),
    "expenses": ("public.expenses t", "t.organisation_id = :org_id"),
    "compliance_requirements": ("public.compliance_requirements t", "t.organisation_id = :org_id"),
    "compliance_records": ("public.compliance_records t", "t.organisation_id = :org_id"),
    "compliance_verifications": ("public.compliance_verifications t", "t.organisation_id = :org_id"),
    "financial_audit_logs": ("public.financial_audit_logs t", "t.organisation_id = :org_id"),
    "audit_logs": ("public.audit_logs t", "t.organisation_id = :org_id"),
}


def build_tenant_table_query(table_name: str, projection: str = "t.*") -> str:
    """Build a tenant-scoped SELECT SQL statement for a whitelisted tenant table."""
    if table_name not in TENANT_TABLE_QUERIES:
        raise ValueError(f"Table {table_name} is not a valid tenant table.")
    if projection not in {"t.*", "COUNT(*)"}:
        raise ValueError("Unsupported tenant table projection")
    from_clause, where_clause = TENANT_TABLE_QUERIES[table_name]
    return f"SELECT {projection} FROM {from_clause} WHERE {where_clause}"  # nosec B608


class TenantDataExporter:
    """Exports data for a specific organisation from PostgreSQL."""

    def __init__(self, db: AsyncSession, organisation_id: str):
        self.db = db
        self.organisation_id = organisation_id
        self.tenant_tables: List[str] = list(TENANT_TABLE_QUERIES.keys())

    async def get_table_schema(self) -> Dict[str, Table]:
        """Return SQLAlchemy Table definitions for exported tenant tables."""
        return {
            table_name: Base.metadata.tables[table_name]
            for table_name in self.tenant_tables
            if table_name in Base.metadata.tables
        }

    async def export_table(self, table_name: str) -> List[Dict[str, Any]]:
        """Export all rows belonging to the target organisation for one table."""
        query = text(build_tenant_table_query(table_name, "t.*"))
        result = await self.db.execute(query, {"org_id": self.organisation_id})
        return [dict(row) for row in result.mappings()]

    async def iter_table_batches(
        self, table_name: str, batch_size: int = 1000
    ) -> AsyncIterator[List[Dict[str, Any]]]:
        """Yield tenant rows in bounded batches without server-side cursors (PgBouncer-safe)."""
        if batch_size < 1:
            raise ValueError("batch_size must be positive")
        query = text(build_tenant_table_query(table_name, "t.*"))
        result = await self.db.execute(query, {"org_id": self.organisation_id})
        for rows in result.mappings().partitions(batch_size):
            yield [dict(row) for row in rows]
