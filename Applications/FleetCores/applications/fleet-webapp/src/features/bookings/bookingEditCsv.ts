import type {
  MasterSheetColumn,
  MasterSheetJsonField,
  MasterSheetResponse,
} from '../booking-field-schemas/api';
import type { Booking, OrganisationService } from '../../types';

export type BookingEditCsvField = {
  path: string;
  label: string;
  fieldType: MasterSheetColumn['field_type'] | MasterSheetJsonField['field_type'];
  dateTime?: boolean;
  categories: Set<'PASSENGER' | 'CARGO'>;
};

export const BOOKING_EDIT_DIRECT_FIELDS = new Set([
  'operating_unit_id', 'duty_start_time', 'duty_end_time', 'operational_instructions',
  'eway_bill_number', 'eway_bill_valid_until', 'escort_required', 'escort_guard_name', 'boarding_pin',
]);
export const BOOKING_EDIT_JSON_ROOTS = new Set(['route_info', 'vehicle_requirements', 'driver_requirements', 'stops', 'custom_fields']);

export function isEditableMasterField(field: {
  system_managed: boolean;
  rate_card_role?: string;
  field_mode?: string;
}): boolean {
  return !field.system_managed && field.field_mode !== 'CALCULATED' &&
    field.rate_card_role !== 'VALUE_STORING' && field.rate_card_role !== 'CALCULATE_VALUE';
}

export function getBookingEditCsvFields(
  sheets: { PASSENGER?: MasterSheetResponse; CARGO?: MasterSheetResponse },
  rows: Booking[],
  service?: OrganisationService,
): BookingEditCsvField[] {
  const found = new Map<string, BookingEditCsvField>();
  const stdFields = service?.standard_fields ?? {};
  const serviceCustomKeys = service ? new Set(service.custom_fields.map((cf) => cf.key)) : null;
  for (const category of ['PASSENGER', 'CARGO'] as const) {
    if (!rows.some((booking) => booking.service_type === category)) continue;
    const sheet = sheets[category];
    for (const column of sheet?.columns ?? []) {
      if (column.json_fields?.length) {
        const parentKey = column.service_field_key;
        if (service && parentKey && stdFields[parentKey] === 'HIDDEN') continue;
        for (const field of column.json_fields) {
          if (!isEditableMasterField(field)) continue;
          const root = field.path.split('.')[0].split('[')[0];
          if (!BOOKING_EDIT_JSON_ROOTS.has(root)) continue;
          if (service && (stdFields[root] === 'HIDDEN' || stdFields[field.path] === 'HIDDEN')) continue;
          const existing = found.get(field.path);
          if (existing) existing.categories.add(category);
          else found.set(field.path, { path: field.path, label: field.label, fieldType: field.field_type, dateTime: field.data_type === 'TIMESTAMPTZ', categories: new Set([category]) });
        }
      } else if (column.source === 'CUSTOM' && isEditableMasterField(column)) {
        if (serviceCustomKeys && !serviceCustomKeys.has(column.key)) continue;
        const path = `custom_fields.${column.key}`;
        const existing = found.get(path);
        if (existing) existing.categories.add(category);
        else found.set(path, { path, label: column.label, fieldType: column.field_type, categories: new Set([category]) });
      } else if (BOOKING_EDIT_DIRECT_FIELDS.has(column.key) && isEditableMasterField(column)) {
        const svcKey = column.service_field_key ?? column.key;
        if (service && stdFields[svcKey] === 'HIDDEN') continue;
        const existing = found.get(column.key);
        if (existing) existing.categories.add(category);
        else found.set(column.key, { path: column.key, label: column.label, fieldType: column.field_type, dateTime: column.db_type === 'TIMESTAMPTZ', categories: new Set([category]) });
      }
    }
  }
  return [...found.values()];
}

export function readBookingPath(record: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) =>
    value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined, record);
}

export function getBookingEditArrayPrefix(path: string): string | undefined {
  const marker = path.indexOf('[].');
  return marker >= 0 ? path.slice(0, marker) : undefined;
}

export function getBookingEditArrayLength(booking: Booking, prefix: string): number {
  const value = readBookingPath(booking, prefix);
  return Array.isArray(value) ? value.length : 0;
}

