import datetime
import csv
import io
import json
import uuid
from decimal import Decimal
from typing import Any, List, Literal, Optional
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status
from pydantic import BaseModel, Field, ValidationError, field_validator, model_validator
from sqlalchemy import or_, select
from sqlalchemy.orm import selectinload

from app.auth.dependencies import OrgContext, require_org_any_permission, require_org_permission
from app.core.audit import record_audit
from app.core.time_engine import normalize_utc, resolve_window
from app.modules.crm.clients.models import Client, Party
from app.modules.crm.vendors.models import Vendor
from app.modules.finance.billing.enums import BillingStatus, RateRuleType
from app.modules.finance.billing.models import BillingRecord, FinancialSnapshot, RateCard, RateCardRule, RateCardVersion
from app.modules.operations.bookings.models import Booking
from app.modules.finance.billing.engine import FinancialEngine
from app.modules.operations.access_scope import (
    billing_record_scope_clause,
    ensure_operating_unit_access,
    ensure_rate_card_access,
    rate_card_scope_clause,
    resolve_operational_scope,
)
from app.modules.operations.bookings.services_catalog import OrganisationService
from app.modules.operations.booking_field_schemas.service import resolve_effective_schema
from app.modules.operations.duties.models import Duty

router = APIRouter(tags=["Billing"], prefix="/api/v1")

RULE_FIELDS = ("rule_type", "name", "base_amount", "quantity_included", "rate_per_unit",
               "is_percentage", "percentage_value", "sequence", "application_mode", "conflict_group", "priority", "conditions")


def _rule_dict(rule: RateCardRule) -> dict:
    d = {f: getattr(rule, f) for f in RULE_FIELDS}
    d.update(id=rule.id, rate_card_version_id=rule.rate_card_version_id,
             side=rule.side, vendor_id=rule.vendor_id,
             billing_model=rule.billing_model,
             rate=rule.rate_per_unit, parameter=rule.name)  # aliases used by older clients
    return d


async def _versions(ctx: OrgContext, rate_card_id: uuid.UUID) -> list[RateCardVersion]:
    res = await ctx.db.execute(
        select(RateCardVersion).where(RateCardVersion.rate_card_id == rate_card_id).order_by(RateCardVersion.version_number.desc())
    )
    return list(res.scalars().all())


async def _rules(ctx: OrgContext, version_id: uuid.UUID) -> list[RateCardRule]:
    res = await ctx.db.execute(
        select(RateCardRule).where(RateCardRule.rate_card_version_id == version_id).order_by(RateCardRule.sequence)
    )
    return list(res.scalars().all())


async def _validate_custom_field_conditions(
    ctx: OrgContext,
    *,
    customer_id: uuid.UUID,
    service_code: str,
    rules: list["RuleIn"],
) -> None:
    resolved = await resolve_effective_schema(
        ctx.db,
        ctx.organisation_id,
        customer_id=customer_id,
        service_code=service_code,
    )
    fields = {field.key: field for field in resolved.custom_fields}
    value_storing_map = {
        field.key: field
        for field in (resolved.value_storing_fields or [])
    }
    for field in resolved.custom_fields:
        if field.field_mode == "CALCULATED" or getattr(field, "rate_card_role", "NONE") == "VALUE_STORING":
            value_storing_map.setdefault(field.key, field)
    deciding_map = {
        field.key: field
        for field in (resolved.deciding_factor_fields or [])
    }
    for field in resolved.custom_fields:
        if (
            field.key not in value_storing_map
            and field.field_mode != "CALCULATED"
            and getattr(field, "rate_card_role", "NONE") != "CALCULATE_VALUE"
        ):
            deciding_map.setdefault(field.key, field)

    for rule in rules:
        conditions = rule.conditions if isinstance(rule.conditions, dict) else {}
        selected = conditions.get("custom_fields")
        output_field_key = conditions.get("output_field_key")
        if output_field_key:
            if output_field_key not in value_storing_map:
                if output_field_key not in fields:
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail=f"Ratecard value storing column '{output_field_key}' is not available for this service",
                    )
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Ratecard value storing column '{fields[output_field_key].label}' must be marked as Ratecard Value Storing (number) in Master Sheet",
                )
            if isinstance(selected, dict) and output_field_key in selected:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="A Ratecard Value Storing column cannot also be a rate-deciding condition",
                )
        if not selected:
            continue
        unknown = set(selected) - set(deciding_map)
        if unknown:
            bad_calc = [k for k in unknown if k in value_storing_map or (k in fields and getattr(fields[k], "rate_card_role", "NONE") == "CALCULATE_VALUE")]
            if bad_calc:
                label = fields[bad_calc[0]].label if bad_calc[0] in fields else bad_calc[0]
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Calculated field '{label}' cannot decide a rate",
                )
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"Unknown pricing deciding factor field(s): {', '.join(sorted(unknown))}",
            )
        for field_key, expected in selected.items():
            factor = deciding_map[field_key]
            allowed = factor.allowed
            values = expected if isinstance(expected, list) else [expected]
            if allowed and any(str(value).casefold() not in {item.casefold() for item in allowed} for value in values):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"Rate condition for '{factor.label}' must use one of: {', '.join(allowed)}",
                )


def _validate_unique_rule_combinations(groups: list[tuple[str, list["RuleIn"]]]) -> None:
    """A pricing side may have one rule per calculated column and booking-column combination."""
    for group_name, rules in groups:
        seen: dict[str, int] = {}
        for index, rule in enumerate(rules, start=1):
            conditions = rule.conditions if isinstance(rule.conditions, dict) else {}
            custom_fields = conditions.get("custom_fields", {})
            output_field_key = conditions.get("output_field_key") if isinstance(conditions.get("output_field_key"), str) else ""
            key = json.dumps(
                {
                    "output_field_key": output_field_key,
                    "custom_fields": custom_fields if isinstance(custom_fields, dict) else {},
                },
                sort_keys=True,
                separators=(",", ":"),
            )
            previous = seen.get(key)
            if previous:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=(
                        f"{group_name} rules {previous} and {index} use the same "
                        "calculated column and rate-deciding booking-column combination"
                    ),
                )
            seen[key] = index


def _validate_output_field_schedule_ownership(groups: list[tuple[str, list["RuleIn"]]]) -> None:
    """Keep calculated booking fields owned by one financial schedule.

    Rules in the same schedule may contribute to one calculated total. Reusing
    that field in the client schedule and a vendor schedule (or two vendor
    schedules) would make the later calculation overwrite the former value on
    the booking.
    """
    owners: dict[str, str] = {}
    for schedule_name, rules in groups:
        for rule in rules:
            conditions = rule.conditions if isinstance(rule.conditions, dict) else {}
            field_key = conditions.get("output_field_key")
            if not isinstance(field_key, str) or not field_key:
                continue
            owner = owners.get(field_key)
            if owner and owner != schedule_name:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=(
                        f"Calculated amount column '{field_key}' is already used by {owner}. "
                        "Use a separate calculated field for each client or vendor schedule."
                    ),
                )
            owners[field_key] = schedule_name


