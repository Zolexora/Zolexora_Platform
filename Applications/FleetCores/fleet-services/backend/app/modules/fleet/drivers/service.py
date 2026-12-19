import uuid
from typing import Any, Optional
from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy import desc, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.storage import upload_image_to_cloudinary, upload_document_to_r2
from app.modules.core.audit.models import AuditLog
from app.modules.crm.vendors.models import Vendor
from app.modules.fleet.drivers.models import Driver, DriverStatus, DriverType
from app.modules.fleet.drivers.schemas import (
    DriverAuditHistoryEntry,
    DriverBulkCreateResponse,
    DriverBulkItemError,
    DriverCreate,
    DriverResponse,
    DriverUpdate,
)


def _generate_driver_code() -> str:
    return f"DRV-{uuid.uuid4().hex[:8].upper()}"


_DRIVER_AUDIT_FIELDS = (
    "driver_code",
    "vendor_id",
    "license_type",
    "license_expiry",
    "driver_type",
    "status",
)
_DRIVER_AUDIT_REDACTED_FIELDS = frozenset(
    {
        "full_name",
        "phone",
        "alternate_phone",
        "email",
        "license_number",
        "badge_number",
        "aadhaar_last4",
        "pan",
        "avatar_url",
        "documents",
        "zolexora_id",
    }
)


def _audit_value(value):
    if value is None:
        return None
    if hasattr(value, "value"):
        return value.value
    if hasattr(value, "isoformat"):
        return value.isoformat()
    if isinstance(value, uuid.UUID):
        return str(value)
    return value


def _driver_audit_snapshot(driver: Driver) -> dict:
    return {field: _audit_value(getattr(driver, field)) for field in _DRIVER_AUDIT_FIELDS}


def _driver_audit_change_metadata(before: dict, driver: Driver) -> dict:
    after = _driver_audit_snapshot(driver)
    old_values = {key: before[key] for key in after if before[key] != after[key]}
    new_values = {key: after[key] for key in old_values}
    redacted_changed = [
        field
        for field in sorted(_DRIVER_AUDIT_REDACTED_FIELDS)
        if _audit_value(getattr(driver, field)) != before.get(f"__{field}")
    ]
    return {
        "updated_fields": sorted([*old_values, *redacted_changed]),
        "old_values": old_values,
        "new_values": new_values,
        "redacted_changed_fields": redacted_changed,
    }


def _driver_audit_before(driver: Driver) -> dict:
    snapshot = _driver_audit_snapshot(driver)
    snapshot.update(
        {
            f"__{field}": _audit_value(getattr(driver, field))
            for field in _DRIVER_AUDIT_REDACTED_FIELDS
        }
    )
    return snapshot


def _driver_audit_create_metadata(driver: Driver, source: str = "single") -> dict:
    present_sensitive_fields = [
        field
        for field in sorted(_DRIVER_AUDIT_REDACTED_FIELDS)
        if getattr(driver, field) not in (None, "", {})
    ]
    return {
        "source": source,
        "initial_state": _driver_audit_snapshot(driver),
        "redacted_fields_present": present_sensitive_fields,
    }


