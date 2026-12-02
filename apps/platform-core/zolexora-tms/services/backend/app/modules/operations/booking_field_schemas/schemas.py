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

_KEY_RE = re.compile(r"^[a-z][a-z0-9_]{1,63}$")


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
        self.required = self.field_mode == "REQUIRED"
        if self.field_mode == "CALCULATED" and self.type != "number":
            raise ValueError(f"Calculated field '{self.label}' must use number type")
        allowed_ci = {v.lower(): v for v in self.allowed}
        for blocked in self.not_allowed:
            if blocked.lower() in allowed_ci:
                raise ValueError(
                    f"Field '{self.label}' cannot have '{blocked}' in both allowed and not_allowed"
                )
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


class ResolvedBookingFieldSchemaResponse(BaseModel):
    schema_name: Optional[str] = None
    client_schema_name: Optional[str] = None
    sp_schema_name: Optional[str] = None
    is_connected_client: bool = False
    standard_fields: Dict[str, StandardFieldRule] = Field(default_factory=dict)
    custom_fields: List[CustomFieldDefinition] = Field(default_factory=list)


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


class MasterSheetJsonFieldUpdate(BaseModel):
    key: str = Field(..., min_length=1, max_length=120)
    label: Optional[str] = Field(None, min_length=1, max_length=120)
    use_in_export: bool = True
    allowed: List[str] = Field(default_factory=list)
    not_allowed: List[str] = Field(default_factory=list)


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