async def _cards_response(
    ctx: OrgContext,
    card_rows: list[tuple[RateCard, Optional[str]]],
    *,
    effective_versions_only: bool = False,
) -> list[dict]:
    if not card_rows:
        return []
    booking_types = {card.booking_type for card, _ in card_rows}
    card_ids = [card.id for card, _ in card_rows]

    svc_rows = (await ctx.db.execute(
        select(OrganisationService).where(
            OrganisationService.organisation_id == ctx.organisation_id,
            OrganisationService.code.in_(booking_types),
        )
    )).scalars().all()
    service_by_code = {s.code: s for s in svc_rows}

    version_query = select(RateCardVersion).where(RateCardVersion.rate_card_id.in_(card_ids))
    if effective_versions_only:
        now = datetime.datetime.now(datetime.timezone.utc)
        version_query = version_query.where(
            RateCardVersion.effective_from <= now,
            or_(RateCardVersion.effective_to.is_(None), RateCardVersion.effective_to > now),
        )
    ver_rows = (await ctx.db.execute(
        version_query.order_by(RateCardVersion.version_number.desc())
    )).scalars().all()
    versions_by_card: dict[uuid.UUID, list[RateCardVersion]] = {}
    for v in ver_rows:
        versions_by_card.setdefault(v.rate_card_id, []).append(v)

    version_ids = [v.id for v in ver_rows]
    rules_by_version: dict[uuid.UUID, list[RateCardRule]] = {}
    vendor_ids: set[uuid.UUID] = set()
    if version_ids:
        rule_rows = (await ctx.db.execute(
            select(RateCardRule)
            .where(RateCardRule.rate_card_version_id.in_(version_ids))
            .order_by(RateCardRule.sequence)
        )).scalars().all()
        for r in rule_rows:
            rules_by_version.setdefault(r.rate_card_version_id, []).append(r)
            if r.vendor_id:
                vendor_ids.add(r.vendor_id)

    vendor_names: dict[uuid.UUID, str] = {}
    if vendor_ids:
        v_rows = await ctx.db.execute(
            select(Party.id, Party.name).where(
                Party.organisation_id == ctx.organisation_id,
                Party.id.in_(vendor_ids),
            )
        )
        vendor_names = {vid: name for vid, name in v_rows.all()}

    out: list[dict] = []
    for card, customer_name in card_rows:
        service = service_by_code.get(card.booking_type)
        versions = []
        for v in versions_by_card.get(card.id, ()):
            rules = rules_by_version.get(v.id, ())
            customer_rules = [_rule_dict(r) for r in rules if r.side == "CUSTOMER"]
            by_vendor: dict[uuid.UUID, list[dict]] = {}
            for rule in rules:
                if rule.side == "VENDOR" and rule.vendor_id:
                    by_vendor.setdefault(rule.vendor_id, []).append(_rule_dict(rule))
            versions.append({
                "id": v.id, "version_number": v.version_number, "effective_from": v.effective_from,
                "effective_to": v.effective_to, "is_immutable": v.is_immutable,
                "rules": customer_rules,
                "customer_rules": customer_rules,
                "vendor_schedules": [
                    {
                        "vendor_id": vid,
                        "vendor_name": vendor_names.get(vid),
                        "billing_model": vrules[0].get("billing_model") or card.billing_model,
                        "rules": vrules,
                    }
                    for vid, vrules in by_vendor.items()
                ],
            })
        current = versions[0] if versions else {"customer_rules": [], "vendor_schedules": [], "rules": []}
        sub_rate_cards = [
            {
                "party_id": s["vendor_id"],
                "party_name": s["vendor_name"],
                "vendor_id": s["vendor_id"],
                "vendor_name": s["vendor_name"],
                "billing_model": s.get("billing_model") or card.billing_model,
                "rules": s["rules"],
            }
            for s in current["vendor_schedules"]
        ]
        out.append({
            "id": card.id, "name": card.name,
            "party_id": card.customer_id, "party_name": customer_name,
            "customer_id": card.customer_id, "customer_name": customer_name,
            "currency": card.currency,
            "billing_model": card.billing_model,
            "service_id": service.id if service else None,
            "service_name": service.name if service else card.booking_type,
            "service_type": card.booking_type, "is_active": card.is_active,
            "rules": current["customer_rules"], "customer_rules": current["customer_rules"],
            "vendor_schedules": current["vendor_schedules"],
            "sub_rate_cards": sub_rate_cards,
            "created_at": card.created_at, "versions": versions,
        })
    return out


async def _card_response(ctx: OrgContext, card: RateCard, customer_name: Optional[str]) -> dict:
    return (await _cards_response(ctx, [(card, customer_name)]))[0]


@router.get("/rate-cards")
async def list_rate_cards(
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
    ctx: OrgContext = Depends(require_org_any_permission("finance.rate_cards.view", "operations.bookings.view", "operations.bookings.create", "operations.bookings.edit", "finance.billing.view")),
):
    scope = await resolve_operational_scope(ctx, ctx.db)
    scope_clause = rate_card_scope_clause(scope, ctx.organisation_id)
    filters = [RateCard.organisation_id == ctx.organisation_id]
    if scope_clause is not None:
        filters.append(scope_clause)
    res = await ctx.db.execute(
        select(RateCard, Party.name)
        .outerjoin(Party, Party.id == RateCard.customer_id)
        .where(*filters)
        .order_by(RateCard.created_at.desc())
        .offset(skip)
        .limit(limit)
    )
    return await _cards_response(ctx, res.all(), effective_versions_only=True)


class RateQuoteRequest(BaseModel):
    duty_start_time: datetime.datetime = Field(default_factory=lambda: datetime.datetime.now(datetime.timezone.utc))
    booking_type: Optional[str] = None
    service_code: Optional[str] = None
    service_type: Optional[str] = None
    vehicle_type: Optional[str] = None
    distance_km: Decimal = Decimal("0")
    duration_hours: Decimal = Decimal("0")
    waiting_minutes: Decimal = Decimal("0")
    toll_amount: Decimal = Decimal("0")
    parking_amount: Decimal = Decimal("0")
    fuel_amount: Decimal = Decimal("0")
    passenger_count: Decimal = Decimal("0")
    cargo_weight_kg: Decimal = Decimal("0")
    stop_count: Decimal = Decimal("0")
    pickup_zone: Optional[str] = None
    drop_zone: Optional[str] = None
    route_info: dict[str, Any] = Field(default_factory=dict)
    vehicle_requirements: dict[str, Any] = Field(default_factory=dict)
    driver_requirements: dict[str, Any] = Field(default_factory=dict)
    escort_required: Optional[bool] = None
    custom_fields: dict[str, Any] = Field(default_factory=dict)


