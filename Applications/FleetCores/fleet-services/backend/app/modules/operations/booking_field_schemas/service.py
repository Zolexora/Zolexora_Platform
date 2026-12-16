import uuid
from typing import Any, Dict, List, Optional

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import rls_bypass
from app.modules.crm.clients.models import Client
from app.modules.crm.vendors.models import Vendor
from app.modules.identity.organisations.models import Organisation
from app.modules.operations.booking_field_schemas.models import BookingFieldSchema
from app.modules.operations.bookings.services_catalog import OrganisationService
from app.modules.operations.booking_field_schemas.schemas import (
    BookingFieldSchemaUpsert,
    CustomFieldDefinition,
    RateCardFactorField,
    ResolvedBookingFieldSchemaResponse,
    StandardFieldRule,
)

_RULE_PRIORITY: Dict[str, int] = {
    "HIDDEN": 1,
    "OPTIONAL": 2,
    "REQUIRED": 3,
}

PRESET_STANDARD_FIELDS: Dict[str, Dict[str, StandardFieldRule]] = {
    "PASSENGER_STANDARD": {
        "eway_bill_number": "HIDDEN",
        "eway_bill_valid_until": "HIDDEN",
        "escort_required": "OPTIONAL",
        "operational_instructions": "OPTIONAL",
    },
    "CARGO_STANDARD": {
        "escort_required": "HIDDEN",
        "eway_bill_number": "REQUIRED",
        "operational_instructions": "OPTIONAL",
    },
    "CUSTOM": {},
}


def _merge_standard_fields(
    base: Dict[str, str],
    extra: Dict[str, str],
) -> Dict[str, StandardFieldRule]:
    merged: Dict[str, StandardFieldRule] = {}
    for src in (base, extra):
        for field_key, rule in src.items():
            if field_key == "rate_card_version" or rule not in _RULE_PRIORITY:
                continue
            existing = merged.get(field_key)
            if existing is None or _RULE_PRIORITY[rule] > _RULE_PRIORITY[existing]:
                merged[field_key] = rule  # type: ignore[assignment]
    return merged


def _parse_custom_fields(raw_list: Optional[List[Dict[str, Any]]], *, locked: bool) -> List[CustomFieldDefinition]:
    parsed: List[CustomFieldDefinition] = []
    for item in raw_list or []:
        try:
            cf = CustomFieldDefinition.model_validate({**item, "locked": locked})
            parsed.append(cf)
        except ValidationError:
            continue
    return parsed


async def list_schemas(
    db: AsyncSession,
    org_id: uuid.UUID,
    scope: Optional[str] = None,
) -> List[BookingFieldSchema]:
    stmt = select(BookingFieldSchema).where(BookingFieldSchema.organisation_id == org_id)
    if scope:
        stmt = stmt.where(BookingFieldSchema.schema_scope == scope)
    stmt = stmt.order_by(BookingFieldSchema.created_at.desc())
    return list((await db.execute(stmt)).scalars().all())


async def upsert_schema(
    db: AsyncSession,
    org_id: uuid.UUID,
    payload: BookingFieldSchemaUpsert,
) -> BookingFieldSchema:
    partner_id = org_id if payload.schema_scope == "ORG_SELF" else payload.partner_id
    if partner_id is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="partner_id is required")

    if payload.schema_scope == "PARTNER_CLIENT":
        exists = (
            await db.execute(
                select(Client.id).where(Client.id == partner_id, Client.organisation_id == org_id).limit(1)
            )
        ).scalar_one_or_none()
        if exists is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found for partner_id")
    elif payload.schema_scope == "PARTNER_VENDOR":
        exists = (
            await db.execute(
                select(Vendor.id).where(Vendor.id == partner_id, Vendor.organisation_id == org_id).limit(1)
            )
        ).scalar_one_or_none()
        if exists is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vendor not found for partner_id")

    existing = (
        await db.execute(
            select(BookingFieldSchema).where(
                BookingFieldSchema.organisation_id == org_id,
                BookingFieldSchema.schema_scope == payload.schema_scope,
                BookingFieldSchema.partner_id == partner_id,
            )
        )
    ).scalar_one_or_none()

    custom_fields_json = [f.model_dump(exclude={"locked"}) for f in payload.custom_fields]

    if existing:
        existing.schema_name = payload.schema_name
        existing.preset_type = payload.preset_type
        existing.standard_fields = dict(payload.standard_fields)
        existing.custom_fields = custom_fields_json
        existing.is_active = payload.is_active
        row = existing
    else:
        row = BookingFieldSchema(
            organisation_id=org_id,
            schema_scope=payload.schema_scope,
            partner_id=partner_id,
            schema_name=payload.schema_name,
            preset_type=payload.preset_type,
            standard_fields=dict(payload.standard_fields),
            custom_fields=custom_fields_json,
            is_active=payload.is_active,
        )
        db.add(row)

    try:
        await db.flush()
        await db.refresh(row)
        return row
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Schema name '{payload.schema_name}' already exists in this organisation",
        ) from exc


