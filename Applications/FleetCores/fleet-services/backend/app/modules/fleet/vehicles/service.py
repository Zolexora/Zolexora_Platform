import datetime
from decimal import Decimal
import uuid
from typing import Optional
from fastapi import HTTPException, status
from sqlalchemy import desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.storage import upload_document_to_r2
from app.core.tenant_quotas import ensure_quota_capacity, quota_snapshot
from app.core.tenant import TenantContext
from app.modules.core.audit.models import AuditLog
from app.modules.crm.vendors.models import Vendor
from app.modules.fleet.vehicles.enums import (
    FuelType,
    VehicleBodyType,
    VehicleOperationalStatus,
    VehicleOwnershipType,
)
from app.modules.fleet.vehicles.models import Vehicle, VehicleTransferRequest
from app.modules.fleet.vehicles.schemas import (
    VehicleBulkCreateItem,
    VehicleBulkEditItem,
    VehicleBulkResult,
    VehicleCreate,
    VehicleResponse,
    VehicleTransferRequestCreate,
    VehicleTransferRequestResponse,
    VehicleTransferReviewRequest,
    VehicleUpdate,
)
from app.modules.operations.access_scope import (
    OperationalScope,
    caller_has_any_permission,
    ensure_operating_unit_access,
    ensure_vehicle_access,
    resolve_operational_scope,
    vehicle_scope_clause,
)
from app.modules.operations.operating_units.models import OperatingUnit, OperatingUnitStatus


async def _ensure_valid_operating_unit(
    org_id: uuid.UUID,
    operating_unit_id: uuid.UUID,
    db: AsyncSession,
) -> OperatingUnit:
    ou = (
        await db.execute(
            select(OperatingUnit).where(
                OperatingUnit.id == operating_unit_id,
                OperatingUnit.organisation_id == org_id,
            )
        )
    ).scalars().first()
    if not ou:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Operating unit not found")
    if ou.status != OperatingUnitStatus.ACTIVE:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Selected operating unit is not active")
    return ou


async def _resolve_vehicle_ou_for_create(
    org_id: uuid.UUID,
    caller_ctx: Optional[object],
    requested_ou_id: Optional[uuid.UUID],
    db: AsyncSession,
) -> Optional[uuid.UUID]:
    resolved_ou_id = requested_ou_id
    if caller_ctx is not None:
        scope = await resolve_operational_scope(caller_ctx, db)
        if scope.is_ou_restricted:
            if not scope.operating_unit_ids:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="You must be assigned to an Operating Unit before registering vehicles.",
                )
            if resolved_ou_id is None:
                if len(scope.operating_unit_ids) == 1:
                    resolved_ou_id = next(iter(scope.operating_unit_ids))
                else:
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail="Select an Operating Unit for this vehicle.",
                    )
            else:
                await ensure_operating_unit_access(scope, resolved_ou_id)
    if resolved_ou_id is not None:
        await _ensure_valid_operating_unit(org_id, resolved_ou_id, db)
    return resolved_ou_id


def _format_ou_hierarchy_label(ou_map: dict[uuid.UUID, OperatingUnit], ou_id: Optional[uuid.UUID]) -> Optional[str]:
    if not ou_id or ou_id not in ou_map:
        return None
    ou = ou_map[ou_id]
    parts = [f"{ou.name} ({ou.code})"] if ou.code else [ou.name]
    seen = {ou.id}
    parent_id = getattr(ou, "parent_operating_unit_id", None)
    while parent_id and parent_id not in seen and parent_id in ou_map:
        seen.add(parent_id)
        parent = ou_map[parent_id]
        parts.insert(0, parent.name)
        parent_id = getattr(parent, "parent_operating_unit_id", None)
    return " / ".join(parts)


async def _load_org_ou_map(org_id: uuid.UUID, db: AsyncSession) -> dict[uuid.UUID, OperatingUnit]:
    ou_res = await db.execute(select(OperatingUnit).where(OperatingUnit.organisation_id == org_id))
    return {ou.id: ou for ou in ou_res.scalars().all()}


async def _hydrate_vehicles(
    vehicles: list[Vehicle],
    db: AsyncSession,
    *,
    scope: Optional[OperationalScope] = None,
) -> list[VehicleResponse]:
    vendor_ids = {v.vendor_id for v in vehicles if v.vendor_id}
    vendor_map: dict[uuid.UUID, Vendor] = {}
    if vendor_ids and vehicles:
        org_id = vehicles[0].organisation_id
        res = await db.execute(
            select(Vendor).where(Vendor.organisation_id == org_id, Vendor.id.in_(vendor_ids))
        )
        vendor_map = {vnd.id: vnd for vnd in res.scalars().all()}

    ou_ids = {v.operating_unit_id for v in vehicles if v.operating_unit_id}
    ou_map: dict[uuid.UUID, OperatingUnit] = {}
    if ou_ids:
        org_id = vehicles[0].organisation_id
        ou_map = await _load_org_ou_map(org_id, db)

    out: list[VehicleResponse] = []
    for v in vehicles:
        resp = VehicleResponse.model_validate(v)
        if v.vendor_id and v.vendor_id in vendor_map:
            vnd = vendor_map[v.vendor_id]
            resp.vendor_code = vnd.vendor_code
            resp.vendor_zolexora_id = vnd.zolexora_id
            resp.vendor_name = vnd.name
            resp.vendor_pan = vnd.pan
        if v.operating_unit_id and v.operating_unit_id in ou_map:
            ou = ou_map[v.operating_unit_id]
            resp.operating_unit_name = ou.name
            resp.operating_unit_code = ou.code
            resp.operating_unit_label = _format_ou_hierarchy_label(ou_map, v.operating_unit_id)
        if scope is not None and scope.is_ou_restricted:
            resp.in_scope = scope.allows_operating_unit(v.operating_unit_id)
        else:
            resp.in_scope = True
        out.append(resp)
    return out


async def _check_unique_fields(
    org_id: uuid.UUID,
    fastag_id: Optional[str],
    gps_device_id: Optional[str],
    db: AsyncSession,
    exclude_vehicle_id: Optional[uuid.UUID] = None,
) -> None:
    """Raise 409 if fastag_id or gps_device_id is already taken (globally non-null)."""
    if fastag_id:
        stmt = select(Vehicle.id, Vehicle.registration_number).where(
            Vehicle.fastag_id == fastag_id,
        )
        if exclude_vehicle_id:
            stmt = stmt.where(Vehicle.id != exclude_vehicle_id)
        row = (await db.execute(stmt)).first()
        if row:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"FASTag ID '{fastag_id}' is already assigned to vehicle {row.registration_number}",
            )
    if gps_device_id:
        stmt = select(Vehicle.id, Vehicle.registration_number).where(
            Vehicle.gps_device_id == gps_device_id,
        )
        if exclude_vehicle_id:
            stmt = stmt.where(Vehicle.id != exclude_vehicle_id)
        row = (await db.execute(stmt)).first()
        if row:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"GPS Device ID '{gps_device_id}' is already assigned to vehicle {row.registration_number}",
            )