@router.post("/rate-cards/{rate_card_id}/quote")
async def quote_rate_card(
    rate_card_id: uuid.UUID,
    payload: RateQuoteRequest,
    ctx: OrgContext = Depends(require_org_any_permission("finance.rate_cards.view", "operations.bookings.view", "operations.bookings.create", "operations.bookings.edit", "finance.billing.view")),
):
    card = (await ctx.db.execute(
        select(RateCard).where(RateCard.id == rate_card_id, RateCard.organisation_id == ctx.organisation_id)
    )).scalars().first()
    if not card or not card.is_active:
        raise HTTPException(status_code=404, detail="Active rate card not found")
    await ensure_rate_card_access(ctx, ctx.db, card)
    service_code = payload.service_code or payload.booking_type or card.booking_type
    if service_code != card.booking_type:
        raise HTTPException(status_code=422, detail="Quote service does not match this rate card")
    duty_start_time = payload.duty_start_time
    if duty_start_time.tzinfo is None:
        duty_start_time = duty_start_time.replace(tzinfo=datetime.timezone.utc)
    version = (await ctx.db.execute(
        select(RateCardVersion)
        .options(selectinload(RateCardVersion.rules))
        .where(
            RateCardVersion.rate_card_id == card.id,
            RateCardVersion.effective_from <= duty_start_time,
            (RateCardVersion.effective_to.is_(None)) | (RateCardVersion.effective_to > duty_start_time),
        )
        .order_by(RateCardVersion.version_number.desc())
        .limit(1)
    )).scalars().first()
    if not version:
        raise HTTPException(status_code=422, detail="No rate card version is effective at the requested duty start time")
    vehicle_req = payload.vehicle_requirements if isinstance(payload.vehicle_requirements, dict) else {}
    facts = {
        "booking_type": service_code,
        "service_type": payload.service_type,
        "vehicle_type": payload.vehicle_type or vehicle_req.get("vehicle_type") or vehicle_req.get("type"),
        "vendor_id": None,
        "pickup_zone": payload.pickup_zone,
        "drop_zone": payload.drop_zone,
        "duty_start_time": duty_start_time,
        "weekday": duty_start_time.weekday(),
        "distance_km": payload.distance_km,
        "duration_hours": payload.duration_hours,
        "waiting_minutes": payload.waiting_minutes,
        "toll_amount": payload.toll_amount,
        "parking_amount": payload.parking_amount,
        "fuel_amount": payload.fuel_amount,
        "passenger_count": payload.passenger_count,
        "cargo_weight_kg": payload.cargo_weight_kg,
        "stop_count": payload.stop_count,
        "custom_fields": payload.custom_fields,
        "booking_record": {
            "customer_id": str(card.customer_id) if card.customer_id else None,
            "booking_type": service_code,
            "service_type": payload.service_type,
            "duty_start_time": duty_start_time.isoformat(),
            "route_info": payload.route_info,
            "vehicle_requirements": vehicle_req,
            "driver_requirements": payload.driver_requirements,
            "escort_required": payload.escort_required,
            "custom_fields": payload.custom_fields,
        },
        "cancelled": False,
    }
    paired = FinancialEngine.evaluate_pair(version, facts)
    vendor_ids = [entry["vendor_id"] for entry in paired["vendors"]]
    vendor_names = {}
    if vendor_ids:
        vendor_rows = await ctx.db.execute(
            select(Party.id, Party.name).where(Party.organisation_id == ctx.organisation_id, Party.id.in_(vendor_ids))
        )
        vendor_names = dict(vendor_rows.all())
    customer = paired["customer"]
    return {
        "rate_card_id": card.id,
        "rate_card_version_id": version.id,
        "version_number": version.version_number,
        "currency": card.currency,
        "customer": customer,
        "vendors": [
            {
                "vendor_id": entry["vendor_id"],
                "vendor_name": vendor_names.get(entry["vendor_id"]),
                "cost": entry["cost"],
                "gross_margin": entry["gross_margin"],
                "gross_margin_percent": (
                    entry["gross_margin"] / customer["grand_total"] * Decimal("100")
                    if customer and customer["grand_total"] else None
                ),
            }
            for entry in paired["vendors"]
        ],
    }


class RuleIn(BaseModel):
    rule_type: RateRuleType
    name: str = Field(..., min_length=1, max_length=100)
    base_amount: Decimal = Decimal("0")
    quantity_included: Decimal = Decimal("0")
    rate_per_unit: Decimal = Decimal("0")
    is_percentage: bool = False
    percentage_value: Decimal = Decimal("0")
    sequence: int = 0
    application_mode: Literal["STACK", "EXCLUSIVE"] = "STACK"
    conflict_group: Optional[str] = Field(None, max_length=64)
    priority: int = 0
    conditions: dict = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_conflict_policy(self) -> "RuleIn":
        if self.application_mode == "EXCLUSIVE":
            if not self.conflict_group or not self.conflict_group.strip():
                raise ValueError("conflict_group is required for an exclusive rule")
            self.conflict_group = self.conflict_group.strip()
        else:
            self.conflict_group = None
        return self

    @field_validator("conditions")
    @classmethod
    def validate_conditions(cls, value: dict) -> dict:
        allowed = {
            "booking_type", "service_type", "vehicle_type", "vendor_id", "pickup_zone", "drop_zone", "weekday", "custom_fields", "output_field_key",
            "min_distance_km", "max_distance_km", "min_duration_hours", "max_duration_hours",
            "min_passenger_count", "max_passenger_count", "min_cargo_weight_kg", "max_cargo_weight_kg",
            "min_stops", "max_stops", "time_from", "time_to", "slab_min_km", "slab_max_km",
        }
        unknown = set(value) - allowed
        if unknown:
            raise ValueError(f"Unsupported rate conditions: {', '.join(sorted(unknown))}")
        numeric = allowed.intersection(value) - {
            "booking_type", "service_type", "vehicle_type", "vendor_id", "pickup_zone", "drop_zone", "weekday", "time_from", "time_to", "custom_fields", "output_field_key",
        }
        for key in numeric:
            try:
                parsed = Decimal(str(value[key]))
            except Exception as exc:
                raise ValueError(f"{key} must be numeric") from exc
            if parsed < 0:
                raise ValueError(f"{key} must be non-negative")
        for key in ("time_from", "time_to"):
            if key in value:
                try:
                    datetime.time.fromisoformat(value[key])
                except (TypeError, ValueError) as exc:
                    raise ValueError(f"{key} must use HH:MM format") from exc
        if "custom_fields" in value:
            custom_fields = value["custom_fields"]
            if not isinstance(custom_fields, dict) or not custom_fields:
                raise ValueError("custom_fields must be a non-empty object")
            for field_key, expected in custom_fields.items():
                if not isinstance(field_key, str) or not field_key:
                    raise ValueError("custom_fields keys must be field keys")
                if isinstance(expected, (dict, tuple)) or expected is None:
                    raise ValueError("custom_fields values must be scalar values or lists")
                if isinstance(expected, list) and not expected:
                    raise ValueError("custom_fields lists cannot be empty")
        if "output_field_key" in value and (not isinstance(value["output_field_key"], str) or not value["output_field_key"].strip()):
            raise ValueError("output_field_key must be a non-empty field key")
        return value


class VendorScheduleIn(BaseModel):
    vendor_id: uuid.UUID
    billing_model: Optional[Literal["PER_DUTY", "PER_BOOKING"]] = None
    rules: List[RuleIn] = Field(min_length=1)


class VersionIn(BaseModel):
    effective_from: Optional[datetime.datetime] = None
    is_immutable: bool = True
    # `rules` is retained as a customer-side alias for existing API callers.
    rules: List[RuleIn] = Field(default_factory=list)
    customer_rules: List[RuleIn] = Field(default_factory=list)
    vendor_schedules: List[VendorScheduleIn] = Field(default_factory=list)


