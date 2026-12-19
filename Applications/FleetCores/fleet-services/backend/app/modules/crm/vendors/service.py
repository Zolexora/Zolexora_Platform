import secrets
import uuid
from typing import Any, Optional
from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy import desc, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.zolexora import reserve_or_verify_partner_id
from app.modules.core.audit.models import AuditLog
from app.modules.crm.vendors.models import Vendor, VendorStatus, VendorType
from app.modules.crm.clients.models import Client
from app.modules.crm.party_writer import save_party_role
from app.modules.crm.vendors.schemas import (
    VendorAuditHistoryEntry,
    VendorBulkCreateResponse,
    VendorBulkItemError,
    VendorCreate,
    VendorResponse,
    VendorUpdate,
)

_AUDIT_SENSITIVE_FIELDS = {"gstin", "pan", "bank_account_number"}
_AUDIT_VENDOR_FIELDS = (
    "zolexora_id",
    "vendor_code",
    "name",
    "vendor_type",
    "contact_person",
    "email",
    "phone",
    "address",
    "gstin",
    "pan",
    "bank_account_name",
    "bank_account_number",
    "bank_ifsc",
    "bank_name",
    "status",
)


def _audit_value(field: str, value: Any) -> Any:
    if hasattr(value, "value"):
        value = value.value
    if field in _AUDIT_SENSITIVE_FIELDS and value:
        text_value = str(value)
        return f"{'*' * max(len(text_value) - 4, 0)}{text_value[-4:]}"
    return value


def _vendor_audit_values(vendor: Vendor, fields: tuple[str, ...] | list[str] = _AUDIT_VENDOR_FIELDS) -> dict[str, Any]:
    return {field: _audit_value(field, getattr(vendor, field)) for field in fields}


def _generate_vendor_code() -> str:
    return f"VND-{secrets.randbelow(100_000_000):08d}"


def _normalize_public_id(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    value = raw.strip()
    return value.lower() if "@" in value else value.upper()


async def _matching_client_party_id(
    org_id: uuid.UUID, gstin: Optional[str], pan: Optional[str], zolexora_id: Optional[str], db: AsyncSession
) -> Optional[uuid.UUID]:
    identifiers = []
    if gstin:
        identifiers.append(Client.gstin == gstin.strip().upper())
    if pan:
        identifiers.append(Client.pan == pan.strip().upper())
    normalized_id = _normalize_public_id(zolexora_id)
    if normalized_id:
        identifiers.append(Client.zolexora_id == normalized_id)
    if not identifiers:
        return None
    ids = set((await db.execute(select(Client.id).where(
        Client.organisation_id == org_id, or_(*identifiers)
    ))).scalars().all())
    if len(ids) > 1:
        raise HTTPException(status_code=409, detail="Party identity is ambiguous; reconcile matching client records first")
    return next(iter(ids), None)


async def _ensure_unique_zolexora_id(
    org_id: uuid.UUID,
    zolexora_id: Optional[str],
    db: AsyncSession,
    exclude_vendor_id: Optional[uuid.UUID] = None,
) -> None:
    normalized = _normalize_public_id(zolexora_id)
    if not normalized:
        return
    stmt = select(Vendor.id).where(
        Vendor.organisation_id == org_id,
        Vendor.zolexora_id == normalized,
    )
    if exclude_vendor_id is not None:
        stmt = stmt.where(Vendor.id != exclude_vendor_id)
    if (await db.execute(stmt.limit(1))).scalar_one_or_none() is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Zolexora ID '{normalized}' is already linked to a vendor",
        )


async def _ensure_unique_gstin(
    org_id: uuid.UUID,
    gstin: Optional[str],
    db: AsyncSession,
    exclude_vendor_id: Optional[uuid.UUID] = None,
) -> None:
    if not gstin:
        return
    stmt = select(Vendor.id).where(
        Vendor.organisation_id == org_id,
        Vendor.gstin == gstin,
    )
    if exclude_vendor_id is not None:
        stmt = stmt.where(Vendor.id != exclude_vendor_id)
    existing = (await db.execute(stmt.limit(1))).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Vendor with GSTIN / Aadhaar No '{gstin}' already exists",
        )