export function formatBookingEditCell(booking: Booking, field: BookingEditCsvField, itemIndex?: number): string {
  const arrayAt = field.path.indexOf('[].');
  let value: unknown;
  if (arrayAt >= 0) {
    const items = readBookingPath(booking, field.path.slice(0, arrayAt));
    const itemPath = field.path.slice(arrayAt + 3);
    value = Array.isArray(items)
      ? itemIndex === undefined ? items.map((item) => readBookingPath(item, itemPath)) : readBookingPath(items[itemIndex], itemPath)
      : itemIndex === undefined ? [] : undefined;
  } else {
    value = readBookingPath(booking, field.path);
  }
  const format = (item: unknown) => {
    if (item === undefined || item === null) return '';
    if (typeof item === 'boolean') return item ? 'true' : 'false';
    if (field.dateTime && typeof item === 'string') {
      const date = new Date(item);
      if (!Number.isNaN(date.getTime())) {
        const day = String(date.getDate()).padStart(2, '0');
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const hour = String(date.getHours()).padStart(2, '0');
        const minute = String(date.getMinutes()).padStart(2, '0');
        return `${day}-${month}-${date.getFullYear()} ${hour}:${minute}`;
      }
    }
    if (typeof item === 'object') return JSON.stringify(item);
    return String(item);
  };
  if (Array.isArray(value)) {
    const formattedItems = value.map(format);
    return formattedItems.every((item) => item === '') ? '' : formattedItems.join(' | ');
  }
  return format(value);
}

export function normalizeEditValue(value: unknown, type: BookingEditCsvField['fieldType'], dateTime = false): unknown {
  if (value === undefined || value === null || value === '') return null;
  if (type === 'boolean') return value === true || ['true', 'yes', '1'].includes(String(value).toLowerCase());
  if (type === 'number') {
    const number = Number(value);
    return Number.isFinite(number) ? number : value;
  }
  if (type === 'date') {
    const raw = String(value);
    const dateTimeMatch = dateTime && /^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2})$/.exec(raw);
    const date = dateTimeMatch
      ? new Date(Number(dateTimeMatch[3]), Number(dateTimeMatch[2]) - 1, Number(dateTimeMatch[1]), Number(dateTimeMatch[4]), Number(dateTimeMatch[5]))
      : new Date(raw);
    if (dateTimeMatch && (date.getFullYear() !== Number(dateTimeMatch[3]) || date.getMonth() !== Number(dateTimeMatch[2]) - 1 || date.getDate() !== Number(dateTimeMatch[1]) || date.getHours() !== Number(dateTimeMatch[4]) || date.getMinutes() !== Number(dateTimeMatch[5]))) return value;
    return Number.isNaN(date.getTime()) ? value : date.toISOString();
  }
  return value;
}

export function getCurrentComparableEditValue(booking: Booking, field: BookingEditCsvField): unknown {
  const raw = formatBookingEditCell(booking, field);
  const arrayField = field.path.includes('[].');
  if (!raw && !arrayField) return null;
  const normalizePart = (part: string) => part === '' && arrayField ? null : normalizeEditValue(part, field.fieldType, field.dateTime);
  return arrayField ? raw.split(/\s*\|\s*/).map(normalizePart) : normalizePart(raw);
}

export function setBookingUpdatePath(target: Record<string, unknown>, path: string, value: unknown) {
  const arrayAt = path.indexOf('[].');
  if (arrayAt >= 0) {
    const prefix = path.slice(0, arrayAt);
    const itemPath = path.slice(arrayAt + 3);
    const values = Array.isArray(value) ? value : [];
    const patch = values.map((item, index) => {
      const row: Record<string, unknown> = {};
      setBookingUpdatePath(row, itemPath, item);
      if (prefix === 'stops' && row.seq === undefined) row.seq = index + 1;
      return row;
    });
    const existing = readBookingPath(target, prefix);
    const merged = patch.map((item, index) => {
      const current = Array.isArray(existing) ? existing[index] : undefined;
      return current && typeof current === 'object'
        ? { ...(current as Record<string, unknown>), ...(item as Record<string, unknown>) }
        : item;
    });
    setBookingUpdatePath(target, prefix, merged);
    return;
  }
  if (path.startsWith('custom_fields.')) {
    const key = path.slice('custom_fields.'.length);
    const custom = (target.custom_fields as Record<string, unknown> | undefined) ?? {};
    custom[key] = value;
    target.custom_fields = custom;
    return;
  }
  const parts = path.split('.');
  let cursor = target;
  for (const part of parts.slice(0, -1)) {
    const next = cursor[part];
    if (!next || typeof next !== 'object' || Array.isArray(next)) cursor[part] = {};
    cursor = cursor[part] as Record<string, unknown>;
  }
  cursor[parts[parts.length - 1]] = value;
}