async def _resolve_vendor_id(
    org_id: uuid.UUID,
    vendor_id: Optional[uuid.UUID],
    vendor_code: Optional[str],
    vendor_zolexora_id: Optional[str],
    db: AsyncSession,
) -> Optional[uuid.UUID]:
    if vendor_id:
        exists_id = (
            await db.execute(
                select(Vendor.id).where(Vendor.organisation_id == org_id, Vendor.id == vendor_id)
            )
        ).scalar_one_or_none()
        if not exists_id:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Vendor not found in your organisation",
            )
        return exists_id
    if vendor_zolexora_id and vendor_zolexora_id.strip():
        public_id = vendor_zolexora_id.strip().lower() if "@" in vendor_zolexora_id else vendor_zolexora_id.strip().upper()
        vnd = (
            await db.execute(
                select(Vendor.id).where(
                    Vendor.organisation_id == org_id,
                    Vendor.zolexora_id == public_id,
                )
            )
        ).scalar_one_or_none()
        if not vnd:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Zolexora vendor ID '{public_id}' not found")
        return vnd
    if vendor_code and vendor_code.strip():
        code = vendor_code.strip().upper()
        vnd = (
            await db.execute(
                select(Vendor.id).where(
                    Vendor.organisation_id == org_id,
                    Vendor.vendor_code == code,
                )
            )
        ).scalar_one_or_none()
        if not vnd:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Vendor code '{code}' not found in your organisation",
            )
        return vnd
    return None


async def create_vehicle(
    org_id: uuid.UUID,
    actor_id: uuid.UUID,
    req: VehicleCreate,
    db: AsyncSession,
    tenant_ctx: Optional[TenantContext] = None,
    caller_ctx: Optional[object] = None,
) -> VehicleResponse:
    resolved_ou_id = await _resolve_vehicle_ou_for_create(org_id, caller_ctx, req.operating_unit_id, db)
    reg_clean = req.registration_number.strip().upper().replace(" ", "")

    stmt = select(Vehicle).where(
        Vehicle.organisation_id == org_id,
        Vehicle.registration_number == reg_clean,
    )
    res = await db.execute(stmt)
    if res.scalars().first():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Vehicle '{reg_clean}' is already registered in your organisation",
        )

    fastag_clean = req.fastag_id.strip().upper() if req.fastag_id else None
    gps_clean = req.gps_device_id.strip().upper() if req.gps_device_id else None
    await _check_unique_fields(org_id, fastag_clean, gps_clean, db)

    resolved_vendor_id = await _resolve_vendor_id(org_id, req.vendor_id, req.vendor_code, req.vendor_zolexora_id, db)
    if resolved_vendor_id is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Vendor is required")
    ownership = req.ownership_type or (VehicleOwnershipType.ATTACHED if resolved_vendor_id else VehicleOwnershipType.OWNED)
    if resolved_vendor_id and req.ownership_type == VehicleOwnershipType.OWNED:
        ownership = VehicleOwnershipType.ATTACHED

    await ensure_quota_capacity(db, org_id, "vehicles", 1)

    vehicle = Vehicle(
        id=uuid.uuid4(),
        organisation_id=org_id,
        vendor_id=resolved_vendor_id,
        operating_unit_id=resolved_ou_id,
        registration_number=reg_clean,
        vehicle_type=req.vehicle_type or VehicleBodyType.SEDAN,
        ownership_type=ownership,
        make=req.make.strip() if req.make else None,
        model=req.model.strip() if req.model else None,
        year=req.year,
        fuel_type=FuelType(req.fuel_type) if req.fuel_type else FuelType.DIESEL,
        payload_capacity_kg=req.payload_capacity_kg,
        volume_cft=req.volume_cft,
        odometer_km=req.odometer_km or Decimal("0.0"),
        fastag_id=fastag_clean,
        gps_device_id=gps_clean,
        rc_number=req.rc_number.strip().upper() if req.rc_number else None,
        rc_expiry=req.rc_expiry,
        fitness_expiry=req.fitness_expiry,
        permit_expiry=req.permit_expiry,
        insurance_expiry=req.insurance_expiry,
        puc_expiry=req.puc_expiry,
        status=VehicleOperationalStatus.AVAILABLE,
        documents=req.documents or {},
    )
    db.add(vehicle)

    audit = AuditLog(
        id=uuid.uuid4(),
        organisation_id=org_id,
        actor_user_id=actor_id,
        entity_type="vehicles",
        entity_id=vehicle.id,
        action="CREATE",
        metadata_={"registration_number": reg_clean, "status": "AVAILABLE"},
    )
    db.add(audit)

    await db.commit()
    await db.refresh(vehicle)
    return (await _hydrate_vehicles([vehicle], db))[0]


def _match_ou_token(
    raw_token: str,
    ou_by_code: dict[str, OperatingUnit],
    ou_by_name: dict[str, OperatingUnit],
) -> Optional[OperatingUnit]:
    token = raw_token.strip()
    if not token:
        return None
    if token.upper() in ou_by_code:
        return ou_by_code[token.upper()]
    if token.lower() in ou_by_name:
        return ou_by_name[token.lower()]
    if token.endswith(")") and "(" in token:
        inner = token.rsplit("(", 1)[-1][:-1].strip().upper()
        if inner in ou_by_code:
            return ou_by_code[inner]
    if "/" in token:
        last_part = token.rsplit("/", 1)[-1].strip()
        if last_part:
            return _match_ou_token(last_part, ou_by_code, ou_by_name)
    return None


def _is_descendant_or_same_ou(
    candidate: OperatingUnit,
    ancestor_id: uuid.UUID,
    ou_by_id: dict[uuid.UUID, OperatingUnit],
) -> bool:
    cursor: Optional[OperatingUnit] = candidate
    seen: set[uuid.UUID] = set()
    while cursor is not None and cursor.id not in seen:
        if cursor.id == ancestor_id:
            return True
        seen.add(cursor.id)
        cursor = ou_by_id.get(cursor.parent_operating_unit_id) if cursor.parent_operating_unit_id else None
    return False


