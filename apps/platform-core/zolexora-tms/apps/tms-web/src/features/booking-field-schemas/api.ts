import { apiClient } from '../../lib/api';

export type SchemaScope = 'ORG_SELF' | 'PARTNER_CLIENT' | 'PARTNER_VENDOR';
export type PresetType = 'PASSENGER_STANDARD' | 'CARGO_STANDARD' | 'CUSTOM';
export type StandardFieldRule = 'REQUIRED' | 'OPTIONAL' | 'HIDDEN';
export type CustomFieldType = 'text' | 'number' | 'select' | 'date' | 'boolean';
export type CustomFieldMode = 'CALCULATED' | 'REQUIRED' | 'OPTIONAL';

export interface CustomFieldDefinition {
  key: string;
  label: string;
  type: CustomFieldType;
  required: boolean;
  field_mode?: CustomFieldMode;
  allowed: string[];
  not_allowed: string[];
  locked?: boolean;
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
}

export const PRESET_DEFAULTS: Record<PresetType, Record<string, StandardFieldRule>> = {
  PASSENGER_STANDARD: {
    passenger_name: 'REQUIRED',
    eway_bill_number: 'HIDDEN',
    special_instructions: 'OPTIONAL',
  },
  CARGO_STANDARD: {
    passenger_name: 'HIDDEN',
    eway_bill_number: 'REQUIRED',
    special_instructions: 'OPTIONAL',
  },
  CUSTOM: {
    passenger_name: 'OPTIONAL',
    eway_bill_number: 'OPTIONAL',
    special_instructions: 'OPTIONAL',
  },
};

export const STANDARD_FIELD_LABELS: Record<string, string> = {
  passenger_name: 'Passenger Name',
  eway_bill_number: 'E-Way Bill Number',
  special_instructions: 'Special Instructions',
  rate_card_version: 'Rate-card version',
  drop_datetime: 'Drop date & time',
  intermediate_stops: 'Intermediate stops',
  vehicle_requirements: 'Vehicle requirements',
  driver_requirements: 'Driver requirements',
  operational_instructions: 'Operational instructions',
  eway_bill_valid_until: 'E-Way Bill validity',
  escort_required: 'Escort requirement',
};

export const SERVICE_BOOKING_FIELD_KEYS = [
  'rate_card_version',
  'drop_datetime',
  'intermediate_stops',
  'vehicle_requirements',
  'driver_requirements',
  'operational_instructions',
  'eway_bill_number',
  'eway_bill_valid_until',
  'escort_required',
] as const;

export const SERVICE_BOOKING_FIELD_GROUPS = [
  {
    label: 'Commercial & Schedule',
    fields: ['rate_card_version', 'drop_datetime'],
  },
  {
    label: 'Operations',
    fields: ['intermediate_stops', 'vehicle_requirements', 'driver_requirements', 'operational_instructions'],
  },
  {
    label: 'Compliance & Safety',
    fields: ['eway_bill_number', 'eway_bill_valid_until', 'escort_required'],
  },
] as const;

export const STANDARD_FIELD_DESCRIPTIONS: Record<string, string> = {
  rate_card_version: 'Select a proposed card version during booking.',
  drop_datetime: 'Planned completion time for the journey.',
  intermediate_stops: 'Extra pickup and drop waypoints.',
  vehicle_requirements: 'Vehicle type, capacity, body, and AC needs.',
  driver_requirements: 'Licence, language, uniform, and badge needs.',
  operational_instructions: 'Dispatcher notes and special handling.',
  eway_bill_number: 'GST e-Way Bill reference for cargo bookings.',
  eway_bill_valid_until: 'Expiry timestamp for the e-Way Bill.',
  escort_required: 'Passenger escort requirement.',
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
    if (getFieldMode(f) === 'CALCULATED' && f.type !== 'number') {
      return `Calculated field "${f.label}" must use Number type.`;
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
    if (getFieldMode(f) === 'CALCULATED') continue;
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
): Promise<ResolvedBookingFieldSchema> {
  const params = new URLSearchParams();
  if (customerId) params.set('customer_id', customerId);
  if (serviceId) params.set('service_id', serviceId);
  const q = params.size ? `?${params.toString()}` : '';
  return apiClient<ResolvedBookingFieldSchema>(`/api/v1/booking-field-schemas/resolve${q}`);
}
