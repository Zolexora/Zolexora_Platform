from fastapi import APIRouter, Depends, HTTPException, Response
from ..connections import get_connection
from ..schemas.archive import ArchiveTarget, ArchiveTargetInput, ArchiveTargetProbe
from ..schemas.telemetry import (
    ArchiveDateColumnsRequest, ArchiveDateColumnsResponse, ArchiveExclusionToggleRequest,
    ArchiveExclusionsResponse, ArchivePreviewRequest, ArchivePreviewResponse,
    CapacityTelemetryResponse, DateArchivePreviewRequest, DateArchivePreviewResponse, FleetResponse,
)
from ..services import archive_targets, telemetry
from ..rbac import TELEMETRY_MANAGE, TELEMETRY_READ, require_permission

router = APIRouter(prefix="/api/telemetry", tags=["Telemetry"])


@router.get("/archive/targets", response_model=list[ArchiveTarget], dependencies=[Depends(require_permission(TELEMETRY_READ))])
async def list_archive_targets() -> list[ArchiveTarget]:
    return await archive_targets.list_targets()


@router.post("/archive/targets/test", response_model=ArchiveTargetProbe, dependencies=[Depends(require_permission(TELEMETRY_MANAGE))])
async def test_archive_target(request: ArchiveTargetInput) -> ArchiveTargetProbe:
    try:
        return await archive_targets.probe_target(request.key_ref.strip().strip("/"))
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None


@router.post("/archive/targets", response_model=ArchiveTarget, status_code=201, dependencies=[Depends(require_permission(TELEMETRY_MANAGE))])
async def create_archive_target(request: ArchiveTargetInput) -> ArchiveTarget:
    key_ref = request.key_ref.strip().strip("/")
    try:
        return await archive_targets.save_target(request.model_copy(update={"key_ref": key_ref}))
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None


@router.delete("/archive/targets/{target_id}", status_code=204, dependencies=[Depends(require_permission(TELEMETRY_MANAGE))])
async def remove_archive_target(target_id: str) -> Response:
    if not await archive_targets.delete_target(target_id):
        raise HTTPException(404, "Archive destination not found")
    return Response(status_code=204)


@router.get("/fleet", response_model=FleetResponse, dependencies=[Depends(require_permission(TELEMETRY_READ))])
async def get_fleet_telemetry() -> FleetResponse:
    """Admincore, platform application entrypoints, and configured provider connections."""
    return await telemetry.fleet()


@router.get("/capacity", response_model=CapacityTelemetryResponse, dependencies=[Depends(require_permission(TELEMETRY_READ))])
async def get_capacity() -> CapacityTelemetryResponse:
    """Storage used vs reference limits for database connections, plus the largest tables."""
    return await telemetry.capacity()


@router.post("/archive/preview", response_model=ArchivePreviewResponse, dependencies=[Depends(require_permission(TELEMETRY_READ))])
async def preview_archive(request: ArchivePreviewRequest) -> ArchivePreviewResponse:
    conn = await get_connection(request.database)
    if conn is None or conn.provider not in ("supabase", "mongodb"):
        raise HTTPException(422, f"'{request.database}' is not a database connection.")
    try:
        return await telemetry.archive_preview(conn, request.target_capacity_percent)
    except ConnectionError:
        raise HTTPException(503, "Database size is unavailable for this estimate.") from None


@router.post("/archive/date-columns", response_model=ArchiveDateColumnsResponse, dependencies=[Depends(require_permission(TELEMETRY_READ))])
async def list_archive_date_columns(request: ArchiveDateColumnsRequest) -> ArchiveDateColumnsResponse:
    conn = await get_connection(request.database)
    if conn is None or conn.provider != "supabase":
        raise HTTPException(422, "Date-based estimates require a PostgreSQL database connection.")
    try:
        return await telemetry.archive_date_columns(conn, request.schema_name, request.table_name)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    except ConnectionError:
        raise HTTPException(503, "Date columns are unavailable for this table.") from None


@router.post("/archive/date-preview", response_model=DateArchivePreviewResponse, dependencies=[Depends(require_permission(TELEMETRY_READ))])
async def preview_archive_by_date(request: DateArchivePreviewRequest) -> DateArchivePreviewResponse:
    conn = await get_connection(request.database)
    if conn is None or conn.provider != "supabase":
        raise HTTPException(422, "Date-based estimates require a PostgreSQL database connection.")
    try:
        return await telemetry.archive_date_preview(
            conn, request.schema_name, request.table_name, request.date_column, request.cutoff_date,
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    except ConnectionError:
        raise HTTPException(503, "Date-based estimate is unavailable for this table.") from None


@router.get("/archive/exclusions", response_model=ArchiveExclusionsResponse, dependencies=[Depends(require_permission(TELEMETRY_READ))])
def list_archive_exclusions() -> ArchiveExclusionsResponse:
    return ArchiveExclusionsResponse(pinned_tables=telemetry.get_pinned_tables())


@router.post("/archive/exclusions/toggle", response_model=ArchiveExclusionsResponse, dependencies=[Depends(require_permission(TELEMETRY_MANAGE))])
def toggle_archive_exclusion(request: ArchiveExclusionToggleRequest) -> ArchiveExclusionsResponse:
    return ArchiveExclusionsResponse(pinned_tables=telemetry.toggle_table_pin(request.table_name, request.pinned))
