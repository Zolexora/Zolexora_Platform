from datetime import date
from typing import List, Optional, Literal
from pydantic import BaseModel, Field

class HotTableMetric(BaseModel):
    connection_id: Optional[str] = None
    schema_name: str
    table_name: str
    row_count_estimate: int
    total_bytes: int
    total_size_pretty: str
    scan_count: int = 0
    inserted_rows: int = 0
    stats_reset_at: Optional[str] = None
    is_pinned: bool = False

class StorageQuotaMetric(BaseModel):
    connection_id: str
    service: str
    project_or_cluster: str
    reference_limit_bytes: int
    used_bytes: int
    used_pretty: str
    usage_percentage: float
    threshold_state: Literal["NORMAL", "WARNING", "CRITICAL", "UNCONFIGURED", "UNREACHABLE"]
    is_configured: bool = False
    infisical_path: Optional[str] = None
    tables: Optional[List[HotTableMetric]] = None

class CapacityTelemetryResponse(BaseModel):
    databases: List[StorageQuotaMetric]
    overall_threshold_alert: bool
    hot_tables: List[HotTableMetric]
    timestamp: str

class ArchivePreviewRequest(BaseModel):
    database: str  # connection id
    target_capacity_percent: float = Field(40.0, ge=1, le=100)

class ArchivePreviewResponse(BaseModel):
    database: str
    current_usage_bytes: int
    target_usage_bytes: int
    estimated_row_equivalent: int
    pinned_tables_not_subtracted: List[str] = Field(default_factory=list)

class ArchiveDateColumnsRequest(BaseModel):
    database: str
    schema_name: str = Field(min_length=1, max_length=63)
    table_name: str = Field(min_length=1, max_length=63)

class ArchiveDateColumn(BaseModel):
    name: str
    data_type: Literal["date", "timestamp", "timestamptz"]

class ArchiveDateColumnsResponse(BaseModel):
    database: str
    schema_name: str
    table_name: str
    columns: List[ArchiveDateColumn]

class DateArchivePreviewRequest(ArchiveDateColumnsRequest):
    date_column: str = Field(min_length=1, max_length=63)
    cutoff_date: date

class DateArchivePreviewResponse(BaseModel):
    database: str
    schema_name: str
    table_name: str
    date_column: str
    cutoff_date: date
    table_bytes: int
    estimated_table_rows: Optional[int] = None
    estimated_date_match_rows: Optional[int] = None
    estimated_archive_candidate_rows: Optional[int] = None
    estimated_archive_candidate_bytes: Optional[int] = None
    is_pinned: bool
    statistics_available: bool

class ArchiveExclusionToggleRequest(BaseModel):
    table_name: str = Field(min_length=3, max_length=257)
    pinned: bool

class ArchiveExclusionsResponse(BaseModel):
    pinned_tables: List[str]

class FleetService(BaseModel):
    id: str
    name: str
    category: Literal["frontend", "backend", "database", "worker", "edge"]
    environment: str
    host: str
    endpoint: str
    status: Literal["operational", "degraded", "critical", "stopped", "unconfigured"]
    latency_ms: Optional[int] = None
    last_checked: str
    details: Optional[str] = None

class FleetResponse(BaseModel):
    services: List[FleetService]
    total_count: int
    operational_count: int
    degraded_count: int
    stopped_count: int
    unconfigured_count: int
    timestamp: str