class RateCardCreate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=160)
    side: Optional[Literal["CUSTOMER", "VENDOR"]] = None
    rate_card_id: Optional[uuid.UUID] = None
    vendor_id: Optional[uuid.UUID] = None
    party_id: Optional[uuid.UUID] = None
    service_id: Optional[uuid.UUID] = None
    customer_id: Optional[uuid.UUID] = None
    billing_model: Literal["PER_DUTY", "PER_BOOKING"] = "PER_DUTY"
    currency: str = Field("INR", min_length=3, max_length=3, pattern="^[A-Z]{3}$")
    active: bool = True
    initial_version: VersionIn = Field(default_factory=VersionIn)

    @model_validator(mode="after")
    def sync_party_id(self) -> "RateCardCreate":
        if self.side != "VENDOR":
            if self.customer_id is None and self.party_id is not None:
                self.customer_id = self.party_id
            elif self.party_id is None and self.customer_id is not None:
                self.party_id = self.customer_id
        return self


class VendorRateCardCreate(BaseModel):
    vendor_id: Optional[uuid.UUID] = None
    party_id: Optional[uuid.UUID] = None
    billing_model: Optional[Literal["PER_DUTY", "PER_BOOKING"]] = None
    rules: List[RuleIn] = Field(min_length=1)
    effective_from: Optional[datetime.datetime] = None

    @model_validator(mode="after")
    def require_party_or_vendor(self) -> "VendorRateCardCreate":
        target = self.party_id or self.vendor_id
        if not target:
            raise ValueError("Select a party for this sub rate card")
        self.vendor_id = target
        self.party_id = target
        return self


def _validate_paired_rate_card_payload(payload: RateCardCreate) -> list[RuleIn]:
    if payload.side == "VENDOR":
        if not payload.rate_card_id:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Select an existing rate card (rate_card_id) to link this sub rate card.",
            )
        return []
    customer_rules = payload.initial_version.customer_rules or payload.initial_version.rules
    if not payload.name or not payload.service_id or not payload.customer_id or not customer_rules:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="A rate card needs a name, party, service, and at least one rate rule",
        )
    vendor_ids = [schedule.vendor_id for schedule in payload.initial_version.vendor_schedules]
    if len(vendor_ids) != len(set(vendor_ids)):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="A vendor can have only one schedule per rate card version",
        )
    return customer_rules


async def _attach_vendor_schedules_to_rate_card(
    ctx: OrgContext,
    card: RateCard,
    vendor_schedules: list[VendorScheduleIn],
    *,
    effective_from: Optional[datetime.datetime] = None,
) -> dict:
    if not vendor_schedules:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="At least one sub rate card schedule is required")
    if card.customer_id is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="The linked rate card requires a party")
    customer_name = (await ctx.db.execute(
        select(Party.name).where(Party.id == card.customer_id, Party.organisation_id == ctx.organisation_id)
    )).scalar()

    vendor_ids = [schedule.vendor_id for schedule in vendor_schedules]
    if len(vendor_ids) != len(set(vendor_ids)):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="A party can have only one sub rate card per rate card version")
    valid_vendor_rows = await ctx.db.execute(
        select(Party.id).where(Party.organisation_id == ctx.organisation_id, Party.id.in_(vendor_ids))
    )
    if set(valid_vendor_rows.scalars().all()) != set(vendor_ids):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Party not found in organisation")

    versions = await _versions(ctx, card.id)
    if not versions:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Rate card has no versions")
    current = versions[0]
    existing_rules = await _rules(ctx, current.id)
    existing_customer_rules = [r for r in existing_rules if r.side == "CUSTOMER"]
    existing_by_vendor: dict[uuid.UUID, list[RateCardRule]] = {}
    for rule in existing_rules:
        if rule.side == "VENDOR" and rule.vendor_id:
            existing_by_vendor.setdefault(rule.vendor_id, []).append(rule)

    duplicate_vendors = set(vendor_ids) & set(existing_by_vendor)
    if duplicate_vendors:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="This vendor already has a cost schedule on this rate card. Edit the rate card to update it.",
        )

    new_vendor_rules = [rule for schedule in vendor_schedules for rule in schedule.rules]
    await _validate_custom_field_conditions(
        ctx,
        customer_id=card.customer_id,
        service_code=card.booking_type,
        rules=new_vendor_rules,
    )
    _validate_unique_rule_combinations([
        ("Vendor cost rate", schedule.rules) for schedule in vendor_schedules
    ])
    _validate_output_field_schedule_ownership([
        ("client sell schedule", existing_customer_rules),
        *((f"vendor cost schedule {vid}", vrules) for vid, vrules in existing_by_vendor.items()),
        *((f"vendor cost schedule {schedule.vendor_id}", schedule.rules) for schedule in vendor_schedules),
    ])

    now = datetime.datetime.now(datetime.timezone.utc)
    cur_eff_from = normalize_utc(current.effective_from) or now
    next_effective_from = normalize_utc(effective_from) or max(now, cur_eff_from + datetime.timedelta(milliseconds=1))
    if cur_eff_from >= next_effective_from:
        raise HTTPException(status_code=422, detail="A new rate card version must start after the current version")
    resolve_window(
        cur_eff_from,
        next_effective_from,
        fill_default_end_if_missing=False,
        label="rate card version transition",
    )

    new_version = RateCardVersion(
        rate_card_id=card.id,
        version_number=current.version_number + 1,
        is_immutable=True,
        effective_from=next_effective_from,
    )
    current.effective_to = new_version.effective_from
    ctx.db.add(new_version)
    await ctx.db.flush()

    for rule in existing_rules:
        data = {f: getattr(rule, f) for f in RULE_FIELDS}
        data.update(side=rule.side, vendor_id=rule.vendor_id, billing_model=rule.billing_model)
        ctx.db.add(RateCardRule(rate_card_version_id=new_version.id, **data))
    for schedule in vendor_schedules:
        schedule_model = schedule.billing_model or card.billing_model
        for i, rule in enumerate(schedule.rules):
            ctx.db.add(RateCardRule(
                rate_card_version_id=new_version.id,
                side="VENDOR",
                vendor_id=schedule.vendor_id,
                billing_model=schedule_model,
                **{**rule.model_dump(), "sequence": rule.sequence or i},
            ))

    record_audit(
        ctx.db,
        ctx.organisation_id,
        ctx.user_id,
        "VENDOR_RATE_CARD_CREATED",
        "rate_card",
        card.id,
        {
            "version_number": new_version.version_number,
            "vendor_ids": [str(vid) for vid in vendor_ids],
        },
    )
    await ctx.db.commit()
    return await _card_response(ctx, card, customer_name)


@router.post("/rate-cards/{rate_card_id}/sub-rate-cards", status_code=status.HTTP_201_CREATED)
@router.post("/rate-cards/{rate_card_id}/vendor-schedules", status_code=status.HTTP_201_CREATED)
async def create_vendor_rate_card(
    rate_card_id: uuid.UUID,
    payload: VendorRateCardCreate,
    ctx: OrgContext = Depends(require_org_permission("finance.rate_cards.create")),
):
    card = (await ctx.db.execute(
        select(RateCard).where(RateCard.id == rate_card_id, RateCard.organisation_id == ctx.organisation_id)
    )).scalars().first()
    if not card:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Rate card not found")
    await ensure_rate_card_access(ctx, ctx.db, card)
    return await _attach_vendor_schedules_to_rate_card(
        ctx,
        card,
        [VendorScheduleIn(vendor_id=payload.vendor_id, billing_model=payload.billing_model, rules=payload.rules)],
        effective_from=payload.effective_from,
    )