async def _load_bulk_vehicle_context(
    org_id: uuid.UUID,
    db: AsyncSession,
    items: list[VehicleBulkCreateItem | VehicleBulkEditItem],
) -> dict:
    registrations = {item.registration_number.strip().upper().replace(" ", "") for item in items}
    fastags = {item.fastag_id.strip().upper() for item in items if item.fastag_id and item.fastag_id.strip()}
    gps_ids = {item.gps_device_id.strip().upper() for item in items if item.gps_device_id and item.gps_device_id.strip()}
    vendor_codes = {item.vendor_code.strip().upper() for item in items if item.vendor_code and item.vendor_code.strip()}
    vendor_public_ids = {
        item.vendor_zolexora_id.strip().lower() if "@" in item.vendor_zolexora_id else item.vendor_zolexora_id.strip().upper()
        for item in items
        if item.vendor_zolexora_id and item.vendor_zolexora_id.strip()
    }

    existing_by_reg: dict[str, Vehicle] = {}
    if registrations:
        existing_vehicles = (
            await db.execute(
                select(Vehicle).where(
                    Vehicle.organisation_id == org_id,
                    func.replace(func.upper(Vehicle.registration_number), " ", "").in_(registrations),
                )
            )
        ).scalars().all()
        existing_by_reg = {
            vehicle.registration_number.upper().replace(" ", ""): vehicle
            for vehicle in existing_vehicles
        }

    fastag_owner: dict[str, uuid.UUID] = {}
    if fastags:
        fastag_owner = {
            tag: vid
            for tag, vid in (
                await db.execute(
                    select(func.upper(Vehicle.fastag_id), Vehicle.id).where(
                        Vehicle.fastag_id.is_not(None),
                        func.upper(Vehicle.fastag_id).in_(fastags),
                    )
                )
            ).all()
            if tag
        }

    gps_owner: dict[str, uuid.UUID] = {}
    if gps_ids:
        gps_owner = {
            gps: vid
            for gps, vid in (
                await db.execute(
                    select(func.upper(Vehicle.gps_device_id), Vehicle.id).where(
                        Vehicle.gps_device_id.is_not(None),
                        func.upper(Vehicle.gps_device_id).in_(gps_ids),
                    )
                )
            ).all()
            if gps
        }

    vendor_filters = []
    if vendor_codes:
        vendor_filters.append(func.upper(Vendor.vendor_code).in_(vendor_codes))
    public_email_ids = {value for value in vendor_public_ids if "@" in value}
    public_other_ids = vendor_public_ids - public_email_ids
    if public_email_ids:
        vendor_filters.append(func.lower(Vendor.zolexora_id).in_(public_email_ids))
    if public_other_ids:
        vendor_filters.append(func.upper(Vendor.zolexora_id).in_(public_other_ids))
    vendor_rows = []
    if vendor_filters:
        vendor_rows = (
            await db.execute(
                select(Vendor.vendor_code, Vendor.zolexora_id, Vendor.id).where(
                    Vendor.organisation_id == org_id,
                    or_(*vendor_filters),
                )
            )
        ).all()
    vendor_by_code = {code.upper(): vid for code, _zxid, vid in vendor_rows if code}
    vendor_by_zolexora_id = {
        (zxid.strip().lower() if "@" in zxid else zxid.strip().upper()): vid
        for _code, zxid, vid in vendor_rows
        if zxid
    }

    ou_rows = list(
        (
            await db.execute(
                select(OperatingUnit).where(
                    OperatingUnit.organisation_id == org_id,
                    OperatingUnit.status == OperatingUnitStatus.ACTIVE,
                )
            )
        )
        .scalars()
        .all()
    )
    ou_by_id = {ou.id: ou for ou in ou_rows}
    ou_by_code = {ou.code.strip().upper(): ou for ou in ou_rows if ou.code}
    ou_by_name = {ou.name.strip().lower(): ou for ou in ou_rows if ou.name}

    return {
        "existing_by_reg": existing_by_reg,
        "fastag_owner": fastag_owner,
        "gps_owner": gps_owner,
        "vendor_by_code": vendor_by_code,
        "vendor_by_zolexora_id": vendor_by_zolexora_id,
        "ou_by_id": ou_by_id,
        "ou_by_code": ou_by_code,
        "ou_by_name": ou_by_name,
    }


def _resolve_bulk_ou(
    item: VehicleBulkCreateItem | VehicleBulkEditItem,
    lookup: dict,
    scope: Optional[OperationalScope],
    *,
    require_when_ou_restricted: bool = False,
) -> tuple[bool, Optional[uuid.UUID], Optional[str]]:
    """Returns (specified, operating_unit_id, error_message)."""
    ou_by_id: dict[uuid.UUID, OperatingUnit] = lookup["ou_by_id"]
    ou_by_code: dict[str, OperatingUnit] = lookup["ou_by_code"]
    ou_by_name: dict[str, OperatingUnit] = lookup["ou_by_name"]

    raw_parent = (item.operating_unit_code or "").strip()
    raw_sub = (item.sub_operating_unit_code or "").strip()
    specified = bool(item.operating_unit_id or raw_parent or raw_sub)

    resolved_id: Optional[uuid.UUID] = None
    if specified:
        parent_ou: Optional[OperatingUnit] = None
        if raw_parent:
            parent_ou = _match_ou_token(raw_parent, ou_by_code, ou_by_name)
            if not parent_ou:
                return True, None, f"Operating unit '{raw_parent}' not found or inactive"
        if raw_sub:
            sub_ou = _match_ou_token(raw_sub, ou_by_code, ou_by_name)
            if not sub_ou:
                return True, None, f"Sub operating unit '{raw_sub}' not found or inactive"
            if parent_ou and not _is_descendant_or_same_ou(sub_ou, parent_ou.id, ou_by_id):
                return (
                    True,
                    None,
                    f"Sub operating unit '{raw_sub}' does not belong under '{raw_parent}'",
                )
            resolved_id = sub_ou.id
        elif parent_ou:
            resolved_id = parent_ou.id
        elif item.operating_unit_id is not None:
            if item.operating_unit_id not in ou_by_id:
                return True, None, "Operating unit not found or inactive"
            resolved_id = item.operating_unit_id

        if scope is not None and scope.is_ou_restricted and not scope.allows_operating_unit(resolved_id):
            return True, None, "Operating unit is outside your assigned Operating Unit scope"
        return True, resolved_id, None

    if require_when_ou_restricted and scope is not None and scope.is_ou_restricted:
        if len(scope.operating_unit_ids) == 1:
            return False, next(iter(scope.operating_unit_ids)), None
        return (
            False,
            None,
            "Operating Unit is required because you have access to multiple Operating Units",
        )
    return False, None, None


def _resolve_bulk_vendor(
    item: VehicleBulkCreateItem | VehicleBulkEditItem,
    lookup: dict,
) -> tuple[bool, Optional[uuid.UUID], Optional[str]]:
    if item.vendor_zolexora_id and item.vendor_zolexora_id.strip():
        raw = item.vendor_zolexora_id.strip()
        public_id = raw.lower() if "@" in raw else raw.upper()
        vid = lookup["vendor_by_zolexora_id"].get(public_id)
        if not vid:
            return True, None, f"Zolexora vendor ID '{public_id}' not found"
        return True, vid, None
    if item.vendor_code and item.vendor_code.strip():
        code_clean = item.vendor_code.strip().upper()
        vid = lookup["vendor_by_code"].get(code_clean)
        if not vid:
            return True, None, f"Vendor code '{code_clean}' not found"
        return True, vid, None
    return False, None, None


def _parse_bulk_vehicle_type(
    raw_type: Optional[str],
) -> VehicleBodyType:
    cleaned = raw_type.strip().upper().replace(" ", "_") if raw_type and raw_type.strip() else "SEDAN"
    try:
        return VehicleBodyType(cleaned)
    except ValueError as exc:
        raise ValueError(f"Invalid vehicle_type '{raw_type}'. Choose a supported vehicle type.") from exc


