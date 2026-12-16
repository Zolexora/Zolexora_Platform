import { apiClient } from '../../lib/api';
import type { TripCompletionFieldDefinition } from '../../types';

export type SchemaScope = 'ORG_SELF' | 'PARTNER_CLIENT' | 'PARTNER_VENDOR';
export type PresetType = 'PASSENGER_STANDARD' | 'CARGO_STANDARD' | 'CUSTOM';
export type StandardFieldRule = 'REQUIRED' | 'OPTIONAL' | 'HIDDEN';
export type CustomFieldType = 'text' | 'number' | 'select' | 'date' | 'time' | 'boolean';
export type CustomFieldMode = 'CALCULATED' | 'REQUIRED' | 'OPTIONAL';
export type RateCardRole = 'NONE' | 'DECIDING_FACTOR' | 'VALUE_STORING' | 'CALCULATE_VALUE';

export interface FormulaStep {
  op: 'ADD' | 'SUBTRACT' | 'MULTIPLY' | 'DIVIDE' | 'PERCENT_OF' | 'ADD_PERCENT';
  operandType: 'COLUMN' | 'CONSTANT';
  value: string;
}

export interface CalculationFormula {
  expression: string;
  decimal_places: number;
  builder_mode: 'VISUAL' | 'FORMULA';
  steps?: FormulaStep[];
}

export interface CustomFieldDefinition {
  key: string;
  label: string;
  type: CustomFieldType;
  required: boolean;
  field_mode?: CustomFieldMode;
  rate_card_role?: RateCardRole;
  calculation_formula?: CalculationFormula | null;
  use_in_export?: boolean;
  allowed: string[];
  not_allowed: string[];
  locked?: boolean;
}

export type MasterSheetCategory = 'PASSENGER' | 'CARGO';

export interface MasterSheetJsonField {
  key: string;
  path: string;
  label: string;
  data_type: string;
  field_type: CustomFieldType;
  group?: string | null;
  description?: string | null;
  use_in_export: boolean;
  supports_allowed_rules: boolean;
  allowed: string[];
  not_allowed: string[];
  is_array_item: boolean;
  system_managed: boolean;
  service_configurable?: boolean;
  rate_card_role?: RateCardRole;
  calculation_formula?: CalculationFormula | null;
}

export interface MasterSheetJsonFieldUpdate {
  key: string;
  label?: string;
  use_in_export: boolean;
  allowed: string[];
  not_allowed: string[];
  rate_card_role?: RateCardRole;
  calculation_formula?: CalculationFormula | null;
}

export interface MasterSheetColumn {
  key: string;
  label: string;
  db_type: string;
  field_type: CustomFieldType;
  source: 'DATABASE' | 'CUSTOM';
  use_in_export: boolean;
  supports_allowed_rules: boolean;
  allowed: string[];
  not_allowed: string[];
  field_mode: CustomFieldMode;
  rate_card_role?: RateCardRole;
  calculation_formula?: CalculationFormula | null;
  service_configurable: boolean;
  service_field_key?: string | null;
  system_managed: boolean;
  json_fields?: MasterSheetJsonField[];
}

export interface MasterSheetMergedColumn {
  key: string;
  label: string;
  first_path: string;
  separator: string;
  second_path: string;
  hide_source_columns: boolean;
  use_in_export: boolean;
}

export interface MasterSheetResponse {
  table_name: string;
  service_category?: MasterSheetCategory;
  columns: MasterSheetColumn[];
  merged_columns?: MasterSheetMergedColumn[];
}

export interface MasterSheetDbColumnUpdate {
  key: string;
  label?: string;
  use_in_export: boolean;
  allowed: string[];
  not_allowed: string[];
  rate_card_role?: RateCardRole;
  calculation_formula?: CalculationFormula | null;
  json_fields?: MasterSheetJsonFieldUpdate[];
}

export interface MasterSheetUpsert {
  service_category?: MasterSheetCategory;
  database_columns: MasterSheetDbColumnUpdate[];
  custom_columns: Omit<CustomFieldDefinition, 'locked'>[];
  merged_columns?: MasterSheetMergedColumn[];
}

export interface RateCardFactorField {
  key: string;
  label: string;
  type: CustomFieldType;
  source: 'DATABASE' | 'JSONB' | 'CUSTOM';
  allowed: string[];
  not_allowed: string[];
  rate_card_role: RateCardRole;
}