def _normalize_public_id(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    value = raw.strip()
    return value.lower() if "@" in value else value.upper()


async def _hydrate_drivers(drivers: list[Driver], db: AsyncSession) -> list[DriverResponse]:
    vendor_ids = {d.vendor_id for d in drivers if d.vendor_id}
    vendor_map: dict[uuid.UUID, Vendor] = {}
    if vendor_ids and drivers:
        org_id = drivers[0].organisation_id
        res = await db.execute(
            select(Vendor).where(Vendor.organisation_id == org_id, Vendor.id.in_(vendor_ids))
        )
        vendor_map = {v.id: v for v in res.scalars().all()}

    out: list[DriverResponse] = []
    for d in drivers:
        resp = DriverResponse.model_validate(d)
        if d.vendor_id and d.vendor_id in vendor_map:
            vnd = vendor_map[d.vendor_id]
            resp.vendor_code = vnd.vendor_code
            resp.vendor_zolexora_id = vnd.zolexora_id
            resp.vendor_name = vnd.name
            resp.vendor_pan = vnd.pan
        out.append(resp)
    return out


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
        public_id = _normalize_public_id(vendor_zolexora_id)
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


async def _ensure_unique_driver_fields(
    org_id: uuid.UUID,
    phone: Optional[str],
    license_number: Optional[str],
    pan: Optional[str],
    db: AsyncSession,
    exclude_driver_id: Optional[uuid.UUID] = None,
) -> None:
    if phone:
        stmt = select(Driver.id).where(Driver.organisation_id == org_id, Driver.phone == phone)
        if exclude_driver_id is not None:
            stmt = stmt.where(Driver.id != exclude_driver_id)
        if (await db.execute(stmt.limit(1))).scalar_one_or_none() is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Driver with phone '{phone}' already exists",
            )
    if license_number:
        stmt = select(Driver.id).where(Driver.organisation_id == org_id, Driver.license_number == license_number)
        if exclude_driver_id is not None:
            stmt = stmt.where(Driver.id != exclude_driver_id)
        if (await db.execute(stmt.limit(1))).scalar_one_or_none() is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Driver with license number '{license_number}' already exists",
            )
    if pan:
        stmt = select(Driver.id).where(Driver.organisation_id == org_id, Driver.pan == pan)
        if exclude_driver_id is not None:
            stmt = stmt.where(Driver.id != exclude_driver_id)
        if (await db.execute(stmt.limit(1))).scalar_one_or_none() is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Driver with PAN '{pan}' already exists",
            )


async def _ensure_unique_zolexora_id(
    org_id: uuid.UUID,
    zolexora_id: Optional[str],
    db: AsyncSession,
    exclude_driver_id: Optional[uuid.UUID] = None,
) -> None:
    normalized = _normalize_public_id(zolexora_id)
    if not normalized:
        return
    stmt = select(Driver.id).where(Driver.organisation_id == org_id, Driver.zolexora_id == normalized)
    if exclude_driver_id is not None:
        stmt = stmt.where(Driver.id != exclude_driver_id)
    if (await db.execute(stmt.limit(1))).scalar_one_or_none() is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"Zolexora ID '{normalized}' is already linked to a driver")


async def create_driver(
    org_id: uuid.UUID,
    actor_id: uuid.UUID,
    req: DriverCreate,
    db: AsyncSession,
) -> DriverResponse:
    phone_clean = req.phone.strip()
    lic_clean = req.license_number.strip().upper().replace(" ", "") if req.license_number else None
    pan_clean = req.pan.strip().upper() if req.pan else None

    await _ensure_unique_driver_fields(org_id, phone_clean, lic_clean, pan_clean, db)
    await _ensure_unique_zolexora_id(org_id, req.zolexora_id, db)
    resolved_vendor_id = await _resolve_vendor_id(org_id, req.vendor_id, req.vendor_code, req.vendor_zolexora_id, db)

    driver = Driver(
        id=uuid.uuid4(),
        organisation_id=org_id,
        zolexora_id=_normalize_public_id(req.zolexora_id),
        vendor_id=resolved_vendor_id,
        driver_code=_generate_driver_code(),
        full_name=req.full_name.strip(),
        phone=phone_clean,
        alternate_phone=req.alternate_phone.strip() if req.alternate_phone else None,
        email=req.email.strip() if req.email else None,
        license_number=lic_clean,
        license_type=req.license_type.strip().upper(),
        license_expiry=req.license_expiry,
        badge_number=req.badge_number.strip().upper() if req.badge_number else None,
        aadhaar_last4=req.aadhaar_last4,
        pan=pan_clean,
        driver_type=req.driver_type,
        status=DriverStatus.AVAILABLE,
        avatar_url=req.avatar_url,
        documents=req.documents,
    )
    db.add(driver)

    audit = AuditLog(
        id=uuid.uuid4(),
        organisation_id=org_id,
        actor_user_id=actor_id,
        action="DRIVER_CREATED",
        entity_type="driver",
        entity_id=driver.id,
        metadata_=_driver_audit_create_metadata(driver),
    )
    db.add(audit)

    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Driver phone, license number, or PAN already exists",
        )
    await db.refresh(driver)
    return (await _hydrate_drivers([driver], db))[0]


