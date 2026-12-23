import uuid
import datetime
import enum
from decimal import Decimal, ROUND_HALF_UP
from typing import Dict, Any, Tuple
from zoneinfo import ZoneInfo

_IST = ZoneInfo("Asia/Kolkata")
from sqlalchemy.ext.asyncio import AsyncSession
from fastapi import HTTPException, status

from app.modules.operations.bookings.models import Booking
from app.modules.operations.duties.models import Duty
from app.modules.operations.trips.models import Trip
from app.modules.finance.billing.models import (
    RateCardVersion, RateCardRule, RateRuleType,
    FinancialSnapshot, FinancialSnapshotLine
)

class FinancialEngine:
    @staticmethod
    def _round(value: Decimal) -> Decimal:
        """Central rounding policy: round to 2 decimal places using HALF_UP."""
        return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

    @classmethod
    def _json_safe(cls, value: Any) -> Any:
        """Convert Decimal, datetime/date, UUID, and Enum values into JSON-serializable primitives."""
        if isinstance(value, Decimal):
            return str(value)
        if isinstance(value, (datetime.datetime, datetime.date)):
            return value.isoformat()
        if isinstance(value, uuid.UUID):
            return str(value)
        if isinstance(value, enum.Enum):
            return value.value
        if isinstance(value, dict):
            return {str(k): cls._json_safe(v) for k, v in value.items()}
        if isinstance(value, (list, tuple)):
            return [cls._json_safe(v) for v in value]
        return value

    @staticmethod
    def extract_operational_facts(
        duty: Duty, trip: Trip | None, booking: Booking | None = None, vendor_id: uuid.UUID | None = None,
        vehicle_type: str | None = None,
    ) -> Dict[str, Any]:
        """Extract deterministic operational facts from a completed duty/trip."""
        facts = {
            "duty_id": str(duty.id),
            "trip_id": str(trip.id) if trip else None,
            "distance_km": Decimal("0.0"),
            "duration_hours": Decimal("0.0"),
            "waiting_minutes": Decimal("0.0"),
            "toll_amount": Decimal("0.0"),
            "tolls": [],
            "parking_amount": Decimal("0.0"),
            "fuel_amount": Decimal("0.0"),
            "booking_type": None,
            "service_type": None,
            "vehicle_type": vehicle_type,
            "vendor_id": str(vendor_id) if vendor_id else None,
            "pickup_zone": None,
            "drop_zone": None,
            "duty_start_time": None,
            "weekday": None,
            "passenger_count": Decimal("0"),
            "cargo_weight_kg": Decimal("0"),
            "stop_count": Decimal("0"),
            "custom_fields": {},
            "booking_record": {},
            "cancelled": False,
        }

        if booking:
            facts["booking_type"] = str(getattr(booking.booking_type, "value", booking.booking_type))
            facts["service_type"] = str(getattr(booking.service_type, "value", booking.service_type))
            facts["duty_start_time"] = booking.duty_start_time
            if booking.duty_start_time:
                dt = booking.duty_start_time
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=datetime.timezone.utc)
                facts["weekday"] = dt.astimezone(_IST).weekday()
            requirements = booking.vehicle_requirements if isinstance(booking.vehicle_requirements, dict) else {}
            facts["vehicle_type"] = vehicle_type or requirements.get("vehicle_type") or requirements.get("type")
            facts["pickup_zone"] = requirements.get("pickup_zone")
            facts["drop_zone"] = requirements.get("drop_zone")
            ri = booking.route_info if isinstance(booking.route_info, dict) else {}
            pax_list = ri.get("passengers") if isinstance(ri.get("passengers"), list) else []
            cargo_items = ri.get("cargo_items") if isinstance(ri.get("cargo_items"), list) else []
            pax_count = len(pax_list) if pax_list else (ri.get("count") or ri.get("passenger_count") or 0)
            cargo_weight = (
                sum(
                    (Decimal(str(i.get("weight_kg") or 0)) for i in cargo_items if isinstance(i, dict)),
                    Decimal("0"),
                )
                if cargo_items
                else Decimal(str(ri.get("weight_kg") or 0))
            )
            facts["passenger_count"] = Decimal(str(pax_count))
            facts["cargo_weight_kg"] = cargo_weight
            facts["stop_count"] = Decimal(str(len(booking.stops or [])))
            facts["custom_fields"] = booking.custom_fields if isinstance(booking.custom_fields, dict) else {}
            facts["booking_record"] = {
                "customer_id": str(booking.customer_id) if booking.customer_id else None,
                "booking_type": facts["booking_type"],
                "service_type": facts["service_type"],
                "duty_start_time": booking.duty_start_time.isoformat() if booking.duty_start_time else None,
                "duty_end_time": booking.duty_end_time.isoformat() if booking.duty_end_time else None,
                "route_info": ri,
                "vehicle_requirements": requirements,
                "driver_requirements": booking.driver_requirements if isinstance(booking.driver_requirements, dict) else {},
                "operational_instructions": booking.operational_instructions,
                "eway_bill_number": booking.eway_bill_number,
                "escort_required": booking.escort_required,
                "source": booking.source,
                "custom_fields": facts["custom_fields"],
            }
        
        if trip:
            if trip.total_distance_km is not None:
                facts["distance_km"] = Decimal(str(trip.total_distance_km))
            elif trip.start_odometer is not None and trip.end_odometer is not None:
                facts["distance_km"] = Decimal(str(trip.end_odometer - trip.start_odometer))
            
            if trip.start_timestamp and trip.end_timestamp:
                delta = trip.end_timestamp - trip.start_timestamp
                facts["duration_hours"] = Decimal(str(delta.total_seconds() / 3600))
                
            facts["waiting_minutes"] = Decimal(str(trip.waiting_minutes))
            facts["toll_amount"] = Decimal(str(trip.toll_amount))
            raw_tolls = getattr(trip, "tolls", None) or []
            facts["tolls"] = [
                {
                    "toll_name": str(t.get("toll_name", "")).strip(),
                    "amount": Decimal(str(t.get("amount", 0))),
                    **({"crossed_at": t["crossed_at"]} if t.get("crossed_at") else {}),
                    **({"receipt_url": t["receipt_url"]} if t.get("receipt_url") else {}),
                    **({"notes": t["notes"]} if t.get("notes") else {}),
                }
                for t in raw_tolls
                if isinstance(t, dict) and str(t.get("toll_name", "")).strip()
            ]
            facts["parking_amount"] = Decimal(str(trip.parking_amount))
            facts["fuel_amount"] = Decimal(str(trip.fuel_amount))
            
        return facts

    @classmethod
    def evaluate_rule(cls, rule: RateCardRule, facts: Dict[str, Any], current_subtotal: Decimal, current_taxable: Decimal) -> Tuple[Decimal, Decimal, str]:
        """
        Evaluates a single rule and returns (amount, quantity, unit_str).
        """
        amount = Decimal("0.0")
        qty = Decimal("1.0")
        unit = "Fixed"
        
        rule_type = rule.rule_type
        
        if rule_type == RateRuleType.FIXED_TRIP:
            amount = rule.base_amount
            qty = Decimal("1.0")
            unit = "Trip"
            
        elif rule_type == RateRuleType.PER_KM:
            distance = facts["distance_km"]
            # Apply included quantity logic
            chargeable_dist = max(Decimal("0.0"), distance - rule.quantity_included)
            amount = rule.base_amount + (chargeable_dist * rule.rate_per_unit)
            qty = distance
            unit = "KM"

        elif rule_type == RateRuleType.SLAB_KM:
            conditions = rule.conditions if isinstance(rule.conditions, dict) else {}
            distance = facts["distance_km"]
            slab_start = Decimal(str(conditions.get("slab_min_km", 0)))
            raw_end = conditions.get("slab_max_km")
            slab_end = Decimal(str(raw_end)) if raw_end is not None else distance
            qty = max(Decimal("0"), min(distance, slab_end) - slab_start)
            amount = qty * rule.rate_per_unit
            if slab_start == 0:
                amount += rule.base_amount
            unit = "KM"
            
        elif rule_type == RateRuleType.EXTRA_KM:
            distance = facts["distance_km"]
            if distance > rule.quantity_included:
                chargeable = distance - rule.quantity_included
                amount = chargeable * rule.rate_per_unit
                qty = chargeable
                unit = "KM"
            else:
                qty = Decimal("0.0")
                
        elif rule_type == RateRuleType.PER_HOUR:
            hours = facts["duration_hours"]
            chargeable_hours = max(Decimal("0.0"), hours - rule.quantity_included)
            amount = rule.base_amount + (chargeable_hours * rule.rate_per_unit)
            qty = hours
            unit = "Hour"
            
        elif rule_type == RateRuleType.EXTRA_HOUR:
            hours = facts["duration_hours"]
            if hours > rule.quantity_included:
                chargeable = hours - rule.quantity_included
                amount = chargeable * rule.rate_per_unit
                qty = chargeable
                unit = "Hour"
            else:
                qty = Decimal("0.0")
                
        elif rule_type == RateRuleType.WAITING_CHARGE:
            # Assuming rate_per_unit is per hour. waiting is in minutes.
            wait_hours = facts["waiting_minutes"] / Decimal("60.0")
            chargeable_wait = max(Decimal("0.0"), wait_hours - rule.quantity_included)
            amount = chargeable_wait * rule.rate_per_unit
            qty = wait_hours
            unit = "Hour"
            
        elif rule_type == RateRuleType.TOLL:
            # Pass-through or fixed
            amount = facts["toll_amount"] if facts["toll_amount"] > 0 else rule.base_amount
            qty = Decimal("1.0")
            unit = "Fixed"
            
        elif rule_type == RateRuleType.PARKING:
            amount = facts["parking_amount"] if facts["parking_amount"] > 0 else rule.base_amount
            qty = Decimal("1.0")
            unit = "Fixed"

        elif rule_type == RateRuleType.ADDITIONAL_STOP:
            stops = facts["stop_count"]
            qty = max(Decimal("0"), stops - rule.quantity_included)
            amount = qty * rule.rate_per_unit
            unit = "Stop"

        elif rule_type == RateRuleType.MINIMUM_CHARGE:
            amount = max(Decimal("0"), rule.base_amount - current_subtotal)
            qty = Decimal("1") if amount else Decimal("0")
            unit = "Minimum"

        elif rule_type in (RateRuleType.NIGHT_SURCHARGE, RateRuleType.AIRPORT_SURCHARGE, RateRuleType.DRIVER_ALLOWANCE):
            amount = rule.base_amount or rule.rate_per_unit
            qty = Decimal("1")
            unit = "Fixed"

        elif rule_type == RateRuleType.CANCELLATION_FEE:
            amount = rule.base_amount if facts.get("cancelled") else Decimal("0")
            qty = Decimal("1") if facts.get("cancelled") else Decimal("0")
            unit = "Fixed"

        elif rule_type == RateRuleType.CUSTOM_ADJUSTMENT:
            if rule.is_percentage:
                amount = current_subtotal * (rule.percentage_value / Decimal("100"))
                qty = rule.percentage_value
                unit = "%"
            else:
                amount = rule.base_amount
                unit = "Fixed"
            
        elif rule_type in [RateRuleType.PERCENTAGE_SURCHARGE]:
            amount = current_subtotal * (rule.percentage_value / Decimal("100.0"))
            qty = rule.percentage_value
            unit = "%"
            
        elif rule_type in [RateRuleType.PERCENTAGE_DISCOUNT]:
            discount_cap = max(Decimal("0.0"), current_taxable)
            amount = min(discount_cap, current_subtotal * (rule.percentage_value / Decimal("100.0")))
            qty = rule.percentage_value
            unit = "%"
            
        elif rule_type in [RateRuleType.TAX_CGST, RateRuleType.TAX_SGST, RateRuleType.TAX_IGST]:
            amount = current_taxable * (rule.percentage_value / Decimal("100.0"))
            qty = rule.percentage_value
            unit = "%"
            
        else:
            # Default fallback for custom or unhandled types
            if rule.is_percentage:
                amount = current_subtotal * (rule.percentage_value / Decimal("100.0"))
                qty = rule.percentage_value
                unit = "%"
            else:
                amount = rule.base_amount
                qty = Decimal("1.0")
                unit = "Fixed"
                
        return cls._round(amount), cls._round(qty), unit

    @staticmethod
    def rule_matches(rule: RateCardRule, facts: Dict[str, Any]) -> bool:
        conditions = rule.conditions if isinstance(rule.conditions, dict) else {}
        exact_fields = ("booking_type", "service_type", "vehicle_type", "vendor_id", "pickup_zone", "drop_zone", "weekday")
        for field in exact_fields:
            expected = conditions.get(field)
            if expected is None:
                continue
            actual = facts.get(field)
            if isinstance(expected, list):
                if str(actual).casefold() not in {str(opt).casefold() for opt in expected}:
                    return False
            elif str(actual).casefold() != str(expected).casefold():
                return False
        if rule.rule_type == RateRuleType.SLAB_KM:
            slab_min = conditions.get("slab_min_km")
            if slab_min is not None and Decimal(str(facts.get("distance_km", 0))) < Decimal(str(slab_min)):
                return False
        ranges = (
            ("min_distance_km", "distance_km", ">="), ("max_distance_km", "distance_km", "<="),
            ("min_duration_hours", "duration_hours", ">="), ("max_duration_hours", "duration_hours", "<="),
            ("min_passenger_count", "passenger_count", ">="), ("max_passenger_count", "passenger_count", "<="),
            ("min_cargo_weight_kg", "cargo_weight_kg", ">="), ("max_cargo_weight_kg", "cargo_weight_kg", "<="),
            ("min_stops", "stop_count", ">="), ("max_stops", "stop_count", "<="),
        )
        for key, fact, operator in ranges:
            value = conditions.get(key)
            if value is None:
                continue
            expected = Decimal(str(value))
            actual = Decimal(str(facts.get(fact, 0)))
            if operator == ">=" and actual < expected:
                return False
            if operator == "<=" and actual > expected:
                return False
        custom_conditions = conditions.get("custom_fields")
        if custom_conditions:
            if not isinstance(custom_conditions, dict):
                return False
            from app.modules.operations.booking_field_schemas.formula_engine import _resolve_path
            custom_values = facts.get("custom_fields") if isinstance(facts.get("custom_fields"), dict) else {}
            record_values = facts.get("booking_record") if isinstance(facts.get("booking_record"), dict) else {}
            for field_key, expected in custom_conditions.items():
                actual = custom_values.get(field_key)
                if actual is None and record_values:
                    actual = _resolve_path(record_values, field_key)
                expected_opts = expected if isinstance(expected, list) else [expected]
                actual_items = actual if isinstance(actual, list) else [actual]
                if not any(
                    str(item).casefold() == str(opt).casefold()
                    for item in actual_items if item is not None
                    for opt in expected_opts
                ):
                    return False
        time_from = conditions.get("time_from")
        time_to = conditions.get("time_to")
        duty_start = facts.get("duty_start_time")
        if (time_from or time_to) and duty_start:
            dt = duty_start if duty_start.tzinfo is not None else duty_start.replace(tzinfo=datetime.timezone.utc)
            local_time = dt.astimezone(_IST).timetz().replace(tzinfo=None)
            start = datetime.time.fromisoformat(time_from) if time_from else None
            end = datetime.time.fromisoformat(time_to) if time_to else None
            if start and end and start > end:
                if not (local_time >= start or local_time <= end):
                    return False
            elif (start and local_time < start) or (end and local_time > end):
                return False
        return True

    @staticmethod
    def rule_specificity(rule: RateCardRule) -> int:
        """Count constraints so a narrowly targeted rule wins a priority tie."""
        conditions = rule.conditions if isinstance(rule.conditions, dict) else {}
        exact_fields = ("booking_type", "service_type", "vehicle_type", "vendor_id", "pickup_zone", "drop_zone", "weekday")
        range_fields = (
            "min_distance_km", "max_distance_km", "min_duration_hours", "max_duration_hours",
            "min_passenger_count", "max_passenger_count", "min_cargo_weight_kg", "max_cargo_weight_kg",
            "min_stops", "max_stops", "time_from", "time_to", "slab_min_km", "slab_max_km",
        )
        custom_fields = conditions.get("custom_fields")
        custom_count = len(custom_fields) if isinstance(custom_fields, dict) else 0
        return sum(conditions.get(field) is not None for field in (*exact_fields, *range_fields)) + custom_count

    @classmethod
    def resolve_rule_conflicts(cls, rules: list[RateCardRule], facts: Dict[str, Any]) -> list[RateCardRule]:
        """Keep stackable matches and one deterministic winner for every exclusive group."""
        matches = [rule for rule in rules if cls.rule_matches(rule, facts)]
        selected = [rule for rule in matches if getattr(rule, "application_mode", "STACK") == "STACK"]
        exclusive_groups: Dict[str, list[RateCardRule]] = {}
        for rule in matches:
            if getattr(rule, "application_mode", "STACK") == "EXCLUSIVE":
                group_key = rule.conflict_group or "__ungrouped__"
                if (
                    group_key == "BASE_RATE"
                    and isinstance(rule.conditions, dict)
                    and isinstance(rule.conditions.get("output_field_key"), str)
                    and rule.conditions["output_field_key"]
                ):
                    group_key = f"BASE_RATE:{rule.conditions['output_field_key']}"
                exclusive_groups.setdefault(group_key, []).append(rule)
        for group_rules in exclusive_groups.values():
            selected.append(min(
                group_rules,
                key=lambda rule: (
                    -(getattr(rule, "priority", 0) or 0),
                    -cls.rule_specificity(rule),
                    rule.sequence or 0,
                    str(rule.id),
                ),
            ))
        return sorted(selected, key=lambda rule: (rule.sequence or 0, str(rule.id)))

    @classmethod
    def _calculate_totals(cls, rules: list[RateCardRule], facts: Dict[str, Any]) -> Dict[str, Any]:
        subtotal = Decimal("0")
        taxable = Decimal("0")
        discount = Decimal("0")
        surcharge = Decimal("0")
        tax = Decimal("0")
        lines: list[dict[str, Any]] = []
        for rule in rules:
            amount, quantity, unit = cls.evaluate_rule(rule, facts, subtotal, taxable)
            if quantity == 0 and amount == 0:
                continue
            is_tax = rule.rule_type in (RateRuleType.TAX_CGST, RateRuleType.TAX_SGST, RateRuleType.TAX_IGST)
            description = rule.name
            if rule.rule_type == RateRuleType.TOLL and facts.get("tolls"):
                plaza_breakdown = ", ".join(
                    f"{item['toll_name']}: ₹{cls._round(item['amount'])}"
                    for item in facts["tolls"]
                )
                description = f"{rule.name} ({plaza_breakdown})"
            lines.append({
                "rule_id": rule.id,
                "description": description,
                "rule_type": rule.rule_type,
                "quantity": quantity,
                "unit": unit,
                "unit_rate": rule.percentage_value if (
                    rule.rule_type in (
                        RateRuleType.PERCENTAGE_DISCOUNT, RateRuleType.PERCENTAGE_SURCHARGE,
                        RateRuleType.TAX_CGST, RateRuleType.TAX_SGST, RateRuleType.TAX_IGST,
                    )
                    or (rule.rule_type == RateRuleType.CUSTOM_ADJUSTMENT and rule.is_percentage)
                ) else rule.rate_per_unit,
                "amount": amount,
                "is_tax": is_tax,
                "output_field_key": (
                    rule.conditions.get("output_field_key")
                    if isinstance(rule.conditions, dict) and isinstance(rule.conditions.get("output_field_key"), str)
                    else None
                ),
            })
            if rule.rule_type == RateRuleType.PERCENTAGE_DISCOUNT:
                discount += amount
                taxable -= amount
            elif is_tax:
                tax += amount
            elif rule.rule_type == RateRuleType.PERCENTAGE_SURCHARGE:
                surcharge += amount
                taxable += amount
            else:
                subtotal += amount
                taxable += amount
        return {
            "subtotal": subtotal,
            "discount_amount": discount,
            "surcharge_amount": surcharge,
            "taxable_amount": taxable,
            "tax_amount": tax,
            "grand_total": subtotal + surcharge - discount + tax,
            "lines": lines,
        }

    @classmethod
    def calculated_output_fields(cls, totals: Dict[str, Any]) -> Dict[str, Decimal]:
        """Sum rule amounts by their selected booking custom-field destination."""
        values: Dict[str, Decimal] = {}
        for line in totals["lines"]:
            field_key = line.get("output_field_key")
            if field_key:
                values[field_key] = cls._round(values.get(field_key, Decimal("0")) + line["amount"])
        return values

    @classmethod
    def evaluate_pair(cls, rate_card_version: RateCardVersion, facts: Dict[str, Any]) -> Dict[str, Any]:
        """Preview client charges and all matching vendor costs without saving snapshots."""
        rules = list(rate_card_version.rules)
        customer_rules = cls.resolve_rule_conflicts(
            [rule for rule in rules if getattr(rule, "side", "CUSTOMER") == "CUSTOMER"], facts
        )
        customer = cls._calculate_totals(customer_rules, facts) if customer_rules else None
        if customer:
            customer["calculated_fields"] = cls.calculated_output_fields(customer)
        vendor_ids = sorted({rule.vendor_id for rule in rules if rule.side == "VENDOR" and rule.vendor_id}, key=str)
        vendors = []
        for vendor_id in vendor_ids:
            vendor_facts = {**facts, "vendor_id": str(vendor_id)}
            vendor_rules = cls.resolve_rule_conflicts(
                [rule for rule in rules if rule.side == "VENDOR" and rule.vendor_id == vendor_id], vendor_facts
            )
            if vendor_rules:
                cost = cls._calculate_totals(vendor_rules, vendor_facts)
                cost["calculated_fields"] = cls.calculated_output_fields(cost)
                margin = customer["grand_total"] - cost["grand_total"] if customer else None
                vendors.append({"vendor_id": vendor_id, "cost": cost, "gross_margin": margin})
        return {"customer": customer, "vendors": vendors}

    @classmethod
    async def calculate_snapshot(
        cls, 
        db: AsyncSession, 
        duty: Duty, 
        trip: Trip | None, 
        rate_card_version: RateCardVersion,
        user_id: uuid.UUID | None = None,
        *, side: str = "CUSTOMER", vendor_id: uuid.UUID | None = None,
        booking: Booking | None = None, currency: str = "INR", vehicle_type: str | None = None,
        pricing_run_id: uuid.UUID | None = None,
        master_sheet_cache: Dict[tuple[uuid.UUID, str], Any] | None = None,
    ) -> FinancialSnapshot:
        """
        Evaluate a duty against a rate card version to produce a deterministic FinancialSnapshot.
        """
        if side not in ("CUSTOMER", "VENDOR"):
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Invalid rate schedule side")
        if side == "VENDOR" and vendor_id is None:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="A vendor is required to calculate vendor rates")
        facts = cls.extract_operational_facts(duty, trip, booking, vendor_id, vehicle_type)
        
        # Lock in rules ordered by sequence
        rules = cls.resolve_rule_conflicts(
            [rule for rule in rate_card_version.rules
             if getattr(rule, "side", "CUSTOMER") == side
             and (side == "CUSTOMER" or rule.vendor_id == vendor_id)],
            facts,
        )
        if not rules:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=f"No {side.lower()} rate schedule matches this booking")
        
        snapshot = FinancialSnapshot(
            organisation_id=duty.organisation_id,
            booking_id=duty.booking_id,
            duty_id=duty.id,
            trip_id=trip.id if trip else None,
            rate_card_version_id=rate_card_version.id,
            side=side,
            pricing_run_id=pricing_run_id or uuid.uuid4(),
            vendor_id=vendor_id if side == "VENDOR" else None,
            operational_inputs=cls._json_safe(facts),
            currency=currency,
            is_finalized=False,
            created_by_user_id=user_id
        )
        
        totals = cls._calculate_totals(rules, facts)
        for field in ("subtotal", "discount_amount", "surcharge_amount", "taxable_amount", "tax_amount", "grand_total"):
            setattr(snapshot, field, totals[field])
        snapshot.lines = [
            FinancialSnapshotLine(**{key: value for key, value in line.items() if key != "output_field_key"})
            for line in totals["lines"]
        ]
        if booking and side == "CUSTOMER":
            calculated_fields = cls.calculated_output_fields(totals)
            if calculated_fields:
                booking.custom_fields = {
                    **(booking.custom_fields if isinstance(booking.custom_fields, dict) else {}),
                    **{field_key: float(amount) for field_key, amount in calculated_fields.items()},
                }
            from app.modules.operations.booking_field_schemas.master_sheet import (
                apply_master_sheet_calculations_from_sheet,
                get_master_sheet,
            )
            calc_payload = {
                "duty_start_time": booking.duty_start_time,
                "duty_end_time": booking.duty_end_time,
                "route_info": booking.route_info if isinstance(booking.route_info, dict) else {},
                "vehicle_requirements": booking.vehicle_requirements if isinstance(booking.vehicle_requirements, dict) else {},
                "driver_requirements": booking.driver_requirements if isinstance(booking.driver_requirements, dict) else {},
                "custom_fields": booking.custom_fields if isinstance(booking.custom_fields, dict) else {},
            }
            service_cat = booking.service_type.value if hasattr(booking.service_type, "value") else str(booking.service_type or "PASSENGER")
            cache_key = (duty.organisation_id, service_cat)
            master_sheet = master_sheet_cache.get(cache_key) if master_sheet_cache is not None else None
            if master_sheet is None:
                master_sheet = await get_master_sheet(db, duty.organisation_id, category=service_cat)
                if master_sheet_cache is not None:
                    master_sheet_cache[cache_key] = master_sheet
            booking.custom_fields = apply_master_sheet_calculations_from_sheet(master_sheet, calc_payload)
        
        db.add(snapshot)
        await db.flush()
        
        return snapshot