async def delete_schema(db: AsyncSession, org_id: uuid.UUID, schema_id: uuid.UUID) -> None:
    row = (
        await db.execute(
            select(BookingFieldSchema).where(
                BookingFieldSchema.id == schema_id,
                BookingFieldSchema.organisation_id == org_id,
            )
        )
    ).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking field schema not found")
    await db.delete(row)
    await db.flush()


async def resolve_effective_schema(
    db: AsyncSession,
    org_id: uuid.UUID,
    customer_id: Optional[uuid.UUID] = None,
    service_id: Optional[uuid.UUID] = None,
    service_code: Optional[str] = None,
) -> ResolvedBookingFieldSchemaResponse:
    """Resolves the effective booking field schema:
    - If customer_id is None: returns current org's ORG_SELF schema.
    - If customer_id is set: loads SP's PARTNER_CLIENT schema, and if the client is a
      connected Zolexora org (is_zolexora_user = true), merges the client's ORG_SELF
      rules (locked, stricter rule wins) with SP's PARTNER_CLIENT extra fields."""
    if customer_id is None:
        self_schema = (
            await db.execute(
                select(BookingFieldSchema).where(
                    BookingFieldSchema.organisation_id == org_id,
                    BookingFieldSchema.schema_scope == "ORG_SELF",
                    BookingFieldSchema.partner_id == org_id,
                    BookingFieldSchema.is_active.is_(True),
                )
            )
        ).scalar_one_or_none()
        if not self_schema:
            return await _merge_service_fields(
                db, org_id, ResolvedBookingFieldSchemaResponse(),
                service_id=service_id, service_code=service_code,
            )
        resolved = ResolvedBookingFieldSchemaResponse(
            schema_name=self_schema.schema_name,
            client_schema_name=self_schema.schema_name,
            standard_fields=_merge_standard_fields(self_schema.standard_fields or {}, {}),
            custom_fields=_parse_custom_fields(self_schema.custom_fields, locked=False),
        )
        return await _merge_service_fields(db, org_id, resolved, service_id=service_id, service_code=service_code)

    client = (
        await db.execute(
            select(Client).where(Client.id == customer_id, Client.organisation_id == org_id)
        )
    ).scalar_one_or_none()
    if not client:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found")

    sp_schema = (
        await db.execute(
            select(BookingFieldSchema).where(
                BookingFieldSchema.organisation_id == org_id,
                BookingFieldSchema.schema_scope == "PARTNER_CLIENT",
                BookingFieldSchema.partner_id == customer_id,
                BookingFieldSchema.is_active.is_(True),
            )
        )
    ).scalar_one_or_none()

    client_org_schema: Optional[BookingFieldSchema] = None
    is_connected = bool(client.is_zolexora_user and (client.zolexora_org_id or client.client_code))
    if is_connected:
        target_handle = (client.zolexora_org_id or client.client_code or "").strip().lower()
        if target_handle:
            async with rls_bypass(db):
                connected_org_id = (
                    await db.execute(
                        select(Organisation.id).where(Organisation.zolexora_org_id.ilike(target_handle)).limit(1)
                    )
                ).scalar_one_or_none()
                if connected_org_id is not None:
                    client_org_schema = (
                        await db.execute(
                            select(BookingFieldSchema).where(
                                BookingFieldSchema.organisation_id == connected_org_id,
                                BookingFieldSchema.schema_scope == "ORG_SELF",
                                BookingFieldSchema.partner_id == connected_org_id,
                                BookingFieldSchema.is_active.is_(True),
                            )
                        )
                    ).scalar_one_or_none()

    std_merged = _merge_standard_fields(
        client_org_schema.standard_fields if client_org_schema else {},
        sp_schema.standard_fields if sp_schema else {},
    )

    locked_fields = _parse_custom_fields(client_org_schema.custom_fields if client_org_schema else None, locked=True)
    locked_keys = {f.key for f in locked_fields}
    sp_fields = [
        f for f in _parse_custom_fields(sp_schema.custom_fields if sp_schema else None, locked=False)
        if f.key not in locked_keys
    ]

    names = [s.schema_name for s in (client_org_schema, sp_schema) if s is not None]
    resolved = ResolvedBookingFieldSchemaResponse(
        schema_name=" + ".join(names) if names else None,
        client_schema_name=client_org_schema.schema_name if client_org_schema else None,
        sp_schema_name=sp_schema.schema_name if sp_schema else None,
        is_connected_client=is_connected,
        standard_fields=std_merged,
        custom_fields=[*locked_fields, *sp_fields],
    )
    return await _merge_service_fields(
        db,
        org_id,
        resolved,
        customer_id=customer_id,
        service_id=service_id,
        service_code=service_code,
    )