async def bulk_create_drivers(
    org_id: uuid.UUID,
    actor_id: uuid.UUID,
    items: list[dict[str, Any]],
    db: AsyncSession,
) -> DriverBulkCreateResponse:
    created_drivers: list[Driver] = []
    errors: list[DriverBulkItemError] = []
    parsed_rows: list[tuple[int, DriverCreate]] = []

    for idx, raw in enumerate(items, start=1):
        cleaned = {
            k: (v.strip() if isinstance(v, str) else v)
            for k, v in raw.items()
            if not (isinstance(v, str) and v.strip() == "")
        }
        try:
            req = DriverCreate.model_validate(cleaned)
        except ValidationError as exc:
            msg = "; ".join(f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in exc.errors())
            errors.append(
                DriverBulkItemError(
                    row=idx,
                    full_name=str(cleaned.get("full_name")) if cleaned.get("full_name") else None,
                    error=msg,
                )
            )
            continue
        parsed_rows.append((idx, req))

    candidate_phones = {req.phone.strip() for _, req in parsed_rows}
    candidate_licenses = {
        req.license_number.strip().upper().replace(" ", "")
        for _, req in parsed_rows
        if req.license_number
    }
    candidate_pans = {req.pan.strip().upper() for _, req in parsed_rows if req.pan}

    existing_phones = set()
    if candidate_phones:
        existing_phones = set(
            (
                await db.execute(
                    select(Driver.phone).where(
                        Driver.organisation_id == org_id,
                        Driver.phone.in_(candidate_phones),
                    )
                )
            ).scalars().all()
        )
    existing_licenses = set()
    if candidate_licenses:
        existing_licenses = set(
            (
                await db.execute(
                    select(Driver.license_number).where(
                        Driver.organisation_id == org_id,
                        Driver.license_number.in_(candidate_licenses),
                    )
                )
            ).scalars().all()
        )
    existing_pans = set()
    if candidate_pans:
        existing_pans = set(
            (
                await db.execute(
                    select(Driver.pan).where(
                        Driver.organisation_id == org_id,
                        Driver.pan.in_(candidate_pans),
                    )
                )
            ).scalars().all()
        )

    candidate_vendor_ids = {req.vendor_id for _, req in parsed_rows if req.vendor_id}
    candidate_vendor_codes = {
        req.vendor_code.strip().upper()
        for _, req in parsed_rows
        if req.vendor_code and req.vendor_code.strip()
    }
    candidate_vendor_public_ids = {
        _normalize_public_id(req.vendor_zolexora_id)
        for _, req in parsed_rows
        if req.vendor_zolexora_id and req.vendor_zolexora_id.strip()
    }
    vendor_filters = []
    if candidate_vendor_ids:
        vendor_filters.append(Vendor.id.in_(candidate_vendor_ids))
    if candidate_vendor_codes:
        vendor_filters.append(func.upper(Vendor.vendor_code).in_(candidate_vendor_codes))
    public_email_ids = {value for value in candidate_vendor_public_ids if value and "@" in value}
    public_other_ids = {value for value in candidate_vendor_public_ids if value and "@" not in value}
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
        _normalize_public_id(zxid): vid for _code, zxid, vid in vendor_rows if zxid
    }
    valid_vendor_ids = {vendor_id for _code, _zxid, vendor_id in vendor_rows}

    seen_phones: set[str] = set()
    seen_licenses: set[str] = set()
    seen_pans: set[str] = set()

    for idx, req in parsed_rows:
        phone_clean = req.phone.strip()
        lic_clean = req.license_number.strip().upper().replace(" ", "") if req.license_number else None
        pan_clean = req.pan.strip().upper() if req.pan else None

        if phone_clean in existing_phones or phone_clean in seen_phones:
            errors.append(DriverBulkItemError(row=idx, full_name=req.full_name, error=f"Duplicate phone '{phone_clean}'"))
            continue
        if lic_clean and (lic_clean in existing_licenses or lic_clean in seen_licenses):
            errors.append(DriverBulkItemError(row=idx, full_name=req.full_name, error=f"Duplicate license '{lic_clean}'"))
            continue
        if pan_clean and (pan_clean in existing_pans or pan_clean in seen_pans):
            errors.append(DriverBulkItemError(row=idx, full_name=req.full_name, error=f"Duplicate PAN '{pan_clean}'"))
            continue

        vendor_id = req.vendor_id
        if vendor_id and vendor_id not in valid_vendor_ids:
            errors.append(DriverBulkItemError(row=idx, full_name=req.full_name, error="Vendor not found in your organisation"))
            continue
        if not vendor_id and req.vendor_zolexora_id and req.vendor_zolexora_id.strip():
            vendor_id = vendor_by_zolexora_id.get(_normalize_public_id(req.vendor_zolexora_id))
            if not vendor_id:
                errors.append(DriverBulkItemError(row=idx, full_name=req.full_name, error=f"Zolexora vendor ID '{req.vendor_zolexora_id}' not found"))
                continue
        if not vendor_id and req.vendor_code and req.vendor_code.strip():
            code_clean = req.vendor_code.strip().upper()
            vendor_id = vendor_by_code.get(code_clean)
            if not vendor_id:
                errors.append(
                    DriverBulkItemError(row=idx, full_name=req.full_name, error=f"Vendor code '{code_clean}' not found")
                )
                continue

        seen_phones.add(phone_clean)
        if lic_clean:
            seen_licenses.add(lic_clean)
        if pan_clean:
            seen_pans.add(pan_clean)

        driver = Driver(
            id=uuid.uuid4(),
            organisation_id=org_id,
            vendor_id=vendor_id,
            zolexora_id=_normalize_public_id(req.zolexora_id),
            driver_code=_generate_driver_code(),
            full_name=req.full_name.strip(),
            phone=phone_clean,
            alternate_phone=req.alternate_phone.strip() if req.alternate_phone else None,
            email=req.email.strip() if req.email else None,
            license_number=lic_clean,
            license_type=req.license_type.strip().upper(),
            license_expiry=req.license_expiry,
            badge_number=req.badge_number.strip().upper() if req.badge_number else None,
            aadhaar_last4=req.aadhaar_last4,
            pan=pan_clean,
            driver_type=req.driver_type,
            status=DriverStatus.AVAILABLE,
            avatar_url=req.avatar_url,
            documents=req.documents,
        )
        db.add(driver)
        created_drivers.append(driver)

    if created_drivers:
        db.add_all(
            [AuditLog(
                id=uuid.uuid4(),
                organisation_id=org_id,
                actor_user_id=actor_id,
                action="DRIVER_CREATED",
                entity_type="driver",
                entity_id=driver.id,
                metadata_=_driver_audit_create_metadata(driver, source="bulk"),
            ) for driver in created_drivers]
        )
        await db.commit()
        created_ids = [driver.id for driver in created_drivers]
        refreshed = (
            await db.execute(
                select(Driver).where(Driver.organisation_id == org_id, Driver.id.in_(created_ids))
            )
        ).scalars().all()
        refreshed_by_id = {driver.id: driver for driver in refreshed}
        created_drivers = [refreshed_by_id[driver_id] for driver_id in created_ids]

    errors.sort(key=lambda e: e.row)
    hydrated = await _hydrate_drivers(created_drivers, db) if created_drivers else []
    return DriverBulkCreateResponse(
        created_count=len(created_drivers),
        failed_count=len(errors),
        created=hydrated,
        errors=errors,
    )