async def bulk_create_vehicles(
    org_id: uuid.UUID,
    actor_id: uuid.UUID,
    items: list[VehicleBulkCreateItem],
    db: AsyncSession,
    tenant_ctx: Optional[TenantContext] = None,
    caller_ctx: Optional[object] = None,
) -> VehicleBulkResult:
    scope = await resolve_operational_scope(caller_ctx, db) if caller_ctx is not None else None
    if scope is not None and scope.is_ou_restricted and not scope.operating_unit_ids:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You must be assigned to an Operating Unit before registering vehicles.",
        )

    lookup = await _load_bulk_vehicle_context(org_id, db, items)
    remaining_vehicles, _vehicle_limit = await quota_snapshot(db, org_id, "vehicles")
    existing_regs = set(lookup["existing_by_reg"].keys())
    fastag_owner: dict[str, uuid.UUID] = lookup["fastag_owner"]
    gps_owner: dict[str, uuid.UUID] = lookup["gps_owner"]

    succeeded = 0
    errors = []
    seen_in_batch: set[str] = set()
    seen_fastags_in_batch: set[str] = set()
    seen_gps_in_batch: set[str] = set()

    for idx, item in enumerate(items):
        row_num = idx + 1
        try:
            reg_clean = item.registration_number.strip().upper().replace(" ", "")
            if not reg_clean or len(reg_clean) < 4:
                errors.append(
                    {"row": row_num, "registration_number": reg_clean, "error": "Invalid registration number"}
                )
                continue

            if reg_clean in existing_regs or reg_clean in seen_in_batch:
                errors.append(
                    {"row": row_num, "registration_number": reg_clean, "error": "Duplicate registration number"}
                )
                continue

            _ou_spec, resolved_ou_id, ou_err = _resolve_bulk_ou(
                item, lookup, scope, require_when_ou_restricted=True
            )
            if ou_err:
                errors.append({"row": row_num, "registration_number": reg_clean, "error": ou_err})
                continue

            _v_spec, vendor_id, vendor_err = _resolve_bulk_vendor(item, lookup)
            if vendor_err:
                errors.append({"row": row_num, "registration_number": reg_clean, "error": vendor_err})
                continue
            if vendor_id is None:
                errors.append({"row": row_num, "registration_number": reg_clean, "error": "Vendor is required"})
                continue

            try:
                vtype = _parse_bulk_vehicle_type(item.vehicle_type)
            except ValueError as exc:
                errors.append({"row": row_num, "registration_number": reg_clean, "error": str(exc)})
                continue

            otype = VehicleOwnershipType.ATTACHED if vendor_id else VehicleOwnershipType.OWNED
            if item.ownership_type and item.ownership_type.strip():
                try:
                    otype = VehicleOwnershipType(item.ownership_type.strip().upper())
                except ValueError:
                    pass

            ftype = FuelType.DIESEL
            if item.fuel_type:
                try:
                    ftype = FuelType(item.fuel_type.strip().upper())
                except ValueError:
                    ftype = FuelType.DIESEL

            fastag_clean = item.fastag_id.strip().upper() if item.fastag_id else None
            gps_clean = item.gps_device_id.strip().upper() if item.gps_device_id else None

            if fastag_clean and (fastag_clean in fastag_owner or fastag_clean in seen_fastags_in_batch):
                errors.append(
                    {
                        "row": row_num,
                        "registration_number": reg_clean,
                        "error": f"FASTag ID '{fastag_clean}' is already assigned to another vehicle",
                    }
                )
                continue
            if gps_clean and (gps_clean in gps_owner or gps_clean in seen_gps_in_batch):
                errors.append(
                    {
                        "row": row_num,
                        "registration_number": reg_clean,
                        "error": f"GPS Device ID '{gps_clean}' is already assigned to another vehicle",
                    }
                )
                continue

            if remaining_vehicles <= 0:
                errors.append({"row": row_num, "registration_number": reg_clean, "error": "Vehicle quota reached"})
                continue

            vehicle = Vehicle(
                id=uuid.uuid4(),
                organisation_id=org_id,
                vendor_id=vendor_id,
                operating_unit_id=resolved_ou_id,
                registration_number=reg_clean,
                vehicle_type=vtype,
                ownership_type=otype,
                make=item.make.strip() if item.make else None,
                model=item.model.strip() if item.model else None,
                year=item.year,
                fuel_type=ftype,
                payload_capacity_kg=item.payload_capacity_kg,
                odometer_km=item.odometer_km or Decimal("0.0"),
                fastag_id=fastag_clean,
                gps_device_id=gps_clean,
                status=VehicleOperationalStatus.AVAILABLE,
                documents={},
            )
            db.add(vehicle)
            seen_in_batch.add(reg_clean)
            if fastag_clean:
                seen_fastags_in_batch.add(fastag_clean)
            if gps_clean:
                seen_gps_in_batch.add(gps_clean)
            succeeded += 1
            remaining_vehicles -= 1
        except Exception as e:
            reg = getattr(item, "registration_number", f"row-{row_num}")
            errors.append({"row": row_num, "registration_number": str(reg), "error": str(e)})

    if succeeded > 0:
        audit = AuditLog(
            id=uuid.uuid4(),
            organisation_id=org_id,
            actor_user_id=actor_id,
            entity_type="vehicles",
            entity_id=None,
            action="BULK_CREATE",
            metadata_={"count": succeeded},
        )
        db.add(audit)
        await db.commit()

    return VehicleBulkResult(
        total=len(items),
        succeeded=succeeded,
        failed=len(errors),
        errors=errors,
    )