export interface BookingFieldSchema {
  id: string;
  organisation_id: string;
  schema_scope: SchemaScope;
  partner_id: string;
  schema_name: string;
  preset_type: PresetType;
  standard_fields: Record<string, StandardFieldRule>;
  custom_fields: CustomFieldDefinition[];
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface BookingFieldSchemaUpsert {
  schema_scope: SchemaScope;
  partner_id?: string | null;
  schema_name: string;
  preset_type: PresetType;
  standard_fields: Record<string, StandardFieldRule>;
  custom_fields: Omit<CustomFieldDefinition, 'locked'>[];
  is_active?: boolean;
}

export interface ResolvedBookingFieldSchema {
  schema_name: string | null;
  client_schema_name: string | null;
  sp_schema_name: string | null;
  is_connected_client: boolean;
  standard_fields: Record<string, StandardFieldRule>;
  custom_fields: CustomFieldDefinition[];
  completion_fields: TripCompletionFieldDefinition[];
  deciding_factor_fields?: RateCardFactorField[];
  value_storing_fields?: CustomFieldDefinition[];
  calculated_fields?: CustomFieldDefinition[];
}

export const PRESET_DEFAULTS: Record<PresetType, Record<string, StandardFieldRule>> = {
  PASSENGER_STANDARD: {
    eway_bill_number: 'HIDDEN',
    eway_bill_valid_until: 'HIDDEN',
    escort_required: 'OPTIONAL',
    operational_instructions: 'OPTIONAL',
  },
  CARGO_STANDARD: {
    escort_required: 'HIDDEN',
    eway_bill_number: 'REQUIRED',
    operational_instructions: 'OPTIONAL',
  },
  CUSTOM: {},
};

export const STANDARD_FIELD_LABELS: Record<string, string> = {
  duty_start_time: 'Duty start time',
  duty_end_time: 'Duty end time',
  route_info: 'Route & Passenger / Cargo',
  intermediate_stops: 'Intermediate stops',
  vehicle_requirements: 'Vehicle requirements',
  driver_requirements: 'Driver requirements',
  operational_instructions: 'Operational instructions',
  eway_bill_number: 'E-Way Bill Number',
  eway_bill_valid_until: 'E-Way Bill validity',
  escort_required: 'Escort requirement',
  escort_guard_name: 'Escort guard name',
  boarding_pin: 'Boarding PIN',
};

export const SERVICE_BOOKING_FIELD_KEYS = [
  'duty_start_time',
  'duty_end_time',
  'route_info',
  'intermediate_stops',
  'vehicle_requirements',
  'driver_requirements',
  'operational_instructions',
  'eway_bill_number',
  'eway_bill_valid_until',
  'escort_required',
  'escort_guard_name',
  'boarding_pin',
] as const;

export const SERVICE_BOOKING_FIELD_GROUPS = [
  {
    label: 'Schedule & Route',
    fields: ['duty_start_time', 'duty_end_time', 'route_info'],
  },
  {
    label: 'Operations',
    fields: ['intermediate_stops', 'vehicle_requirements', 'driver_requirements', 'operational_instructions'],
  },
  {
    label: 'Compliance & Safety',
    fields: ['eway_bill_number', 'eway_bill_valid_until', 'escort_required', 'escort_guard_name', 'boarding_pin'],
  },
] as const;

export const STANDARD_FIELD_DESCRIPTIONS: Record<string, string> = {
  duty_start_time: 'Scheduled duty start date and time.',
  duty_end_time: 'Planned duty end date and time.',
  route_info: 'Pickup/drop addresses and passenger or cargo items.',
  intermediate_stops: 'Extra pickup and drop waypoints.',
  vehicle_requirements: 'Vehicle type, capacity, body, and AC needs.',
  driver_requirements: 'Licence, language, uniform, and badge needs.',
  operational_instructions: 'Dispatcher notes and special handling.',
  eway_bill_number: 'GST e-Way Bill reference for cargo bookings.',
  eway_bill_valid_until: 'Expiry timestamp for the e-Way Bill.',
  escort_required: 'Passenger escort requirement.',
  escort_guard_name: 'Assigned security escort guard name.',
  boarding_pin: 'Passenger OTP/PIN verified at pickup.',
};

export function parseCommaValues(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const val = part.trim();
    if (!val) continue;
    const low = val.toLowerCase();
    if (!seen.has(low)) {
      seen.add(low);
      out.push(val);
    }
  }
  return out;
}