async def list_drivers(
    org_id: uuid.UUID,
    db: AsyncSession,
    status_filter: Optional[DriverStatus] = None,
    driver_type: Optional[DriverType] = None,
    search: Optional[str] = None,
    skip: int = 0,
    limit: int = 50,
    scope_clause: Any = None,
) -> list[DriverResponse]:
    stmt = select(Driver).where(Driver.organisation_id == org_id)
    if scope_clause is not None:
        stmt = stmt.where(scope_clause)

    if status_filter:
        stmt = stmt.where(Driver.status == status_filter)

    if driver_type:
        stmt = stmt.where(Driver.driver_type == driver_type)

    if search:
        pattern = f"%{search.strip()}%"
        stmt = stmt.where(
            Driver.full_name.ilike(pattern)
            | Driver.driver_code.ilike(pattern)
            | Driver.phone.ilike(pattern)
            | Driver.license_number.ilike(pattern)
            | Driver.pan.ilike(pattern)
            | Driver.zolexora_id.ilike(pattern)
        )

    stmt = stmt.order_by(desc(Driver.created_at)).offset(skip).limit(limit)
    res = await db.execute(stmt)
    rows = list(res.scalars().all())
    return await _hydrate_drivers(rows, db)


async def get_driver(
    org_id: uuid.UUID,
    driver_id: uuid.UUID,
    db: AsyncSession,
) -> DriverResponse:
    stmt = select(Driver).where(
        Driver.id == driver_id,
        Driver.organisation_id == org_id,
    )
    res = await db.execute(stmt)
    driver = res.scalars().first()
    if not driver:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Driver not found")
    return (await _hydrate_drivers([driver], db))[0]