@router.post("/rate-cards", status_code=status.HTTP_201_CREATED)
async def create_rate_card(payload: RateCardCreate, ctx: OrgContext = Depends(require_org_permission("finance.rate_cards.create"))):
    if payload.side == "VENDOR":
        _validate_paired_rate_card_payload(payload)
        card = (await ctx.db.execute(
            select(RateCard).where(RateCard.id == payload.rate_card_id, RateCard.organisation_id == ctx.organisation_id)
        )).scalars().first()
        if not card:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Rate card not found")
        await ensure_rate_card_access(ctx, ctx.db, card)
        schedules = list(payload.initial_version.vendor_schedules)
        if not schedules and payload.vendor_id:
            vendor_rules = payload.initial_version.rules or payload.initial_version.customer_rules
            if vendor_rules:
                schedules = [VendorScheduleIn(vendor_id=payload.vendor_id, rules=vendor_rules)]
        return await _attach_vendor_schedules_to_rate_card(
            ctx,
            card,
            schedules,
            effective_from=payload.initial_version.effective_from,
        )
    customer_rules = _validate_paired_rate_card_payload(payload)
    customer_name = None
    if payload.customer_id:
        res = await ctx.db.execute(
            select(Party.name).where(Party.id == payload.customer_id, Party.organisation_id == ctx.organisation_id)
        )
        customer_name = res.scalar()
        if customer_name is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Party not found in organisation")
    else:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="A party is required for a rate card")
    service = (await ctx.db.execute(
        select(OrganisationService).where(
            OrganisationService.id == payload.service_id,
            OrganisationService.organisation_id == ctx.organisation_id,
            OrganisationService.is_active.is_(True),
            (OrganisationService.client_id == payload.customer_id) | (OrganisationService.client_id.is_(None)),
        )
    )).scalars().first()
    if service is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Select an active service for this party")
    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, service.operating_unit_id)

    vendor_ids = [schedule.vendor_id for schedule in payload.initial_version.vendor_schedules]
    if vendor_ids:
        valid_vendor_rows = await ctx.db.execute(
            select(Party.id).where(Party.organisation_id == ctx.organisation_id, Party.id.in_(vendor_ids))
        )
        valid_vendor_ids = set(valid_vendor_rows.scalars().all())
        if valid_vendor_ids != set(vendor_ids):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Sub rate card party not found in organisation")
    all_new_rules = [*customer_rules, *(rule for schedule in payload.initial_version.vendor_schedules for rule in schedule.rules)]
    await _validate_custom_field_conditions(
        ctx,
        customer_id=payload.customer_id,
        service_code=service.code,
        rules=all_new_rules,
    )
    _validate_unique_rule_combinations([
        ("Client sell rate", customer_rules),
        *(("Vendor cost rate", schedule.rules) for schedule in payload.initial_version.vendor_schedules),
    ])
    _validate_output_field_schedule_ownership([
        ("client sell schedule", customer_rules),
        *((f"vendor cost schedule {schedule.vendor_id}", schedule.rules) for schedule in payload.initial_version.vendor_schedules),
    ])

    card = RateCard(
        organisation_id=ctx.organisation_id, name=payload.name, booking_type=service.code,
        vehicle_type="ANY", billing_model=payload.billing_model, is_active=payload.active,
        customer_id=payload.customer_id, currency=payload.currency,
    )
    ctx.db.add(card)
    await ctx.db.flush()
    version = RateCardVersion(
        rate_card_id=card.id, version_number=1, is_immutable=True,
        effective_from=payload.initial_version.effective_from or datetime.datetime.now(datetime.timezone.utc),
    )
    ctx.db.add(version)
    await ctx.db.flush()
    for i, rule in enumerate(customer_rules):
        ctx.db.add(RateCardRule(
            rate_card_version_id=version.id, side="CUSTOMER", vendor_id=None,
            billing_model=card.billing_model,
            **{**rule.model_dump(), "sequence": rule.sequence or i},
        ))
    for schedule in payload.initial_version.vendor_schedules:
        schedule_model = schedule.billing_model or card.billing_model
        for i, rule in enumerate(schedule.rules):
            ctx.db.add(RateCardRule(
                rate_card_version_id=version.id, side="VENDOR", vendor_id=schedule.vendor_id,
                billing_model=schedule_model,
                **{**rule.model_dump(), "sequence": rule.sequence or i},
            ))
    record_audit(ctx.db, ctx.organisation_id, ctx.user_id, "RATE_CARD_CREATED", "rate_card", card.id, {"name": card.name})
    await ctx.db.commit()
    return await _card_response(ctx, card, customer_name)


_CSV_REQUIRED_COLUMNS = {"rate_card_name", "client_id", "service_id", "calculated_value_column", "base_amount"}
_CSV_OPTIONAL_RULE_FIELDS = {
    "rule_type", "quantity_included", "rate_per_unit", "is_percentage",
    "percentage_value", "application_mode", "priority",
}
_CSV_OPTIONAL_CONDITION_FIELDS = {
    "booking_type", "service_type", "vehicle_type", "pickup_zone", "drop_zone", "weekday",
    "min_distance_km", "max_distance_km", "min_duration_hours", "max_duration_hours",
    "min_passenger_count", "max_passenger_count", "min_cargo_weight_kg", "max_cargo_weight_kg",
    "min_stops", "max_stops", "time_from", "time_to", "slab_min_km", "slab_max_km",
}


def _format_validation_error(exc: Exception) -> str:
    if isinstance(exc, ValidationError):
        parts = []
        for err in exc.errors(include_url=False, include_input=False):
            loc = ".".join(str(x) for x in err.get("loc", ()))
            msg = err.get("msg", "Invalid value")
            parts.append(f"{loc}: {msg}" if loc else msg)
        return "; ".join(parts) or "Invalid input"
    return str(exc)


def _parse_csv_bool(raw: str) -> bool:
    norm = raw.strip().lower()
    if norm in ("true", "1", "yes", "y"):
        return True
    if norm in ("false", "0", "no", "n", ""):
        return False
    raise ValueError(f"Invalid boolean value '{raw}'")