async def bulk_update_vehicles(
    org_id: uuid.UUID,
    actor_id: uuid.UUID,
    items: list[VehicleBulkEditItem],
    db: AsyncSession,
    *,
    create_missing: bool = False,
    caller_ctx: Optional[object] = None,
) -> VehicleBulkResult:
    """Bulk-updates existing vehicles matched by registration_number (and optionally creates missing ones)."""
    scope = await resolve_operational_scope(caller_ctx, db) if caller_ctx is not None else None
    if scope is not None and scope.is_ou_restricted and not scope.operating_unit_ids:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You must be assigned to an Operating Unit before editing vehicles.",
        )

    lookup = await _load_bulk_vehicle_context(org_id, db, items)
    remaining_vehicles, _vehicle_limit = await quota_snapshot(db, org_id, "vehicles") if create_missing else (0, 0)
    existing_by_reg: dict[str, Vehicle] = lookup["existing_by_reg"]
    fastag_owner: dict[str, uuid.UUID] = lookup["fastag_owner"]
    gps_owner: dict[str, uuid.UUID] = lookup["gps_owner"]

    succeeded = 0
    errors = []
    seen_in_batch: set[str] = set()
    seen_fastags: dict[str, uuid.UUID] = {}
    seen_gps: dict[str, uuid.UUID] = {}

    for idx, item in enumerate(items):
        row_num = idx + 1
        try:
            reg_clean = item.registration_number.strip().upper().replace(" ", "")
            if not reg_clean or len(reg_clean) < 4:
                errors.append(
                    {"row": row_num, "registration_number": reg_clean, "error": "Invalid registration number"}
                )
                continue
            if reg_clean in seen_in_batch:
                errors.append(
                    {"row": row_num, "registration_number": reg_clean, "error": "Duplicate registration number in CSV"}
                )
                continue

            existing = existing_by_reg.get(reg_clean)
            if existing is None:
                if not create_missing:
                    errors.append(
                        {"row": row_num, "registration_number": reg_clean, "error": f"Vehicle '{reg_clean}' not found"}
                    )
                    continue
                if remaining_vehicles <= 0:
                    errors.append({"row": row_num, "registration_number": reg_clean, "error": "Vehicle quota reached"})
                    continue

                _ou_spec, resolved_ou_id, ou_err = _resolve_bulk_ou(
                    item, lookup, scope, require_when_ou_restricted=True
                )
                if ou_err:
                    errors.append({"row": row_num, "registration_number": reg_clean, "error": ou_err})
                    continue

                _v_spec, vendor_id, vendor_err = _resolve_bulk_vendor(item, lookup)
                if vendor_err:
                    errors.append({"row": row_num, "registration_number": reg_clean, "error": vendor_err})
                    continue
                if vendor_id is None:
                    errors.append({"row": row_num, "registration_number": reg_clean, "error": "Vendor is required to create a vehicle"})
                    continue

                try:
                    vtype = _parse_bulk_vehicle_type(item.vehicle_type)
                except ValueError as exc:
                    errors.append({"row": row_num, "registration_number": reg_clean, "error": str(exc)})
                    continue
                otype = VehicleOwnershipType.ATTACHED if vendor_id else VehicleOwnershipType.OWNED
                if item.ownership_type and item.ownership_type.strip():
                    try:
                        otype = VehicleOwnershipType(item.ownership_type.strip().upper())
                    except ValueError:
                        errors.append(
                            {
                                "row": row_num,
                                "registration_number": reg_clean,
                                "error": f"Invalid ownership_type '{item.ownership_type}'",
                            }
                        )
                        continue
                ftype = FuelType.DIESEL
                if item.fuel_type and item.fuel_type.strip():
                    try:
                        ftype = FuelType(item.fuel_type.strip().upper())
                    except ValueError:
                        errors.append(
                            {
                                "row": row_num,
                                "registration_number": reg_clean,
                                "error": f"Invalid fuel_type '{item.fuel_type}'",
                            }
                        )
                        continue

                new_id = uuid.uuid4()
                fastag_clean = item.fastag_id.strip().upper() if item.fastag_id and item.fastag_id.strip() else None
                gps_clean = item.gps_device_id.strip().upper() if item.gps_device_id and item.gps_device_id.strip() else None
                if fastag_clean and (fastag_clean in fastag_owner or fastag_clean in seen_fastags):
                    errors.append(
                        {
                            "row": row_num,
                            "registration_number": reg_clean,
                            "error": f"FASTag ID '{fastag_clean}' is already assigned to another vehicle",
                        }
                    )
                    continue
                if gps_clean and (gps_clean in gps_owner or gps_clean in seen_gps):
                    errors.append(
                        {
                            "row": row_num,
                            "registration_number": reg_clean,
                            "error": f"GPS Device ID '{gps_clean}' is already assigned to another vehicle",
                        }
                    )
                    continue

                vehicle = Vehicle(
                    id=new_id,
                    organisation_id=org_id,
                    vendor_id=vendor_id,
                    operating_unit_id=resolved_ou_id,
                    registration_number=reg_clean,
                    vehicle_type=vtype,
                    ownership_type=otype,
                    make=item.make.strip() if item.make else None,
                    model=item.model.strip() if item.model else None,
                    year=item.year,
                    fuel_type=ftype,
                    payload_capacity_kg=item.payload_capacity_kg,
                    volume_cft=item.volume_cft,
                    odometer_km=item.odometer_km if item.odometer_km is not None else Decimal("0.0"),
                    fastag_id=fastag_clean,
                    gps_device_id=gps_clean,
                    rc_number=item.rc_number.strip().upper() if item.rc_number and item.rc_number.strip() else None,
                    status=VehicleOperationalStatus.AVAILABLE,
                    documents={},
                )
                db.add(vehicle)
                existing_by_reg[reg_clean] = vehicle
                seen_in_batch.add(reg_clean)
                if fastag_clean:
                    seen_fastags[fastag_clean] = new_id
                if gps_clean:
                    seen_gps[gps_clean] = new_id
                succeeded += 1
                remaining_vehicles -= 1
                continue

            if scope is not None:
                if scope.is_ou_restricted and not scope.allows_operating_unit(existing.operating_unit_id):
                    errors.append(
                        {
                            "row": row_num,
                            "registration_number": reg_clean,
                            "error": "Access denied for vehicle outside your assigned Operating Unit",
                        }
                    )
                    continue
                if scope.vendor_id is not None and existing.vendor_id != scope.vendor_id:
                    errors.append(
                        {
                            "row": row_num,
                            "registration_number": reg_clean,
                            "error": "Access denied for vehicle belonging to another vendor",
                        }
                    )
                    continue

            ou_spec, resolved_ou_id, ou_err = _resolve_bulk_ou(
                item, lookup, scope, require_when_ou_restricted=False
            )
            if ou_err:
                errors.append({"row": row_num, "registration_number": reg_clean, "error": ou_err})
                continue

            v_spec, vendor_id, vendor_err = _resolve_bulk_vendor(item, lookup)
            if vendor_err:
                errors.append({"row": row_num, "registration_number": reg_clean, "error": vendor_err})
                continue

            parsed_status: Optional[VehicleOperationalStatus] = None
            if item.status and item.status.strip():
                try:
                    parsed_status = VehicleOperationalStatus(item.status.strip().upper())
                except ValueError:
                    errors.append(
                        {"row": row_num, "registration_number": reg_clean, "error": f"Invalid status '{item.status}'"}
                    )
                    continue

            parsed_ownership: Optional[VehicleOwnershipType] = None
            if item.ownership_type and item.ownership_type.strip():
                try:
                    parsed_ownership = VehicleOwnershipType(item.ownership_type.strip().upper())
                except ValueError:
                    errors.append(
                        {
                            "row": row_num,
                            "registration_number": reg_clean,
                            "error": f"Invalid ownership_type '{item.ownership_type}'",
                        }
                    )
                    continue

            parsed_fuel: Optional[FuelType] = None
            if item.fuel_type and item.fuel_type.strip():
                try:
                    parsed_fuel = FuelType(item.fuel_type.strip().upper())
                except ValueError:
                    errors.append(
                        {"row": row_num, "registration_number": reg_clean, "error": f"Invalid fuel_type '{item.fuel_type}'"}
                    )
                    continue

            fastag_clean = item.fastag_id.strip().upper() if item.fastag_id and item.fastag_id.strip() else None
            if fastag_clean:
                owner_id = seen_fastags.get(fastag_clean) or fastag_owner.get(fastag_clean)
                if owner_id is not None and owner_id != existing.id:
                    errors.append(
                        {
                            "row": row_num,
                            "registration_number": reg_clean,
                            "error": f"FASTag ID '{fastag_clean}' is already assigned to another vehicle",
                        }
                    )
                    continue

            gps_clean = item.gps_device_id.strip().upper() if item.gps_device_id and item.gps_device_id.strip() else None
            if gps_clean:
                owner_id = seen_gps.get(gps_clean) or gps_owner.get(gps_clean)
                if owner_id is not None and owner_id != existing.id:
                    errors.append(
                        {
                            "row": row_num,
                            "registration_number": reg_clean,
                            "error": f"GPS Device ID '{gps_clean}' is already assigned to another vehicle",
                        }
                    )
                    continue

            has_updates = any(
                [
                    ou_spec,
                    v_spec,
                    parsed_ownership is not None,
                    parsed_status is not None,
                    parsed_fuel is not None,
                    bool(item.vehicle_type and item.vehicle_type.strip()),
                    bool(item.make and item.make.strip()),
                    bool(item.model and item.model.strip()),
                    item.year is not None,
                    item.payload_capacity_kg is not None,
                    item.volume_cft is not None,
                    item.odometer_km is not None,
                    bool(fastag_clean),
                    bool(gps_clean),
                    bool(item.rc_number and item.rc_number.strip()),
                ]
            )
            if not has_updates:
                errors.append(
                    {
                        "row": row_num,
                        "registration_number": reg_clean,
                        "error": "No updatable fields provided (check CSV column headers such as Operating Unit Code / Sub Operating Unit Code)",
                    }
                )
                continue

            if ou_spec:
                existing.operating_unit_id = resolved_ou_id
            if v_spec:
                existing.vendor_id = vendor_id
                if parsed_ownership is None:
                    existing.ownership_type = VehicleOwnershipType.ATTACHED
            if parsed_ownership is not None:
                existing.ownership_type = parsed_ownership
            if item.vehicle_type and item.vehicle_type.strip():
                try:
                    vtype = _parse_bulk_vehicle_type(item.vehicle_type)
                except ValueError as exc:
                    errors.append({"row": row_num, "registration_number": reg_clean, "error": str(exc)})
                    continue
                existing.vehicle_type = vtype
            if item.make and item.make.strip():
                existing.make = item.make.strip()
            if item.model and item.model.strip():
                existing.model = item.model.strip()
            if item.year is not None:
                existing.year = item.year
            if parsed_fuel is not None:
                existing.fuel_type = parsed_fuel
            if item.payload_capacity_kg is not None:
                existing.payload_capacity_kg = item.payload_capacity_kg
            if item.volume_cft is not None:
                existing.volume_cft = item.volume_cft
            if item.odometer_km is not None:
                existing.odometer_km = item.odometer_km
            if fastag_clean:
                existing.fastag_id = fastag_clean
                seen_fastags[fastag_clean] = existing.id
            if gps_clean:
                existing.gps_device_id = gps_clean
                seen_gps[gps_clean] = existing.id
            if item.rc_number and item.rc_number.strip():
                existing.rc_number = item.rc_number.strip().upper()
            if parsed_status is not None:
                existing.status = parsed_status

            seen_in_batch.add(reg_clean)
            succeeded += 1
        except Exception as e:
            reg = getattr(item, "registration_number", f"row-{row_num}")
            errors.append({"row": row_num, "registration_number": str(reg), "error": str(e)})

    if succeeded > 0:
        audit = AuditLog(
            id=uuid.uuid4(),
            organisation_id=org_id,
            actor_user_id=actor_id,
            entity_type="vehicles",
            entity_id=None,
            action="BULK_UPDATE",
            metadata_={"count": succeeded, "create_missing": create_missing},
        )
        db.add(audit)
        await db.commit()

    return VehicleBulkResult(
        total=len(items),
        succeeded=succeeded,
        failed=len(errors),
        errors=errors,
    )