async def list_driver_audit_history(
    org_id: uuid.UUID,
    driver_id: uuid.UUID,
    db: AsyncSession,
    skip: int = 0,
    limit: int = 100,
) -> list[DriverAuditHistoryEntry]:
    result = await db.execute(
        select(AuditLog)
        .where(
            AuditLog.organisation_id == org_id,
            AuditLog.entity_type == "driver",
            AuditLog.entity_id == driver_id,
        )
        .order_by(desc(AuditLog.created_at), desc(AuditLog.id))
        .offset(skip)
        .limit(limit)
    )
    return [
        DriverAuditHistoryEntry(
            id=entry.id,
            actor_user_id=entry.actor_user_id,
            action=entry.action,
            metadata=entry.metadata_ or {},
            created_at=entry.created_at,
        )
        for entry in result.scalars().all()
    ]


async def update_driver(
    org_id: uuid.UUID,
    driver_id: uuid.UUID,
    actor_id: uuid.UUID,
    req: DriverUpdate,
    db: AsyncSession,
) -> DriverResponse:
    stmt = select(Driver).where(
        Driver.id == driver_id,
        Driver.organisation_id == org_id,
    )
    res = await db.execute(stmt)
    driver = res.scalars().first()
    if not driver:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Driver not found")

    audit_before = _driver_audit_before(driver)
    update_data = req.model_dump(exclude_unset=True)
    if "vendor_zolexora_id" in update_data:
        public_id = update_data.pop("vendor_zolexora_id")
        if public_id and str(public_id).strip():
            driver.vendor_id = await _resolve_vendor_id(org_id, None, None, str(public_id), db)
        elif "vendor_id" not in update_data and "vendor_code" not in update_data:
            driver.vendor_id = None
    if "vendor_code" in update_data:
        vcode = update_data.pop("vendor_code")
        if vcode and str(vcode).strip():
            driver.vendor_id = await _resolve_vendor_id(org_id, None, str(vcode), None, db)
        elif "vendor_id" not in update_data:
            driver.vendor_id = None

    if update_data.get("vendor_id") is not None:
        update_data["vendor_id"] = await _resolve_vendor_id(org_id, update_data["vendor_id"], None, None, db)

    if "zolexora_id" in update_data:
        update_data["zolexora_id"] = _normalize_public_id(update_data["zolexora_id"])

    phone_chk = update_data["phone"].strip() if update_data.get("phone") else None
    lic_chk = update_data["license_number"].strip().upper().replace(" ", "") if update_data.get("license_number") else None
    pan_chk = update_data["pan"].strip().upper() if update_data.get("pan") else None
    await _ensure_unique_driver_fields(org_id, phone_chk, lic_chk, pan_chk, db, exclude_driver_id=driver_id)
    await _ensure_unique_zolexora_id(org_id, update_data.get("zolexora_id"), db, exclude_driver_id=driver_id)

    for field, val in update_data.items():
        if val is not None and isinstance(val, str):
            val = val.strip()
            if field in ("license_number", "license_type", "badge_number", "pan"):
                val = val.upper()
            if field == "license_number":
                val = val.replace(" ", "")
        setattr(driver, field, val)

    audit_metadata = _driver_audit_change_metadata(audit_before, driver)
    if audit_metadata["updated_fields"]:
        db.add(AuditLog(
            id=uuid.uuid4(),
            organisation_id=org_id,
            actor_user_id=actor_id,
            action="DRIVER_UPDATED",
            entity_type="driver",
            entity_id=driver.id,
            metadata_=audit_metadata,
        ))

    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Driver phone, license number, or PAN already exists",
        )
    await db.refresh(driver)
    return (await _hydrate_drivers([driver], db))[0]


