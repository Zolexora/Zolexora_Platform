import datetime
import re
import uuid
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

SchemaScope = Literal["ORG_SELF", "PARTNER_CLIENT", "PARTNER_VENDOR"]
PresetType = Literal["PASSENGER_STANDARD", "CARGO_STANDARD", "CUSTOM"]
StandardFieldRule = Literal["REQUIRED", "OPTIONAL", "HIDDEN"]
CustomFieldType = Literal["text", "number", "select", "date", "time", "boolean"]
CustomFieldMode = Literal["CALCULATED", "REQUIRED", "OPTIONAL"]
RateCardRole = Literal["NONE", "DECIDING_FACTOR", "VALUE_STORING", "CALCULATE_VALUE"]

_KEY_RE = re.compile(r"^[a-z][a-z0-9_]{1,63}$")


class CalculationFormula(BaseModel):
    expression: str = Field(..., min_length=1, max_length=1000)
    decimal_places: int = Field(default=2, ge=0, le=6)
    builder_mode: Literal["VISUAL", "FORMULA"] = "VISUAL"
    steps: List[Dict[str, Any]] = Field(default_factory=list)

    @field_validator("expression")
    @classmethod
    def validate_expression(cls, v: str) -> str:
        from app.modules.operations.booking_field_schemas.formula_engine import FormulaError, validate_formula_expression

        cleaned = v.strip()
        try:
            validate_formula_expression(cleaned)
        except FormulaError as exc:
            raise ValueError(str(exc)) from exc
        return cleaned


def _clean_rule_values(values: List[str]) -> List[str]:
    seen: set[str] = set()
    cleaned: List[str] = []
    for raw in values:
        item = str(raw).strip()
        if not item:
            continue
        low = item.lower()
        if low not in seen:
            seen.add(low)
            cleaned.append(item)
    return cleaned


class CustomFieldDefinition(BaseModel):
    key: str = Field(..., min_length=2, max_length=64)
    label: str = Field(..., min_length=1, max_length=120)
    type: CustomFieldType = "text"
    required: bool = False
    field_mode: Optional[CustomFieldMode] = None
    rate_card_role: RateCardRole = "NONE"
    calculation_formula: Optional[CalculationFormula] = None
    use_in_export: bool = True
    allowed: List[str] = Field(default_factory=list)
    not_allowed: List[str] = Field(default_factory=list)
    locked: bool = False

    @field_validator("key")
    @classmethod
    def validate_key(cls, v: str) -> str:
        val = v.strip().lower()
        if not _KEY_RE.match(val):
            raise ValueError(f"Field key '{v}' must start with a letter and contain only lowercase letters, digits, or '_'")
        return val

    @field_validator("label")
    @classmethod
    def validate_label(cls, v: str) -> str:
        val = v.strip()
        if not val:
            raise ValueError("Field label cannot be empty")
        return val

    @field_validator("allowed", "not_allowed")
    @classmethod
    def clean_lists(cls, v: List[str]) -> List[str]:
        return _clean_rule_values(v)

    @model_validator(mode="after")
    def ensure_no_allowed_overlap(self) -> "CustomFieldDefinition":
        # Existing JSON field definitions used `required`; retain them as a safe default.
        if self.field_mode is None:
            self.field_mode = "REQUIRED" if self.required else "OPTIONAL"
        if self.rate_card_role == "NONE" and self.field_mode == "CALCULATED":
            self.rate_card_role = "VALUE_STORING"
        if self.rate_card_role == "VALUE_STORING":
            if self.type != "number":
                raise ValueError(f"Ratecard Value Storing field '{self.label}' must use number type")
            self.field_mode = "CALCULATED"
        elif self.rate_card_role == "CALCULATE_VALUE":
            if self.type not in ("number", "text", "boolean"):
                raise ValueError(f"Calculated field '{self.label}' must use number, text, or boolean type")
            if self.calculation_formula is None or not self.calculation_formula.expression.strip():
                raise ValueError(f"Calculated field '{self.label}' requires a calculation formula")
            if self.field_mode == "CALCULATED":
                self.field_mode = "OPTIONAL"
        elif self.field_mode == "CALCULATED" and self.type != "number":
            raise ValueError(f"Calculated field '{self.label}' must use number type")
        self.required = self.field_mode == "REQUIRED" and self.rate_card_role not in ("VALUE_STORING", "CALCULATE_VALUE")
        allowed_ci = {v.lower(): v for v in self.allowed}
        for blocked in self.not_allowed:
            if blocked.lower() in allowed_ci:
                raise ValueError(
                    f"Field '{self.label}' cannot have '{blocked}' in both allowed and not_allowed"
                )
        return self