def _build_vendor_and_audit(
    org_id: uuid.UUID,
    actor_id: uuid.UUID,
    req: VendorCreate,
) -> tuple[Vendor, AuditLog]:
    vendor = Vendor(
        id=uuid.uuid4(),
        organisation_id=org_id,
        zolexora_id=_normalize_public_id(req.zolexora_id),
        vendor_code=_generate_vendor_code(),
        name=req.name.strip(),
        vendor_type=req.vendor_type,
        contact_person=req.contact_person.strip() if req.contact_person else None,
        email=req.email.strip() if req.email else None,
        phone=req.phone.strip() if req.phone else None,
        address=req.address.strip() if req.address else None,
        gstin=req.gstin.strip().upper() if req.gstin else None,
        pan=req.pan.strip().upper() if req.pan else None,
        bank_account_name=req.bank_account_name.strip() if req.bank_account_name else None,
        bank_account_number=req.bank_account_number.strip() if req.bank_account_number else None,
        bank_ifsc=req.bank_ifsc.strip().upper() if req.bank_ifsc else None,
        bank_name=req.bank_name.strip() if req.bank_name else None,
        status=VendorStatus.ACTIVE,
    )
    audit = AuditLog(
        id=uuid.uuid4(),
        organisation_id=org_id,
        actor_user_id=actor_id,
        action="VENDOR_CREATED",
        entity_type="vendor",
        entity_id=vendor.id,
        metadata_={
            "vendor_name": vendor.name,
            "vendor_type": vendor.vendor_type.value,
            "old_values": None,
            "new_values": _vendor_audit_values(vendor),
        },
    )
    return vendor, audit


async def create_vendor(
    org_id: uuid.UUID,
    actor_id: uuid.UUID,
    req: VendorCreate,
    db: AsyncSession,
    auth_token: Optional[str] = None,
) -> VendorResponse:
    await _ensure_unique_gstin(org_id=org_id, gstin=req.gstin, db=db)
    public_id = _normalize_public_id(req.zolexora_id)
    await _ensure_unique_zolexora_id(org_id=org_id, zolexora_id=public_id, db=db)
    reserved = None
    if not public_id:
        reserved = await reserve_or_verify_partner_id(
            kind="vendor",
            is_zolexora_user=False,
            bearer_token=auth_token,
        )
        public_id = _normalize_public_id(reserved)
        await _ensure_unique_zolexora_id(org_id=org_id, zolexora_id=public_id, db=db)

    vendor, audit = _build_vendor_and_audit(org_id=org_id, actor_id=actor_id, req=req)
    if public_id:
        vendor.zolexora_id = public_id
    vendor.id = await _matching_client_party_id(org_id, vendor.gstin, vendor.pan, vendor.zolexora_id, db) or vendor.id
    audit.entity_id = vendor.id
    values = {field: getattr(vendor, field) for field in (
        "name", "contact_person", "email", "phone", "address", "zolexora_id", "vendor_code", "vendor_type",
        "gstin", "pan", "bank_account_name", "bank_account_number", "bank_ifsc", "bank_name", "status", "notes",
    )}
    await save_party_role(db, role="vendor", organisation_id=org_id, party_id=vendor.id, values=values)
    db.add(audit)

    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Vendor with GSTIN / Aadhaar No '{req.gstin}' already exists",
        )
    saved = (await db.execute(select(Vendor).where(Vendor.id == vendor.id, Vendor.organisation_id == org_id))).scalar_one()
    return VendorResponse.model_validate(saved)