async def list_vehicles(
    org_id: uuid.UUID,
    db: AsyncSession,
    tenant_ctx: Optional[TenantContext] = None,
    status_filter: Optional[VehicleOperationalStatus] = None,
    vehicle_type: Optional[VehicleBodyType] = None,
    ownership_type: Optional[VehicleOwnershipType] = None,
    operating_unit_id: Optional[uuid.UUID] = None,
    search: Optional[str] = None,
    skip: int = 0,
    limit: int = 50,
    caller_ctx: Optional[object] = None,
    include_all_units: bool = False,
) -> list[VehicleResponse]:
    stmt = select(Vehicle).where(Vehicle.organisation_id == org_id)

    scope: Optional[OperationalScope] = None
    if caller_ctx is not None:
        scope = await resolve_operational_scope(caller_ctx, db)
        if include_all_units:
            if scope.is_ou_restricted and not caller_has_any_permission(caller_ctx, "fleet.vehicles.view_all"):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Insufficient permissions: requires 'fleet.vehicles.view_all' to browse vehicles across Operating Units.",
                )
        else:
            scope_clause = vehicle_scope_clause(scope, org_id)
            if scope_clause is not None:
                stmt = stmt.where(scope_clause)
    if operating_unit_id:
        stmt = stmt.where(Vehicle.operating_unit_id == operating_unit_id)
    if status_filter:
        stmt = stmt.where(Vehicle.status == status_filter)
    if vehicle_type:
        stmt = stmt.where(Vehicle.vehicle_type == vehicle_type)
    if ownership_type:
        stmt = stmt.where(Vehicle.ownership_type == ownership_type)
    if search:
        search_term = f"%{search.strip().upper().replace(' ', '')}%"
        stmt = stmt.where(Vehicle.registration_number.ilike(search_term))

    stmt = stmt.order_by(desc(Vehicle.created_at)).offset(skip).limit(limit)
    res = await db.execute(stmt)
    vehicles = list(res.scalars().all())
    return await _hydrate_vehicles(vehicles, db, scope=scope)


async def get_vehicle(
    org_id: uuid.UUID,
    vehicle_id: uuid.UUID,
    db: AsyncSession,
    tenant_ctx: Optional[TenantContext] = None,
    caller_ctx: Optional[object] = None,
) -> VehicleResponse:
    stmt = select(Vehicle).where(
        Vehicle.organisation_id == org_id,
        Vehicle.id == vehicle_id,
    )
    res = await db.execute(stmt)
    vehicle = res.scalars().first()
    if not vehicle:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Vehicle not found",
        )
    if caller_ctx is not None:
        await ensure_vehicle_access(caller_ctx, db, vehicle)
    return (await _hydrate_vehicles([vehicle], db))[0]


async def update_vehicle(
    org_id: uuid.UUID,
    vehicle_id: uuid.UUID,
    actor_id: uuid.UUID,
    req: VehicleUpdate,
    db: AsyncSession,
    tenant_ctx: Optional[TenantContext] = None,
    caller_ctx: Optional[object] = None,
) -> VehicleResponse:
    stmt = select(Vehicle).where(
        Vehicle.organisation_id == org_id,
        Vehicle.id == vehicle_id,
    )
    res = await db.execute(stmt)
    vehicle = res.scalars().first()
    if not vehicle:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Vehicle not found",
        )
    scope = (
        await ensure_vehicle_access(caller_ctx, db, vehicle)
        if caller_ctx is not None
        else None
    )

    update_data = req.model_dump(exclude_unset=True)
    if "vendor_id" in update_data and update_data["vendor_id"] is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Vendor is required")
    if not update_data:
        return (await _hydrate_vehicles([vehicle], db))[0]

    if "operating_unit_id" in update_data:
        new_ou_id = update_data["operating_unit_id"]
        if scope is not None and scope.is_ou_restricted:
            await ensure_operating_unit_access(scope, new_ou_id)
        if new_ou_id is not None:
            await _ensure_valid_operating_unit(org_id, new_ou_id, db)

    if "registration_number" in update_data and update_data["registration_number"]:
        reg_clean = update_data["registration_number"].strip().upper().replace(" ", "")
        chk_stmt = select(Vehicle).where(
            Vehicle.organisation_id == org_id,
            Vehicle.registration_number == reg_clean,
            Vehicle.id != vehicle_id,
        )
        chk_res = await db.execute(chk_stmt)
        if chk_res.scalars().first():
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Vehicle '{reg_clean}' is already registered in your organisation",
            )
        vehicle.registration_number = reg_clean

    # Unique FASTag / GPS check (exclude self)
    new_fastag = update_data.get("fastag_id")
    new_gps = update_data.get("gps_device_id")
    if new_fastag is not None:
        new_fastag = new_fastag.strip().upper() if new_fastag else None
        update_data["fastag_id"] = new_fastag
    if new_gps is not None:
        new_gps = new_gps.strip().upper() if new_gps else None
        update_data["gps_device_id"] = new_gps
    await _check_unique_fields(org_id, new_fastag or None, new_gps or None, db, exclude_vehicle_id=vehicle_id)

    vendor_fields_sent = any(key in update_data for key in ("vendor_id", "vendor_code", "vendor_zolexora_id"))
    req_vendor_id = update_data.get("vendor_id")
    req_vendor_code = update_data.pop("vendor_code", None)
    req_vendor_zid = update_data.pop("vendor_zolexora_id", None)
    if vendor_fields_sent:
        resolved_vendor_id = await _resolve_vendor_id(
            org_id, req_vendor_id, req_vendor_code, req_vendor_zid, db
        )
        if resolved_vendor_id is None:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Vendor is required")
        update_data["vendor_id"] = resolved_vendor_id

    for field, val in update_data.items():
        if field == "registration_number":
            continue
        if hasattr(vehicle, field):
            setattr(vehicle, field, val)

    audit = AuditLog(
        id=uuid.uuid4(),
        organisation_id=org_id,
        actor_user_id=actor_id,
        entity_type="vehicles",
        entity_id=vehicle_id,
        action="UPDATE",
        metadata_={k: str(v) if v is not None else None for k, v in update_data.items()},
    )
    db.add(audit)

    await db.commit()
    await db.refresh(vehicle)
    return (await _hydrate_vehicles([vehicle], db))[0]