class TripCompletionFieldDefinition(BaseModel):
    """A service-defined value collected during trip closeout, never booking creation."""

    key: str = Field(..., min_length=2, max_length=64)
    label: str = Field(..., min_length=1, max_length=120)
    type: CustomFieldType = "text"
    allowed: List[str] = Field(default_factory=list, max_length=100)
    not_allowed: List[str] = Field(default_factory=list, max_length=100)

    @field_validator("key")
    @classmethod
    def validate_key(cls, value: str) -> str:
        cleaned = value.strip().lower()
        if not _KEY_RE.match(cleaned):
            raise ValueError("Completion field keys must use lowercase letters, digits, and underscores")
        return cleaned

    @field_validator("label")
    @classmethod
    def validate_label(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Completion field labels cannot be empty")
        return cleaned

    @field_validator("allowed", "not_allowed")
    @classmethod
    def clean_values(cls, values: List[str]) -> List[str]:
        return _clean_rule_values(values)

    @model_validator(mode="after")
    def validate_choices(self) -> "TripCompletionFieldDefinition":
        allowed = {value.lower() for value in self.allowed}
        if any(value.lower() in allowed for value in self.not_allowed):
            raise ValueError("A completion value cannot be both allowed and not allowed")
        if self.type == "select" and not self.allowed:
            raise ValueError("Select completion fields require at least one allowed value")
        return self


class BookingFieldSchemaUpsert(BaseModel):
    schema_scope: SchemaScope
    partner_id: Optional[uuid.UUID] = None
    schema_name: str = Field(..., min_length=2, max_length=120)
    preset_type: PresetType = "CUSTOM"
    standard_fields: Dict[str, StandardFieldRule] = Field(default_factory=dict)
    custom_fields: List[CustomFieldDefinition] = Field(default_factory=list)
    is_active: bool = True

    @field_validator("schema_name")
    @classmethod
    def normalize_schema_name(cls, v: str) -> str:
        val = v.strip()
        if len(val) < 2:
            raise ValueError("schema_name must be at least 2 characters")
        return val

    @model_validator(mode="after")
    def check_partner_and_unique_keys(self) -> "BookingFieldSchemaUpsert":
        if self.schema_scope in ("PARTNER_CLIENT", "PARTNER_VENDOR") and self.partner_id is None:
            raise ValueError(f"partner_id is required when schema_scope is {self.schema_scope}")
        seen_keys: set[str] = set()
        for f in self.custom_fields:
            if f.key in seen_keys:
                raise ValueError(f"Duplicate custom field key '{f.key}' in schema")
            seen_keys.add(f.key)
        return self


class BookingFieldSchemaResponse(BaseModel):
    id: uuid.UUID
    organisation_id: uuid.UUID
    schema_scope: str
    partner_id: uuid.UUID
    schema_name: str
    preset_type: str
    standard_fields: Dict[str, Any]
    custom_fields: List[Dict[str, Any]]
    is_active: bool
    created_at: datetime.datetime
    updated_at: datetime.datetime

    model_config = {"from_attributes": True}


class RateCardFactorField(BaseModel):
    key: str
    label: str
    type: CustomFieldType = "text"
    source: Literal["DATABASE", "JSONB", "CUSTOM"] = "CUSTOM"
    allowed: List[str] = Field(default_factory=list)
    not_allowed: List[str] = Field(default_factory=list)
    rate_card_role: RateCardRole = "DECIDING_FACTOR"


class ResolvedBookingFieldSchemaResponse(BaseModel):
    schema_name: Optional[str] = None
    client_schema_name: Optional[str] = None
    sp_schema_name: Optional[str] = None
    is_connected_client: bool = False
    standard_fields: Dict[str, StandardFieldRule] = Field(default_factory=dict)
    custom_fields: List[CustomFieldDefinition] = Field(default_factory=list)
    completion_fields: List[TripCompletionFieldDefinition] = Field(default_factory=list)
    deciding_factor_fields: List[RateCardFactorField] = Field(default_factory=list)
    value_storing_fields: List[CustomFieldDefinition] = Field(default_factory=list)
    calculated_fields: List[CustomFieldDefinition] = Field(default_factory=list)


class MasterSheetJsonFieldResponse(BaseModel):
    key: str
    path: str
    label: str
    data_type: str
    field_type: CustomFieldType
    group: Optional[str] = None
    description: Optional[str] = None
    use_in_export: bool = True
    supports_allowed_rules: bool = False
    allowed: List[str] = Field(default_factory=list)
    not_allowed: List[str] = Field(default_factory=list)
    is_array_item: bool = False
    system_managed: bool = False
    service_configurable: bool = False
    rate_card_role: RateCardRole = "NONE"
    calculation_formula: Optional[CalculationFormula] = None


class MasterSheetJsonFieldUpdate(BaseModel):
    key: str = Field(..., min_length=1, max_length=120)
    label: Optional[str] = Field(None, min_length=1, max_length=120)
    use_in_export: bool = True
    allowed: List[str] = Field(default_factory=list)
    not_allowed: List[str] = Field(default_factory=list)
    rate_card_role: RateCardRole = "NONE"
    calculation_formula: Optional[CalculationFormula] = None


class MasterSheetColumnResponse(BaseModel):
    key: str
    label: str
    db_type: str
    field_type: CustomFieldType
    source: Literal["DATABASE", "CUSTOM"]
    use_in_export: bool = True
    supports_allowed_rules: bool = False
    allowed: List[str] = Field(default_factory=list)
    not_allowed: List[str] = Field(default_factory=list)
    field_mode: CustomFieldMode = "OPTIONAL"
    rate_card_role: RateCardRole = "NONE"
    calculation_formula: Optional[CalculationFormula] = None
    service_configurable: bool = False
    service_field_key: Optional[str] = None
    system_managed: bool = False
    json_fields: List[MasterSheetJsonFieldResponse] = Field(default_factory=list)


class MasterSheetDbColumnUpdate(BaseModel):
    key: str = Field(..., min_length=1, max_length=64)
    label: Optional[str] = Field(None, min_length=1, max_length=120)
    use_in_export: bool = True
    allowed: List[str] = Field(default_factory=list)
    not_allowed: List[str] = Field(default_factory=list)
    rate_card_role: RateCardRole = "NONE"
    calculation_formula: Optional[CalculationFormula] = None
    json_fields: List[MasterSheetJsonFieldUpdate] = Field(default_factory=list)


MasterSheetCategory = Literal["PASSENGER", "CARGO"]


class MasterSheetMergedColumn(BaseModel):
    key: str = Field(..., min_length=1, max_length=80)
    label: str = Field(..., min_length=1, max_length=160)
    first_path: str = Field(..., min_length=1, max_length=160)
    separator: str = Field(default=" - ", max_length=32)
    second_path: str = Field(..., min_length=1, max_length=160)
    hide_source_columns: bool = True
    use_in_export: bool = True

    @field_validator("key", "label", "first_path", "second_path")
    @classmethod
    def _strip_non_empty(cls, v: str) -> str:
        val = v.strip()
        if not val:
            raise ValueError("Value cannot be empty")
        return val


class MasterSheetUpsert(BaseModel):
    service_category: MasterSheetCategory = "PASSENGER"
    database_columns: List[MasterSheetDbColumnUpdate] = Field(default_factory=list)
    custom_columns: List[CustomFieldDefinition] = Field(default_factory=list)
    merged_columns: List[MasterSheetMergedColumn] = Field(default_factory=list)


class MasterSheetResponse(BaseModel):
    table_name: str = "bookings"
    service_category: MasterSheetCategory = "PASSENGER"
    columns: List[MasterSheetColumnResponse] = Field(default_factory=list)
    merged_columns: List[MasterSheetMergedColumn] = Field(default_factory=list)