async def bulk_create_vendors(
    org_id: uuid.UUID,
    actor_id: uuid.UUID,
    items: list[dict[str, Any]],
    db: AsyncSession,
) -> VendorBulkCreateResponse:
    created_vendors: list[Vendor] = []
    errors: list[VendorBulkItemError] = []
    parsed_rows: list[tuple[int, VendorCreate]] = []

    for idx, raw in enumerate(items, start=1):
        cleaned = {
            k: (v.strip() if isinstance(v, str) else v)
            for k, v in raw.items()
            if not (isinstance(v, str) and v.strip() == "")
        }
        try:
            req = VendorCreate.model_validate(cleaned)
        except ValidationError as exc:
            msg = "; ".join(f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in exc.errors())
            errors.append(
                VendorBulkItemError(
                    row=idx,
                    name=str(cleaned.get("name")) if cleaned.get("name") else None,
                    error=msg,
                )
            )
            continue
        parsed_rows.append((idx, req))

    candidate_gstins = {req.gstin for _, req in parsed_rows if req.gstin}
    existing_gstins: set[str] = set()
    if candidate_gstins:
        res = await db.execute(
            select(Vendor.gstin).where(
                Vendor.organisation_id == org_id,
                Vendor.gstin.in_(candidate_gstins),
            )
        )
        existing_gstins = {g for g in res.scalars().all() if g}

    candidate_pans = {req.pan.strip().upper() for _, req in parsed_rows if req.pan}
    candidate_zids = {_normalize_public_id(req.zolexora_id) for _, req in parsed_rows if req.zolexora_id}
    client_filters = []
    if candidate_gstins:
        client_filters.append(Client.gstin.in_({value.strip().upper() for value in candidate_gstins}))
    if candidate_pans:
        client_filters.append(Client.pan.in_(candidate_pans))
    if candidate_zids:
        client_filters.append(Client.zolexora_id.in_(candidate_zids))
    client_party_matches: dict[tuple[str, str], set[uuid.UUID]] = {}
    if client_filters:
        client_rows = (await db.execute(select(
            Client.id, Client.gstin, Client.pan, Client.zolexora_id
        ).where(Client.organisation_id == org_id, or_(*client_filters)))).all()
        for client_id, gstin, pan, zolexora_id in client_rows:
            for key in (gstin and ("gstin", gstin.strip().upper()), pan and ("pan", pan.strip().upper()),
                        zolexora_id and ("zid", _normalize_public_id(zolexora_id))):
                if key:
                    client_party_matches.setdefault(key, set()).add(client_id)

    seen_gstins: set[str] = set()
    for idx, req in parsed_rows:
        if req.gstin and (req.gstin in existing_gstins or req.gstin in seen_gstins):
            errors.append(
                VendorBulkItemError(
                    row=idx,
                    name=req.name,
                    error=f"Duplicate GSTIN / Aadhaar No '{req.gstin}' already exists",
                )
            )
            continue
        if req.gstin:
            seen_gstins.add(req.gstin)

        vendor, audit = _build_vendor_and_audit(org_id=org_id, actor_id=actor_id, req=req)
        matching_ids: set[uuid.UUID] = set()
        for key in (
            req.gstin and ("gstin", req.gstin.strip().upper()),
            req.pan and ("pan", req.pan.strip().upper()),
            req.zolexora_id and ("zid", _normalize_public_id(req.zolexora_id)),
        ):
            if key:
                matching_ids.update(client_party_matches.get(key, set()))
        if len(matching_ids) > 1:
            errors.append(VendorBulkItemError(row=idx, name=req.name, error="Party identity is ambiguous; reconcile matching client records first"))
            continue
        if matching_ids:
            vendor.id = next(iter(matching_ids))
            audit.entity_id = vendor.id
        values = {field: getattr(vendor, field) for field in (
            "name", "contact_person", "email", "phone", "address", "zolexora_id", "vendor_code", "vendor_type",
            "gstin", "pan", "bank_account_name", "bank_account_number", "bank_ifsc", "bank_name", "status", "notes",
        )}
        await save_party_role(db, role="vendor", organisation_id=org_id, party_id=vendor.id, values=values)
        db.add(audit)
        created_vendors.append(vendor)

    if created_vendors:
        await db.commit()
        created_ids = [vendor.id for vendor in created_vendors]
        refreshed = (
            await db.execute(
                select(Vendor).where(Vendor.organisation_id == org_id, Vendor.id.in_(created_ids))
            )
        ).scalars().all()
        refreshed_by_id = {vendor.id: vendor for vendor in refreshed}
        created_vendors = [refreshed_by_id[vendor_id] for vendor_id in created_ids]

    errors.sort(key=lambda e: e.row)
    return VendorBulkCreateResponse(
        created_count=len(created_vendors),
        failed_count=len(errors),
        created=[VendorResponse.model_validate(v) for v in created_vendors],
        errors=errors,
    )


async def list_vendors(
    org_id: uuid.UUID,
    db: AsyncSession,
    vendor_type: Optional[VendorType] = None,
    status_filter: Optional[VendorStatus] = None,
    search: Optional[str] = None,
    skip: int = 0,
    limit: int = 50,
    scope_clause=None,
) -> list[VendorResponse]:
    stmt = select(Vendor).where(Vendor.organisation_id == org_id)
    if scope_clause is not None:
        stmt = stmt.where(scope_clause)

    if vendor_type:
        stmt = stmt.where(Vendor.vendor_type == vendor_type)

    if status_filter:
        stmt = stmt.where(Vendor.status == status_filter)

    if search:
        pattern = f"%{search.strip()}%"
        stmt = stmt.where(
            Vendor.name.ilike(pattern)
            | Vendor.phone.ilike(pattern)
            | Vendor.gstin.ilike(pattern)
            | Vendor.vendor_code.ilike(pattern)
            | Vendor.zolexora_id.ilike(pattern)
        )

    stmt = stmt.order_by(desc(Vendor.created_at)).offset(skip).limit(limit)
    res = await db.execute(stmt)
    rows = res.scalars().all()
    return [VendorResponse.model_validate(r) for r in rows]


async def get_vendor(
    org_id: uuid.UUID,
    vendor_id: uuid.UUID,
    db: AsyncSession,
) -> VendorResponse:
    stmt = select(Vendor).where(
        Vendor.id == vendor_id,
        Vendor.organisation_id == org_id,
    )
    res = await db.execute(stmt)
    vendor = res.scalars().first()
    if not vendor:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vendor not found")
    return VendorResponse.model_validate(vendor)