async def _read_rate_card_csv_rows(source: UploadFile, side: str) -> list[dict[str, str]]:
    if not source.filename or not source.filename.lower().endswith(".csv"):
        raise HTTPException(status_code=422, detail=f"Upload a {side.lower()} .csv file")
    raw = await source.read(1_000_001)
    if not raw or len(raw) > 1_000_000:
        raise HTTPException(status_code=422, detail=f"{side.title()} CSV must be between 1 byte and 1 MB")
    try:
        reader = csv.DictReader(io.StringIO(raw.decode("utf-8-sig")))
    except UnicodeDecodeError as exc:
        raise HTTPException(status_code=422, detail=f"{side.title()} CSV must be UTF-8 encoded") from exc
    headers = {header.strip().lower() for header in reader.fieldnames or [] if header}
    missing = _CSV_REQUIRED_COLUMNS - headers
    if missing:
        raise HTTPException(status_code=422, detail=f"{side.title()} CSV is missing columns: {', '.join(sorted(missing))}")
    if side == "VENDOR" and not headers.intersection({"vendor_name", "vendor_code", "vendor_id"}):
        raise HTTPException(status_code=422, detail="Vendor CSV is missing column: vendor_name (or vendor_code / vendor_id)")

    parsed: list[dict[str, str]] = []
    for row_idx, row in enumerate(reader, start=2):
        if None in row and any((v or "").strip() for v in row[None] or []):
            raise HTTPException(status_code=422, detail=f"{side.title()} CSV row {row_idx} has extra column(s) beyond the header")
        cleaned = {
            key.strip().lower(): (value or "").strip()
            for key, value in row.items()
            if key is not None and key.strip()
        }
        if not any(cleaned.values()):
            continue
        cleaned["side"] = side
        parsed.append(cleaned)
    if not parsed:
        raise HTTPException(status_code=422, detail=f"{side.title()} CSV must contain at least one rule row")
    return parsed


@router.post("/rate-cards/import-csv", status_code=status.HTTP_201_CREATED)
async def import_rate_card_csv(
    client_file: Optional[UploadFile] = File(None),
    vendor_file: Optional[UploadFile] = File(None),
    rate_card_id: Optional[uuid.UUID] = Form(None),
    selected_client_id: Optional[uuid.UUID] = Form(None),
    selected_service_id: Optional[uuid.UUID] = Form(None),
    ctx: OrgContext = Depends(require_org_permission("finance.rate_cards.create")),
):
    """Import a client CSV (new rate card) or a vendor CSV linked to an existing rate_card_id."""
    if rate_card_id is not None:
        if client_file is not None:
            raise HTTPException(status_code=422, detail="Upload only the vendor CSV when linking to an existing rate card")
        if vendor_file is None:
            raise HTTPException(status_code=422, detail="Upload a vendor .csv file to link to the selected rate card")
        linked_card = (await ctx.db.execute(
            select(RateCard).where(RateCard.id == rate_card_id, RateCard.organisation_id == ctx.organisation_id)
        )).scalars().first()
        if not linked_card:
            raise HTTPException(status_code=404, detail="Linked rate card not found")
        await ensure_rate_card_access(ctx, ctx.db, linked_card)
        client_rows = []
        vendor_rows = await _read_rate_card_csv_rows(vendor_file, "VENDOR")
    else:
        if client_file is None:
            raise HTTPException(status_code=422, detail="Upload a client .csv file (or choose an existing rate card for a vendor CSV)")
        linked_card = None
        client_rows = await _read_rate_card_csv_rows(client_file, "CUSTOMER")
        vendor_rows = await _read_rate_card_csv_rows(vendor_file, "VENDOR") if vendor_file is not None else []

    rows = [*client_rows, *vendor_rows]
    if len(rows) > 500:
        raise HTTPException(status_code=422, detail="The CSV files support up to 500 rule rows in total")
    metadata = {key: {row.get(key, "") for row in rows} for key in ("rate_card_name", "client_id", "service_id", "currency")}
    for key in ("rate_card_name", "client_id", "service_id"):
        if len(metadata[key]) != 1 or not next(iter(metadata[key]), ""):
            raise HTTPException(status_code=422, detail=f"All rows must use one non-empty {key}")
    non_empty_currencies = {c for c in metadata["currency"] if c}
    if len(non_empty_currencies) > 1:
        raise HTTPException(status_code=422, detail="All rows must use the same currency")

    try:
        customer_id = uuid.UUID(next(iter(metadata["client_id"])))
        service_id = uuid.UUID(next(iter(metadata["service_id"])))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="client_id and service_id must be valid UUIDs") from exc
    if selected_client_id is not None and customer_id != selected_client_id:
        raise HTTPException(status_code=422, detail="Uploaded CSV client_id does not match the selected Client")
    if selected_service_id is not None and service_id != selected_service_id:
        raise HTTPException(status_code=422, detail="Uploaded CSV service_id does not match the selected Service")

    service = (await ctx.db.execute(
        select(OrganisationService).where(
            OrganisationService.id == service_id,
            OrganisationService.organisation_id == ctx.organisation_id,
        )
    )).scalars().first()
    if service is None:
        raise HTTPException(status_code=422, detail="service_id does not identify an active service in this organisation")
    scope = await resolve_operational_scope(ctx, ctx.db)
    if scope.is_ou_restricted:
        await ensure_operating_unit_access(scope, service.operating_unit_id)
    if linked_card is not None:
        if linked_card.customer_id != customer_id or linked_card.booking_type != service.code:
            raise HTTPException(
                status_code=422,
                detail="Vendor CSV client_id and service_id must match the linked rate card",
            )
        if non_empty_currencies:
            csv_currency = next(iter(non_empty_currencies)).upper()
            if csv_currency != (linked_card.currency or "INR").upper():
                raise HTTPException(
                    status_code=422,
                    detail=f"Vendor CSV currency '{csv_currency}' must match linked rate card currency '{linked_card.currency}'",
                )

    pricing_schema = await resolve_effective_schema(
        ctx.db,
        ctx.organisation_id,
        customer_id=customer_id,
        service_code=service.code,
    )
    deciding_source = list(pricing_schema.deciding_factor_fields)
    value_storing_source = list(pricing_schema.value_storing_fields)
    pricing_fields = {field.key.lower(): field.key for field in deciding_source}
    output_key_lookup = {
        field.key.lower(): field.key
        for field in value_storing_source
        if field.type == "number"
    }
    output_label_counts: dict[str, int] = {}
    for field in value_storing_source:
        if field.type == "number":
            label_key = field.label.strip().lower()
            output_label_counts[label_key] = output_label_counts.get(label_key, 0) + 1
    for field in value_storing_source:
        if field.type == "number":
            label_key = field.label.strip().lower()
            if output_label_counts.get(label_key) == 1:
                output_key_lookup.setdefault(label_key, field.key)
    accepted_columns = (
        _CSV_REQUIRED_COLUMNS
        | {"currency", "vendor_name", "vendor_code", "vendor_id"}
        | _CSV_OPTIONAL_RULE_FIELDS
        | _CSV_OPTIONAL_CONDITION_FIELDS
        | set(pricing_fields)
    )
    for side, source_rows in (("Customer", client_rows), ("Vendor", vendor_rows)):
        if not source_rows:
            continue
        unknown_columns = set(source_rows[0]) - accepted_columns - {"side"}
        if unknown_columns:
            raise HTTPException(
                status_code=422,
                detail=f"{side} CSV has unknown columns: {', '.join(sorted(unknown_columns))}",
            )

    customer_rules: list[RuleIn] = []
    vendor_rules: dict[uuid.UUID, list[RuleIn]] = {}
    vendor_by_id: dict[uuid.UUID, uuid.UUID] = {}
    vendor_by_code: dict[str, list[uuid.UUID]] = {}
    vendor_by_name: dict[str, list[uuid.UUID]] = {}
    if vendor_rows:
        vendor_rows_result = await ctx.db.execute(
            select(Vendor.id, Vendor.name, Vendor.vendor_code, Vendor.zolexora_id).where(
                Vendor.organisation_id == ctx.organisation_id,
            )
        )
        for vid, vname, vcode, z_id in vendor_rows_result.all():
            vendor_by_id[vid] = vid
            if vname:
                vendor_by_name.setdefault(vname.strip().lower(), []).append(vid)
            if vcode:
                vendor_by_code.setdefault(vcode.strip().lower(), []).append(vid)
            if z_id:
                vendor_by_code.setdefault(z_id.strip().lower(), []).append(vid)

    for row_number, row in enumerate(rows, start=2):
        side = row.get("side", "").upper()
        if side not in ("CUSTOMER", "VENDOR"):
            raise HTTPException(status_code=422, detail=f"Row {row_number}: side must be CUSTOMER or VENDOR")
        try:
            raw_output_col = row.get("calculated_value_column", "").strip()
            output_field_key = output_key_lookup.get(
                raw_output_col.lower(),
                pricing_fields.get(raw_output_col.lower(), raw_output_col),
            )
            custom_conds = {
                field_key: row[header]
                for header, field_key in pricing_fields.items()
                if row.get(header, "").strip()
            }
            extra_conds = {
                cond_key: row[cond_key]
                for cond_key in _CSV_OPTIONAL_CONDITION_FIELDS
                if row.get(cond_key, "").strip()
            }
            app_mode = (row.get("application_mode") or "EXCLUSIVE").strip().upper()
            conflict_grp = (f"BASE_RATE:{output_field_key}" if output_field_key else "BASE_RATE") if app_mode == "EXCLUSIVE" else None
            rule_type_raw = (row.get("rule_type") or "FIXED_TRIP").strip().upper()
            priority_raw = row.get("priority", "").strip()
            rule = RuleIn.model_validate({
                "rule_type": rule_type_raw,
                "name": output_field_key,
                "base_amount": row.get("base_amount"),
                "quantity_included": row.get("quantity_included") or "0",
                "rate_per_unit": row.get("rate_per_unit") or "0",
                "is_percentage": _parse_csv_bool(row.get("is_percentage", "")),
                "percentage_value": row.get("percentage_value") or "0",
                "sequence": row_number * 10,
                "application_mode": app_mode,
                "conflict_group": conflict_grp,
                "priority": int(priority_raw) if priority_raw else 0,
                "conditions": {
                    **({"custom_fields": custom_conds} if custom_conds else {}),
                    **extra_conds,
                    "output_field_key": output_field_key,
                },
            })
        except (ValidationError, ValueError) as exc:
            raise HTTPException(
                status_code=422,
                detail=f"Row {row_number}: {_format_validation_error(exc)}",
            ) from exc
        if side == "CUSTOMER":
            if row.get("vendor_name") or row.get("vendor_code") or row.get("vendor_id"):
                raise HTTPException(status_code=422, detail=f"Row {row_number}: customer rules cannot set vendor columns")
            customer_rules.append(rule)
        else:
            raw_vid = row.get("vendor_id", "").strip()
            raw_vcode = row.get("vendor_code", "").strip()
            vendor_name = row.get("vendor_name", "").strip()
            resolved_vid: Optional[uuid.UUID] = None
            if raw_vid:
                try:
                    parsed_vid = uuid.UUID(raw_vid)
                except ValueError as exc:
                    raise HTTPException(status_code=422, detail=f"Row {row_number}: invalid vendor_id '{raw_vid}'") from exc
                if parsed_vid not in vendor_by_id:
                    raise HTTPException(status_code=422, detail=f"Row {row_number}: vendor_id '{raw_vid}' not found")
                resolved_vid = parsed_vid
            elif raw_vcode:
                code_matches = vendor_by_code.get(raw_vcode.lower(), [])
                if len(code_matches) != 1:
                    detail = "not found" if not code_matches else "ambiguous"
                    raise HTTPException(status_code=422, detail=f"Row {row_number}: vendor_code '{raw_vcode}' is {detail}")
                resolved_vid = code_matches[0]
            elif vendor_name:
                name_matches = vendor_by_name.get(vendor_name.lower(), [])
                if len(name_matches) != 1:
                    detail = "not found" if not name_matches else "ambiguous (specify vendor_code or vendor_id)"
                    raise HTTPException(status_code=422, detail=f"Row {row_number}: vendor '{vendor_name}' is {detail}")
                resolved_vid = name_matches[0]
            else:
                raise HTTPException(status_code=422, detail=f"Row {row_number}: vendor_name, vendor_code, or vendor_id is required for vendor rules")
            vendor_rules.setdefault(resolved_vid, []).append(rule)

    if linked_card is not None:
        schedules = [VendorScheduleIn(vendor_id=vid, rules=vrules) for vid, vrules in vendor_rules.items()]
        rate_card = await _attach_vendor_schedules_to_rate_card(ctx, linked_card, schedules)
        return {"rate_card": rate_card, "rule_count": len(rows), "vendor_schedule_count": len(vendor_rules)}

    if not customer_rules:
        raise HTTPException(status_code=422, detail="CSV needs at least one customer sell rule")
    try:
        payload = RateCardCreate(
            name=next(iter(metadata["rate_card_name"])),
            customer_id=customer_id,
            service_id=service_id,
            currency=(next(iter(non_empty_currencies)) if non_empty_currencies else "INR").upper(),
            initial_version=VersionIn(
                customer_rules=customer_rules,
                vendor_schedules=[VendorScheduleIn(vendor_id=vendor_id, rules=rules) for vendor_id, rules in vendor_rules.items()],
            ),
        )
    except (ValidationError, ValueError) as exc:
        raise HTTPException(
            status_code=422,
            detail=f"Invalid rate card metadata: {_format_validation_error(exc)}",
        ) from exc
    rate_card = await create_rate_card(payload, ctx)
    return {"rate_card": rate_card, "rule_count": len(rows), "vendor_schedule_count": len(vendor_rules)}