async def delete_vehicle(
    org_id: uuid.UUID,
    vehicle_id: uuid.UUID,
    actor_id: uuid.UUID,
    db: AsyncSession,
    tenant_ctx: Optional[TenantContext] = None,
    caller_ctx: Optional[object] = None,
) -> None:
    stmt = select(Vehicle).where(
        Vehicle.organisation_id == org_id,
        Vehicle.id == vehicle_id,
    )
    res = await db.execute(stmt)
    vehicle = res.scalars().first()
    if not vehicle:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Vehicle not found",
        )
    if caller_ctx is not None:
        await ensure_vehicle_access(caller_ctx, db, vehicle)

    vehicle.status = VehicleOperationalStatus.DECOMMISSIONED

    audit = AuditLog(
        id=uuid.uuid4(),
        organisation_id=org_id,
        actor_user_id=actor_id,
        entity_type="vehicles",
        entity_id=vehicle_id,
        action="DELETE",
        metadata_={"status": "DECOMMISSIONED"},
    )
    db.add(audit)
    await db.commit()


async def upload_vehicle_doc(
    org_id: uuid.UUID,
    vehicle_id: uuid.UUID,
    doc_type: str,
    file_name: str,
    file_bytes: bytes,
    content_type: str,
    db: AsyncSession,
    tenant_ctx: Optional[TenantContext] = None,
    caller_ctx: Optional[object] = None,
) -> str:
    stmt = select(Vehicle).where(
        Vehicle.organisation_id == org_id,
        Vehicle.id == vehicle_id,
    )
    res = await db.execute(stmt)
    vehicle = res.scalars().first()
    if not vehicle:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Vehicle not found",
        )
    if caller_ctx is not None:
        await ensure_vehicle_access(caller_ctx, db, vehicle)

    url = await upload_document_to_r2(
        file_bytes=file_bytes,
        file_name=file_name,
        content_type=content_type,
        folder=f"tenants/{org_id}/vehicles/{vehicle_id}",
    )

    docs = dict(vehicle.documents or {})
    docs[doc_type] = url
    vehicle.documents = docs

    await db.commit()
    return url


def _actor_label(caller_ctx: Optional[object]) -> Optional[str]:
    if caller_ctx is None:
        return None
    full_name = getattr(caller_ctx, "full_name", None)
    zid = getattr(caller_ctx, "zolexora_id", None)
    email = getattr(caller_ctx, "email", None)
    if full_name and zid:
        return f"{full_name} ({zid})"
    return full_name or zid or email


def _can_approve_transfer(
    transfer: VehicleTransferRequest,
    scope: Optional[OperationalScope],
    caller_ctx: Optional[object],
) -> bool:
    if transfer.status != "PENDING" or caller_ctx is None:
        return False
    if caller_has_any_permission(caller_ctx, "fleet.vehicles.transfer_approve"):
        return True
    if scope is not None and not scope.is_ou_restricted and not scope.is_persona_scoped:
        return True
    # Supervisor / staff belonging to the vehicle's current (source) Operating Unit can approve outgoing transfers.
    if (
        scope is not None
        and scope.is_ou_restricted
        and transfer.from_operating_unit_id is not None
        and scope.allows_operating_unit(transfer.from_operating_unit_id)
        and caller_has_any_permission(caller_ctx, "fleet.vehicles.transfer_request", "fleet.vehicles.edit")
    ):
        return True
    return False


async def _hydrate_transfer_requests(
    rows: list[VehicleTransferRequest],
    org_id: uuid.UUID,
    db: AsyncSession,
    *,
    scope: Optional[OperationalScope],
    caller_ctx: Optional[object],
) -> list[VehicleTransferRequestResponse]:
    if not rows:
        return []
    veh_ids = {r.vehicle_id for r in rows}
    veh_rows = (
        await db.execute(select(Vehicle).where(Vehicle.organisation_id == org_id, Vehicle.id.in_(veh_ids)))
    ).scalars().all()
    veh_map = {v.id: v for v in veh_rows}
    ou_map = await _load_org_ou_map(org_id, db)
    caller_id = getattr(caller_ctx, "user_id", None) if caller_ctx is not None else None
    is_approver = caller_ctx is not None and caller_has_any_permission(caller_ctx, "fleet.vehicles.transfer_approve")

    out: list[VehicleTransferRequestResponse] = []
    for r in rows:
        resp = VehicleTransferRequestResponse.model_validate(r)
        v = veh_map.get(r.vehicle_id)
        if v:
            resp.vehicle_registration = v.registration_number
            resp.vehicle_type = v.vehicle_type.value if hasattr(v.vehicle_type, "value") else str(v.vehicle_type)
        if r.from_operating_unit_id and r.from_operating_unit_id in ou_map:
            src_ou = ou_map[r.from_operating_unit_id]
            resp.from_operating_unit_name = src_ou.name
            resp.from_operating_unit_code = src_ou.code
            resp.from_operating_unit_label = _format_ou_hierarchy_label(ou_map, r.from_operating_unit_id)
        if r.to_operating_unit_id in ou_map:
            dst_ou = ou_map[r.to_operating_unit_id]
            resp.to_operating_unit_name = dst_ou.name
            resp.to_operating_unit_code = dst_ou.code
            resp.to_operating_unit_label = _format_ou_hierarchy_label(ou_map, r.to_operating_unit_id)
        resp.can_approve = _can_approve_transfer(r, scope, caller_ctx)
        resp.can_cancel = r.status == "PENDING" and (
            is_approver or (caller_id is not None and r.requested_by_user_id == caller_id)
        )
        out.append(resp)
    return out