export function findRuleOverlap(allowed: string[], notAllowed: string[]): string[] {
  const allowedSet = new Set(allowed.map((v) => v.toLowerCase()));
  return notAllowed.filter((v) => allowedSet.has(v.toLowerCase()));
}

export function getFieldMode(field: CustomFieldDefinition): CustomFieldMode {
  return field.field_mode ?? (field.required ? 'REQUIRED' : 'OPTIONAL');
}

export function isAutoComputedField(field: CustomFieldDefinition): boolean {
  return (
    getFieldMode(field) === 'CALCULATED' ||
    field.rate_card_role === 'VALUE_STORING' ||
    field.rate_card_role === 'CALCULATE_VALUE'
  );
}

export function validateSchemaDraft(
  schemaName: string,
  fields: CustomFieldDefinition[]
): string | null {
  if (schemaName.trim().length < 2) {
    return 'Schema Name is required (at least 2 characters).';
  }
  const seenKeys = new Set<string>();
  for (const f of fields) {
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(f.key)) {
      return `Invalid field key "${f.key}". Use lowercase letters, digits, or '_' starting with a letter.`;
    }
    if (!f.label.trim()) {
      return `Field label is required for "${f.key}".`;
    }
    if ((getFieldMode(f) === 'CALCULATED' || f.rate_card_role === 'VALUE_STORING') && f.type !== 'number') {
      return `Ratecard Value Storing field "${f.label}" must use Number type.`;
    }
    if (f.rate_card_role === 'CALCULATE_VALUE' && !f.calculation_formula?.expression?.trim()) {
      return `Calculated field "${f.label}" requires a calculation formula.`;
    }
    if (seenKeys.has(f.key)) {
      return `Duplicate custom field key "${f.key}".`;
    }
    seenKeys.add(f.key);
    const overlap = findRuleOverlap(f.allowed, f.not_allowed);
    if (overlap.length > 0) {
      return `"${f.label}" has overlapping values in Allowed and Not Allowed: ${overlap.join(', ')}`;
    }
  }
  return null;
}

export function validateCustomFieldValues(
  fields: CustomFieldDefinition[],
  values: Record<string, string>
): string | null {
  for (const f of fields) {
    if (isAutoComputedField(f)) continue;
    const raw = (values[f.key] ?? '').trim();
    if (getFieldMode(f) === 'REQUIRED' && !raw) {
      return `"${f.label}" is required.`;
    }
    if (!raw) continue;
    const low = raw.toLowerCase();
    if (f.not_allowed.some((b) => b.toLowerCase() === low)) {
      return `Value "${raw}" is not allowed for "${f.label}".`;
    }
    if (f.allowed.length > 0 && !f.allowed.some((a) => a.toLowerCase() === low)) {
      return `Value "${raw}" for "${f.label}" must be one of: ${f.allowed.join(', ')}.`;
    }
  }
  return null;
}

export async function listBookingFieldSchemas(scope?: SchemaScope): Promise<BookingFieldSchema[]> {
  const q = scope ? `?scope=${encodeURIComponent(scope)}` : '';
  return apiClient<BookingFieldSchema[]>(`/api/v1/booking-field-schemas${q}`);
}

export async function upsertBookingFieldSchema(
  payload: BookingFieldSchemaUpsert
): Promise<BookingFieldSchema> {
  return apiClient<BookingFieldSchema>('/api/v1/booking-field-schemas', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function resolveBookingFieldSchema(
  customerId?: string | null,
  serviceId?: string | null,
  serviceCode?: string | null,
): Promise<ResolvedBookingFieldSchema> {
  const params = new URLSearchParams();
  if (customerId) params.set('customer_id', customerId);
  if (serviceId) params.set('service_id', serviceId);
  if (serviceCode) params.set('service_code', serviceCode);
  const q = params.size ? `?${params.toString()}` : '';
  return apiClient<ResolvedBookingFieldSchema>(`/api/v1/booking-field-schemas/resolve${q}`);
}

export async function getMasterSheet(category: MasterSheetCategory = 'PASSENGER'): Promise<MasterSheetResponse> {
  return apiClient<MasterSheetResponse>(`/api/v1/booking-field-schemas/master-sheet?category=${encodeURIComponent(category)}`);
}

export async function upsertMasterSheet(payload: MasterSheetUpsert): Promise<MasterSheetResponse> {
  return apiClient<MasterSheetResponse>('/api/v1/booking-field-schemas/master-sheet', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}