class RuleUpdate(BaseModel):
    id: uuid.UUID
    rate: Decimal


class RateCardRulesUpdate(BaseModel):
    rules: List[RuleUpdate] = Field(default_factory=list)
    customer_rules: Optional[List[RuleIn]] = None
    vendor_schedules: Optional[List[VendorScheduleIn]] = None
    effective_from: Optional[datetime.datetime] = None


@router.put("/rate-cards/{rate_card_id}/rules")
async def update_rate_card_rules(
    rate_card_id: uuid.UUID,
    payload: RateCardRulesUpdate,
    ctx: OrgContext = Depends(require_org_permission("finance.rate_cards.edit")),
):
    res = await ctx.db.execute(
        select(RateCard).where(RateCard.id == rate_card_id, RateCard.organisation_id == ctx.organisation_id)
    )
    card = res.scalars().first()
    if not card:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Rate card not found")
    await ensure_rate_card_access(ctx, ctx.db, card)
    versions = await _versions(ctx, rate_card_id)
    if not versions:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Rate card has no versions")
    current = versions[0]
    rules = await _rules(ctx, current.id)
    if payload.customer_rules is not None or payload.vendor_schedules is not None:
        if payload.customer_rules is None:
            raise HTTPException(status_code=422, detail="customer_rules is required")
        vendor_schedules = payload.vendor_schedules or []
        if not payload.customer_rules:
            raise HTTPException(status_code=422, detail="At least one customer sell rule is required")
        vendor_ids = [schedule.vendor_id for schedule in vendor_schedules]
        if len(vendor_ids) != len(set(vendor_ids)):
            raise HTTPException(status_code=422, detail="A vendor can have only one schedule per rate card version")
        if vendor_ids:
            valid_rows = await ctx.db.execute(
                select(Party.id).where(Party.organisation_id == ctx.organisation_id, Party.id.in_(vendor_ids))
            )
            if set(valid_rows.scalars().all()) != set(vendor_ids):
                raise HTTPException(status_code=404, detail="Sub rate card party not found in organisation")
        if card.customer_id is None:
            raise HTTPException(status_code=422, detail="A paired rate card requires a client")
        await _validate_custom_field_conditions(
            ctx,
            customer_id=card.customer_id,
            service_code=card.booking_type,
            rules=[*payload.customer_rules, *(rule for schedule in vendor_schedules for rule in schedule.rules)],
        )
        _validate_unique_rule_combinations([
            ("Client sell rate", payload.customer_rules),
            *(("Vendor cost rate", schedule.rules) for schedule in vendor_schedules),
        ])
        _validate_output_field_schedule_ownership([
            ("client sell schedule", payload.customer_rules),
            *((f"vendor cost schedule {schedule.vendor_id}", schedule.rules) for schedule in vendor_schedules),
        ])
        now = datetime.datetime.now(datetime.timezone.utc)
        cur_eff_from = normalize_utc(current.effective_from) or now
        effective_from = normalize_utc(payload.effective_from) or max(now, cur_eff_from + datetime.timedelta(milliseconds=1))
        if cur_eff_from >= effective_from:
            raise HTTPException(status_code=422, detail="A new rate card version must start after the current version")
        resolve_window(
            cur_eff_from,
            effective_from,
            fill_default_end_if_missing=False,
            label="rate card version transition",
        )
        new_version = RateCardVersion(
            rate_card_id=rate_card_id, version_number=current.version_number + 1,
            is_immutable=True, effective_from=effective_from,
        )
        current.effective_to = new_version.effective_from
        ctx.db.add(new_version)
        await ctx.db.flush()
        for side, vendor_id, side_model, side_rules in [
            ("CUSTOMER", None, card.billing_model, payload.customer_rules),
            *(("VENDOR", schedule.vendor_id, schedule.billing_model or card.billing_model, schedule.rules) for schedule in vendor_schedules),
        ]:
            for i, rule in enumerate(side_rules):
                ctx.db.add(RateCardRule(
                    rate_card_version_id=new_version.id, side=side, vendor_id=vendor_id,
                    billing_model=side_model,
                    **{**rule.model_dump(), "sequence": rule.sequence or i},
                ))
        version_number = new_version.version_number
        audit_rules = {
            "customer_rule_count": len(payload.customer_rules),
            "vendor_schedules": {
                str(schedule.vendor_id): len(schedule.rules)
                for schedule in vendor_schedules
            },
        }
    else:
        new_rates = {u.id: u.rate for u in payload.rules}
        unknown = set(new_rates) - {r.id for r in rules}
        if unknown:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Rule does not belong to the current rate card version")

        is_referenced = bool(
            (await ctx.db.execute(select(Booking.id).where(Booking.rate_card_version_id == current.id).limit(1))).scalar_one_or_none()
            or (await ctx.db.execute(select(FinancialSnapshot.id).where(FinancialSnapshot.rate_card_version_id == current.id).limit(1))).scalar_one_or_none()
        )
        if current.is_immutable or is_referenced:
            current.is_immutable = True
        # Bookings and billing snapshots pin a version, so price changes create a new version.
            now = datetime.datetime.now(datetime.timezone.utc)
            cur_eff_from = normalize_utc(current.effective_from) or now
            next_eff = max(now, cur_eff_from + datetime.timedelta(milliseconds=1))
            current.effective_to = next_eff
            new_version = RateCardVersion(rate_card_id=rate_card_id, version_number=current.version_number + 1,
                                          is_immutable=True, effective_from=next_eff)
            ctx.db.add(new_version)
            await ctx.db.flush()
            for rule in rules:
                data = {f: getattr(rule, f) for f in RULE_FIELDS}
                data.update(side=rule.side, vendor_id=rule.vendor_id)
                data["rate_per_unit"] = new_rates.get(rule.id, rule.rate_per_unit)
                ctx.db.add(RateCardRule(rate_card_version_id=new_version.id, **data))
            version_number = new_version.version_number
        else:
            for rule in rules:
                if rule.id in new_rates:
                    rule.rate_per_unit = new_rates[rule.id]
            version_number = current.version_number
        audit_rules = {str(k): str(v) for k, v in new_rates.items()}

    record_audit(ctx.db, ctx.organisation_id, ctx.user_id, "RATE_CARD_RULES_UPDATED", "rate_card", rate_card_id,
                 {"version_number": version_number, "rules": audit_rules})
    await ctx.db.commit()
    return {"status": "success", "version_number": version_number}