async def update_vendor(
    org_id: uuid.UUID,
    vendor_id: uuid.UUID,
    actor_id: uuid.UUID,
    req: VendorUpdate,
    db: AsyncSession,
) -> VendorResponse:
    stmt = select(Vendor).where(
        Vendor.id == vendor_id,
        Vendor.organisation_id == org_id,
    )
    res = await db.execute(stmt)
    vendor = res.scalars().first()
    if not vendor:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vendor not found")

    update_data = req.model_dump(exclude_unset=True)
    if "gstin" in update_data and update_data["gstin"]:
        await _ensure_unique_gstin(
            org_id=org_id,
            gstin=update_data["gstin"],
            db=db,
            exclude_vendor_id=vendor_id,
        )
    if "zolexora_id" in update_data:
        update_data["zolexora_id"] = _normalize_public_id(update_data["zolexora_id"])
        await _ensure_unique_zolexora_id(
            org_id=org_id,
            zolexora_id=update_data["zolexora_id"],
            db=db,
            exclude_vendor_id=vendor_id,
        )
    old_values: dict[str, Any] = {}
    new_values: dict[str, Any] = {}
    changed_values: dict[str, Any] = {}
    for field, val in update_data.items():
        if val is None:
            continue
        if val is not None and isinstance(val, str):
            val = val.strip()
            if field in ("gstin", "pan", "bank_ifsc"):
                val = val.upper()
        old_value = getattr(vendor, field)
        if old_value != val:
            old_values[field] = _audit_value(field, old_value)
            new_values[field] = _audit_value(field, val)
            changed_values[field] = val
            setattr(vendor, field, val)

    if old_values:
        action = "VENDOR_UPDATED"
        if old_values.get("status") == VendorStatus.ACTIVE.value and new_values.get("status") == VendorStatus.INACTIVE.value:
            action = "VENDOR_DEACTIVATED"
        elif old_values.get("status") == VendorStatus.INACTIVE.value and new_values.get("status") == VendorStatus.ACTIVE.value:
            action = "VENDOR_REACTIVATED"
        db.add(AuditLog(
            id=uuid.uuid4(),
            organisation_id=org_id,
            actor_user_id=actor_id,
            action=action,
            entity_type="vendor",
            entity_id=vendor.id,
            metadata_={
                "updated_fields": list(old_values),
                "old_values": old_values,
                "new_values": new_values,
            },
        ))

    if changed_values:
        await save_party_role(db, role="vendor", organisation_id=org_id, party_id=vendor_id, values=changed_values, only=set(changed_values))
    await db.commit()
    saved = (await db.execute(select(Vendor).where(Vendor.id == vendor_id, Vendor.organisation_id == org_id))).scalar_one()
    return VendorResponse.model_validate(saved)


async def delete_vendor(
    org_id: uuid.UUID,
    vendor_id: uuid.UUID,
    actor_id: uuid.UUID,
    db: AsyncSession,
) -> None:
    stmt = select(Vendor).where(
        Vendor.id == vendor_id,
        Vendor.organisation_id == org_id,
    )
    res = await db.execute(stmt)
    vendor = res.scalars().first()
    if not vendor:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vendor not found")

    previous_status = vendor.status
    vendor.status = VendorStatus.INACTIVE
    await save_party_role(db, role="vendor", organisation_id=org_id, party_id=vendor_id, values={"status": vendor.status}, only={"status"})
    audit = AuditLog(
        id=uuid.uuid4(),
        organisation_id=org_id,
        actor_user_id=actor_id,
        action="VENDOR_DEACTIVATED",
        entity_type="vendor",
        entity_id=vendor.id,
        metadata_={
            "vendor_name": vendor.name,
            "old_values": {"status": _audit_value("status", previous_status)},
            "new_values": {"status": VendorStatus.INACTIVE.value},
        },
    )
    db.add(audit)
    await db.commit()


async def list_vendor_audit_history(
    org_id: uuid.UUID,
    vendor_id: uuid.UUID,
    db: AsyncSession,
    skip: int = 0,
    limit: int = 100,
) -> list[VendorAuditHistoryEntry]:
    result = await db.execute(
        select(AuditLog)
        .where(
            AuditLog.organisation_id == org_id,
            AuditLog.entity_type == "vendor",
            AuditLog.entity_id == vendor_id,
        )
        .order_by(desc(AuditLog.created_at), desc(AuditLog.id))
        .offset(skip)
        .limit(limit)
    )
    return [
        VendorAuditHistoryEntry(
            id=entry.id,
            actor_user_id=entry.actor_user_id,
            action=entry.action,
            metadata=entry.metadata_ or {},
            created_at=entry.created_at,
        )
        for entry in result.scalars().all()
    ]