async def delete_driver(
    org_id: uuid.UUID,
    driver_id: uuid.UUID,
    actor_id: uuid.UUID,
    db: AsyncSession,
) -> None:
    stmt = select(Driver).where(
        Driver.id == driver_id,
        Driver.organisation_id == org_id,
    )
    res = await db.execute(stmt)
    driver = res.scalars().first()
    if not driver:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Driver not found")

    previous_status = driver.status
    driver.status = DriverStatus.INACTIVE
    audit = AuditLog(
        id=uuid.uuid4(),
        organisation_id=org_id,
        actor_user_id=actor_id,
        action="DRIVER_DEACTIVATED",
        entity_type="driver",
        entity_id=driver.id,
        metadata_={
            "old_values": {"status": previous_status.value},
            "new_values": {"status": DriverStatus.INACTIVE.value},
            "updated_fields": ["status"],
        },
    )
    db.add(audit)
    await db.commit()


async def upload_driver_avatar(
    org_id: uuid.UUID,
    driver_id: uuid.UUID,
    actor_id: uuid.UUID,
    file_bytes: bytes,
    db: AsyncSession,
) -> str:
    stmt = select(Driver).where(Driver.id == driver_id, Driver.organisation_id == org_id)
    res = await db.execute(stmt)
    driver = res.scalars().first()
    if not driver:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Driver not found")

    url = await upload_image_to_cloudinary(file_bytes, folder=f"zolexora/{org_id}/drivers")
    driver.avatar_url = url
    db.add(AuditLog(
        id=uuid.uuid4(), organisation_id=org_id, actor_user_id=actor_id,
        action="DRIVER_AVATAR_UPDATED", entity_type="driver", entity_id=driver.id,
        metadata_={"updated_fields": ["avatar_url"], "redacted_changed_fields": ["avatar_url"]},
    ))
    await db.commit()
    return url


async def upload_driver_doc(
    org_id: uuid.UUID,
    driver_id: uuid.UUID,
    actor_id: uuid.UUID,
    doc_type: str,
    file_name: str,
    file_bytes: bytes,
    content_type: str,
    db: AsyncSession,
) -> str:
    stmt = select(Driver).where(Driver.id == driver_id, Driver.organisation_id == org_id)
    res = await db.execute(stmt)
    driver = res.scalars().first()
    if not driver:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Driver not found")

    url = await upload_document_to_r2(
        file_bytes=file_bytes,
        file_name=file_name,
        content_type=content_type,
        folder=f"tenants/{org_id}/drivers/{driver_id}",
    )
    docs = dict(driver.documents)
    docs[doc_type] = url
    driver.documents = docs
    db.add(AuditLog(
        id=uuid.uuid4(), organisation_id=org_id, actor_user_id=actor_id,
        action="DRIVER_DOCUMENT_UPLOADED", entity_type="driver", entity_id=driver.id,
        metadata_={
            "updated_fields": ["documents"],
            "redacted_changed_fields": ["documents"],
            "document_type": doc_type.strip()[:64],
        },
    ))
    await db.commit()
    return url