@router.get("/billing")
async def list_billing_records(
    status: Optional[BillingStatus] = Query(None),
    customer_id: Optional[uuid.UUID] = Query(None),
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
    ctx: OrgContext = Depends(require_org_any_permission("finance.billing.view", "reports.finance.view")),
):
    """List billing records (pending and invoiced) with customer/duty labels and financial snapshots."""
    scope = await resolve_operational_scope(ctx, ctx.db)
    scope_clause = billing_record_scope_clause(scope, ctx.organisation_id)
    stmt = (
        select(BillingRecord, Client.name, Duty.duty_number)
        .outerjoin(Client, Client.id == BillingRecord.customer_id)
        .outerjoin(Duty, Duty.id == BillingRecord.duty_id)
        .options(selectinload(BillingRecord.snapshot).selectinload(FinancialSnapshot.lines))
        .where(BillingRecord.organisation_id == ctx.organisation_id)
    )
    if scope_clause is not None:
        stmt = stmt.where(scope_clause)
    if status is not None:
        stmt = stmt.where(BillingRecord.status == status)
    if customer_id is not None:
        stmt = stmt.where(BillingRecord.customer_id == customer_id)
    stmt = stmt.order_by(BillingRecord.created_at.desc()).offset(skip).limit(limit)
    rows = (await ctx.db.execute(stmt)).all()

    out = []
    for br, customer_name, duty_number in rows:
        snap = br.snapshot
        out.append({
            "id": br.id,
            "organisation_id": br.organisation_id,
            "customer_id": br.customer_id,
            "customer_name": customer_name,
            "duty_id": br.duty_id,
            "duty_number": duty_number,
            "status": br.status.value if hasattr(br.status, "value") else str(br.status),
            "snapshot_id": br.snapshot_id,
            "invoice_id": br.invoice_id,
            "created_at": br.created_at,
            "updated_at": br.updated_at,
            "snapshot": {
                "id": snap.id,
                "subtotal": snap.subtotal,
                "discount_amount": snap.discount_amount,
                "surcharge_amount": snap.surcharge_amount,
                "taxable_amount": snap.taxable_amount,
                "tax_amount": snap.tax_amount,
                "grand_total": snap.grand_total,
                "currency": snap.currency,
                "is_finalized": snap.is_finalized,
            } if snap else None,
        })
    return out