async def create_transfer_request(
    org_id: uuid.UUID,
    actor_id: Optional[uuid.UUID],
    req: VehicleTransferRequestCreate,
    db: AsyncSession,
    *,
    caller_ctx: Optional[object] = None,
) -> VehicleTransferRequestResponse:
    scope = await resolve_operational_scope(caller_ctx, db) if caller_ctx is not None else None
    if scope is not None and scope.is_ou_restricted:
        if not scope.operating_unit_ids:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You must be assigned to an Operating Unit before requesting a vehicle transfer.",
            )
        await ensure_operating_unit_access(scope, req.to_operating_unit_id)

    vehicle = (
        await db.execute(
            select(Vehicle).where(Vehicle.organisation_id == org_id, Vehicle.id == req.vehicle_id)
        )
    ).scalars().first()
    if not vehicle:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vehicle not found")

    await _ensure_valid_operating_unit(org_id, req.to_operating_unit_id, db)
    if vehicle.operating_unit_id == req.to_operating_unit_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Vehicle is already assigned to the selected Operating Unit.",
        )

    existing_pending = (
        await db.execute(
            select(VehicleTransferRequest).where(
                VehicleTransferRequest.organisation_id == org_id,
                VehicleTransferRequest.vehicle_id == req.vehicle_id,
                VehicleTransferRequest.status == "PENDING",
            )
        )
    ).scalars().first()
    if existing_pending:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A pending transfer request already exists for this vehicle.",
        )

    transfer = VehicleTransferRequest(
        id=uuid.uuid4(),
        organisation_id=org_id,
        vehicle_id=vehicle.id,
        from_operating_unit_id=vehicle.operating_unit_id,
        to_operating_unit_id=req.to_operating_unit_id,
        status="PENDING",
        requested_by_user_id=actor_id,
        requested_by_name=_actor_label(caller_ctx),
        reason=req.reason.strip() if req.reason and req.reason.strip() else None,
    )
    db.add(transfer)
    db.add(
        AuditLog(
            id=uuid.uuid4(),
            organisation_id=org_id,
            actor_user_id=actor_id,
            entity_type="vehicles",
            entity_id=vehicle.id,
            action="UNIT_TRANSFER_REQUESTED",
            metadata_={
                "transfer_request_id": str(transfer.id),
                "from_operating_unit_id": str(vehicle.operating_unit_id) if vehicle.operating_unit_id else None,
                "to_operating_unit_id": str(req.to_operating_unit_id),
            },
        )
    )
    await db.commit()
    await db.refresh(transfer)
    return (await _hydrate_transfer_requests([transfer], org_id, db, scope=scope, caller_ctx=caller_ctx))[0]


async def list_transfer_requests(
    org_id: uuid.UUID,
    db: AsyncSession,
    *,
    status_filter: Optional[str] = None,
    skip: int = 0,
    limit: int = 100,
    caller_ctx: Optional[object] = None,
) -> list[VehicleTransferRequestResponse]:
    scope = await resolve_operational_scope(caller_ctx, db) if caller_ctx is not None else None
    stmt = select(VehicleTransferRequest).where(VehicleTransferRequest.organisation_id == org_id)

    has_global_approve = caller_ctx is not None and caller_has_any_permission(caller_ctx, "fleet.vehicles.transfer_approve")
    if scope is not None and scope.is_ou_restricted and not has_global_approve:
        clauses = []
        if scope.operating_unit_ids:
            clauses.append(VehicleTransferRequest.from_operating_unit_id.in_(scope.operating_unit_ids))
            clauses.append(VehicleTransferRequest.to_operating_unit_id.in_(scope.operating_unit_ids))
        caller_id = getattr(caller_ctx, "user_id", None) if caller_ctx is not None else None
        if caller_id is not None:
            clauses.append(VehicleTransferRequest.requested_by_user_id == caller_id)
        if not clauses:
            return []
        stmt = stmt.where(or_(*clauses))

    if status_filter and status_filter.strip():
        stmt = stmt.where(VehicleTransferRequest.status == status_filter.strip().upper())

    stmt = stmt.order_by(
        desc(VehicleTransferRequest.created_at), desc(VehicleTransferRequest.id)
    ).offset(max(skip, 0)).limit(min(max(limit, 1), 200))
    rows = list((await db.execute(stmt)).scalars().all())
    return await _hydrate_transfer_requests(rows, org_id, db, scope=scope, caller_ctx=caller_ctx)


async def review_transfer_request(
    org_id: uuid.UUID,
    request_id: uuid.UUID,
    actor_id: Optional[uuid.UUID],
    req: VehicleTransferReviewRequest,
    db: AsyncSession,
    *,
    caller_ctx: Optional[object] = None,
) -> VehicleTransferRequestResponse:
    scope = await resolve_operational_scope(caller_ctx, db) if caller_ctx is not None else None
    transfer = (
        await db.execute(
            select(VehicleTransferRequest).where(
                VehicleTransferRequest.organisation_id == org_id,
                VehicleTransferRequest.id == request_id,
            )
        )
    ).scalars().first()
    if not transfer:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transfer request not found")
    if transfer.status != "PENDING":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Transfer request is already {transfer.status}.",
        )
    if not _can_approve_transfer(transfer, scope, caller_ctx):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only a supervisor of the current Operating Unit or a user with 'fleet.vehicles.transfer_approve' can review this transfer.",
        )

    vehicle = (
        await db.execute(
            select(Vehicle).where(Vehicle.organisation_id == org_id, Vehicle.id == transfer.vehicle_id)
        )
    ).scalars().first()
    if not vehicle:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vehicle not found")

    now = datetime.datetime.now(datetime.timezone.utc)
    if req.action == "APPROVE":
        await _ensure_valid_operating_unit(org_id, transfer.to_operating_unit_id, db)
        vehicle.operating_unit_id = transfer.to_operating_unit_id
        transfer.status = "APPROVED"
        audit_action = "UNIT_TRANSFER_APPROVED"
    else:
        transfer.status = "REJECTED"
        audit_action = "UNIT_TRANSFER_REJECTED"

    transfer.reviewed_by_user_id = actor_id
    transfer.reviewed_by_name = _actor_label(caller_ctx)
    transfer.review_note = req.review_note.strip() if req.review_note and req.review_note.strip() else None
    transfer.reviewed_at = now

    db.add(
        AuditLog(
            id=uuid.uuid4(),
            organisation_id=org_id,
            actor_user_id=actor_id,
            entity_type="vehicles",
            entity_id=vehicle.id,
            action=audit_action,
            metadata_={
                "transfer_request_id": str(transfer.id),
                "from_operating_unit_id": str(transfer.from_operating_unit_id) if transfer.from_operating_unit_id else None,
                "to_operating_unit_id": str(transfer.to_operating_unit_id),
                "review_note": transfer.review_note,
            },
        )
    )
    await db.commit()
    await db.refresh(transfer)
    return (await _hydrate_transfer_requests([transfer], org_id, db, scope=scope, caller_ctx=caller_ctx))[0]


async def cancel_transfer_request(
    org_id: uuid.UUID,
    request_id: uuid.UUID,
    actor_id: Optional[uuid.UUID],
    db: AsyncSession,
    *,
    caller_ctx: Optional[object] = None,
) -> VehicleTransferRequestResponse:
    scope = await resolve_operational_scope(caller_ctx, db) if caller_ctx is not None else None
    transfer = (
        await db.execute(
            select(VehicleTransferRequest).where(
                VehicleTransferRequest.organisation_id == org_id,
                VehicleTransferRequest.id == request_id,
            )
        )
    ).scalars().first()
    if not transfer:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transfer request not found")
    if transfer.status != "PENDING":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Transfer request is already {transfer.status}.",
        )
    is_approver = caller_ctx is not None and caller_has_any_permission(caller_ctx, "fleet.vehicles.transfer_approve")
    if not is_approver and transfer.requested_by_user_id != actor_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the requester or a transfer approver can cancel a pending request.",
        )

    transfer.status = "CANCELLED"
    transfer.reviewed_by_user_id = actor_id
    transfer.reviewed_by_name = _actor_label(caller_ctx)
    transfer.reviewed_at = datetime.datetime.now(datetime.timezone.utc)
    await db.commit()
    await db.refresh(transfer)
    return (await _hydrate_transfer_requests([transfer], org_id, db, scope=scope, caller_ctx=caller_ctx))[0]