async def _merge_service_fields(
    db: AsyncSession,
    org_id: uuid.UUID,
    resolved: ResolvedBookingFieldSchemaResponse,
    *,
    customer_id: Optional[uuid.UUID] = None,
    service_id: Optional[uuid.UUID] = None,
    service_code: Optional[str] = None,
) -> ResolvedBookingFieldSchemaResponse:
    if service_id is None and not service_code:
        return resolved
    stmt = select(OrganisationService).where(
        OrganisationService.organisation_id == org_id,
        OrganisationService.is_active.is_(True),
    )
    if service_id is not None:
        stmt = stmt.where(OrganisationService.id == service_id)
    else:
        stmt = stmt.where(OrganisationService.code == service_code)
    service = (await db.execute(stmt)).scalar_one_or_none()
    if service is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Service not found")
    if customer_id is not None and service.client_id not in (None, customer_id):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Service does not belong to this client")
    standard_fields = _merge_standard_fields(resolved.standard_fields, service.standard_fields or {})
    fields = list(resolved.custom_fields)
    present_keys = {field.key for field in fields}
    fields.extend(
        field for field in _parse_custom_fields(service.custom_fields, locked=False)
        if field.key not in present_keys
    )
    from app.modules.operations.booking_field_schemas.schemas import TripCompletionFieldDefinition

    resolved.completion_fields = [
        TripCompletionFieldDefinition.model_validate(item)
        for item in (getattr(service, "completion_fields", None) or [])
    ]

    from app.modules.operations.booking_field_schemas.master_sheet import get_master_sheet

    service_category = getattr(service, "service_category", "PASSENGER") or "PASSENGER"
    ms = await get_master_sheet(db, org_id, category=service_category)

    field_map = {field.key: field for field in fields}
    ms_calculated: List[CustomFieldDefinition] = []
    deciding_by_key: Dict[str, RateCardFactorField] = {}
    value_storing_by_key: Dict[str, CustomFieldDefinition] = {}
    handled_custom_keys: set[str] = set()

    for col in ms.columns:
        if col.source == "DATABASE":
            if col.key == "custom_fields":
                continue
            if col.db_type != "JSONB":
                if not col.system_managed and col.rate_card_role == "DECIDING_FACTOR":
                    is_enabled = (
                        standard_fields.get(col.service_field_key, "HIDDEN") in ("OPTIONAL", "REQUIRED")
                        if col.service_configurable and col.service_field_key
                        else True
                    )
                    if is_enabled:
                        deciding_by_key[col.key] = RateCardFactorField(
                            key=col.key,
                            label=col.label,
                            type=col.field_type,
                            source="DATABASE",
                            allowed=col.allowed,
                            not_allowed=col.not_allowed,
                            rate_card_role="DECIDING_FACTOR",
                        )
                continue

            parent_rule = (
                standard_fields.get(col.service_field_key, "HIDDEN")
                if col.service_configurable and col.service_field_key
                else "OPTIONAL"
            )
            parent_enabled = parent_rule in ("OPTIONAL", "REQUIRED")
            for jf in col.json_fields:
                if jf.system_managed or jf.rate_card_role != "DECIDING_FACTOR":
                    continue
                jf_rule = standard_fields.get(jf.path)
                jf_enabled = jf_rule in ("OPTIONAL", "REQUIRED") if jf_rule is not None else parent_enabled
                if jf_enabled:
                    deciding_by_key[jf.path] = RateCardFactorField(
                        key=jf.path,
                        label=jf.label,
                        type=jf.field_type,
                        source="JSONB",
                        allowed=jf.allowed,
                        not_allowed=jf.not_allowed,
                        rate_card_role="DECIDING_FACTOR",
                    )
        else:
            handled_custom_keys.add(col.key)
            if col.rate_card_role == "CALCULATE_VALUE" and col.calculation_formula is not None:
                calc_cf = CustomFieldDefinition(
                    key=col.key,
                    label=col.label,
                    type=col.field_type,
                    required=False,
                    field_mode="OPTIONAL",
                    rate_card_role="CALCULATE_VALUE",
                    calculation_formula=col.calculation_formula,
                    use_in_export=col.use_in_export,
                    allowed=col.allowed,
                    not_allowed=col.not_allowed,
                )
                ms_calculated.append(calc_cf)
                if col.key not in field_map:
                    fields.append(calc_cf)
                    field_map[col.key] = calc_cf
                continue

            svc_field = field_map.get(col.key)
            if svc_field is None:
                continue
            effective_role = col.rate_card_role if col.rate_card_role != "NONE" else svc_field.rate_card_role
            if effective_role == "DECIDING_FACTOR":
                deciding_by_key[col.key] = RateCardFactorField(
                    key=col.key,
                    label=col.label,
                    type=col.field_type,
                    source="CUSTOM",
                    allowed=col.allowed,
                    not_allowed=col.not_allowed,
                    rate_card_role="DECIDING_FACTOR",
                )
            elif (
                (effective_role == "VALUE_STORING" or (effective_role == "NONE" and svc_field.field_mode == "CALCULATED"))
                and col.field_type == "number"
            ):
                value_storing_by_key[col.key] = svc_field.model_copy(
                    update={"field_mode": "CALCULATED", "required": False, "rate_card_role": "VALUE_STORING"}
                )

    for f in fields:
        if f.key in handled_custom_keys or f.key in deciding_by_key or f.key in value_storing_by_key:
            continue
        if f.rate_card_role == "CALCULATE_VALUE":
            continue
        if (f.rate_card_role == "VALUE_STORING" or f.field_mode == "CALCULATED") and f.type == "number":
            value_storing_by_key[f.key] = f.model_copy(
                update={"field_mode": "CALCULATED", "rate_card_role": "VALUE_STORING"}
            )
        elif f.rate_card_role == "DECIDING_FACTOR":
            deciding_by_key[f.key] = RateCardFactorField(
                key=f.key,
                label=f.label,
                type=f.type,
                source="CUSTOM",
                allowed=f.allowed,
                not_allowed=f.not_allowed,
                rate_card_role="DECIDING_FACTOR",
            )

    names = [resolved.schema_name, service.name]
    return resolved.model_copy(update={
        "schema_name": " + ".join(name for name in names if name) or None,
        "standard_fields": standard_fields,
        "custom_fields": fields,
        "deciding_factor_fields": list(deciding_by_key.values()),
        "value_storing_fields": list(value_storing_by_key.values()),
        "calculated_fields": ms_calculated,
    })


def validate_booking_custom_fields(
    resolved: ResolvedBookingFieldSchemaResponse,
    values: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """Enforces required, allowed, and not_allowed rules on custom_fields values."""
    submitted = dict(values or {})
    for field in resolved.custom_fields:
        if field.field_mode == "CALCULATED" or field.rate_card_role in ("VALUE_STORING", "CALCULATE_VALUE"):
            submitted.pop(field.key, None)
            continue
        raw_val = submitted.get(field.key)
        is_empty = raw_val is None or (isinstance(raw_val, str) and not raw_val.strip())
        if field.field_mode == "REQUIRED" and is_empty:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Custom field '{field.label}' ({field.key}) is required",
            )
        if is_empty:
            continue

        str_val = str(raw_val).strip()
        low_val = str_val.lower()
        if field.not_allowed and any(b.lower() == low_val for b in field.not_allowed):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Value '{str_val}' is not allowed for '{field.label}'",
            )
        if field.allowed and not any(a.lower() == low_val for a in field.allowed):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Value '{str_val}' for '{field.label}' must be one of: {', '.join(field.allowed)}",
            )
    return submitted
