import {
  getFieldMode,
  isAutoComputedField,
  type MasterSheetResponse,
  type ResolvedBookingFieldSchema,
} from '../booking-field-schemas/api';
import type { BookingBulkRow, BookingServiceType, BookingType } from '../../types';

export interface BulkCsvFieldSpec {
  key: string;
  header: string;
  label: string;
  fieldType: string;
  allowed?: string[];
  sample: string;
}

const LEGACY_HEADER_ALIASES: Record<string, string> = {
  'client code': 'client_code',
  'client_code': 'client_code',
  'client zolexora id': 'client_zolexora_id',
  'client_zolexora_id': 'client_zolexora_id',
  'booking type': 'booking_type',
  'booking_type': 'booking_type',
  'service type': 'service_type',
  'service_type': 'service_type',
  'pickup address': 'pickup_address',
  'pickup_address': 'pickup_address',
  'pickup': 'pickup_address',
  'drop address': 'drop_address',
  'drop_address': 'drop_address',
  'drop': 'drop_address',
  'duty start time': 'duty_start_time',
  'duty_start_time': 'duty_start_time',
  'pickup datetime': 'duty_start_time',
  'pickup_datetime': 'duty_start_time',
  'pickup time': 'duty_start_time',
  'duty end time': 'duty_end_time',
  'duty_end_time': 'duty_end_time',
  'drop datetime': 'duty_end_time',
  'drop_datetime': 'duty_end_time',
  'lead passenger': 'passenger_name',
  'passenger name': 'passenger_name',
  'passenger_name': 'passenger_name',
  'passenger phone': 'passenger_phone',
  'passenger_phone': 'passenger_phone',
  'headcount': 'passenger_count',
  'passenger count': 'passenger_count',
  'passenger_count': 'passenger_count',
  'cargo material': 'cargo_material',
  'material': 'cargo_material',
  'cargo_material': 'cargo_material',
  'cargo weight (kg)': 'cargo_weight_kg',
  'weight': 'cargo_weight_kg',
  'cargo_weight_kg': 'cargo_weight_kg',
  'e-way bill no': 'eway_bill_number',
  'eway bill': 'eway_bill_number',
  'eway_bill_number': 'eway_bill_number',
  'e-way bill validity': 'eway_bill_valid_until',
  'eway_bill_valid_until': 'eway_bill_valid_until',
  'instructions': 'operational_instructions',
  'operational_instructions': 'operational_instructions',
};

function escapeCsvCell(val: string | number | undefined): string {
  const s = val !== undefined && val !== null ? String(val) : '';
  if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function splitCsvLine(line: string): string[] {
  const cols: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

function sampleValueForField(key: string, fieldType: string, allowed?: string[]): string {
  if (allowed && allowed.length > 0) return allowed[0];
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  if (key === 'duty_start_time') return `${tomorrow} 09:00`;
  if (key === 'duty_end_time' || key === 'eway_bill_valid_until') return `${tomorrow} 18:00`;
  if (key === 'eway_bill_number') return '123456789012';
  if (key === 'escort_required' || fieldType === 'boolean') return 'false';
  if (key === 'boarding_pin') return '1234';
  if (key.includes('pickup_address')) return 'Electronic City Phase 1, Bengaluru';
  if (key.includes('drop_address')) return 'Manyata Tech Park Gate 2, Bengaluru';
  if (key === 'stops[].address') return 'Silk Board Junction, Bengaluru';
  if (key === 'stops[].stop_type') return 'PICKUP';
  if (key.includes('phone')) return '+919876543210';
  if (key.includes('email')) return 'passenger@example.com';
  if (key.includes('gender')) return 'FEMALE';
  if (key.includes('name')) return 'Ananya Sharma';
  if (key.includes('employee_id')) return 'EMP-101';
  if (key.includes('vehicle_type')) return 'SEDAN';
  if (key.includes('body_type')) return 'CLOSED';
  if (key.includes('license_class')) return 'LMV';
  if (key.includes('material')) return 'IT Hardware';
  if (key.includes('route_code')) return 'RT-BLR-01';
  if (fieldType === 'date') return tomorrow;
  if (fieldType === 'time') return '09:00';
  if (fieldType === 'number') return '1';
  return `Sample ${key.split('.').pop()?.replace(/\[\]/g, '').replace(/_/g, ' ') || 'value'}`;
}

const CORE_ROUTE_ADDR_PATHS = new Set([
  'route_info.passengers[].pickup_address',
  'route_info.passengers[].drop_address',
  'route_info.cargo_items[].pickup_address',
  'route_info.cargo_items[].drop_address',
]);

export function getRequiredBulkFields(
  schema?: ResolvedBookingFieldSchema,
  masterSheet?: MasterSheetResponse,
): BulkCsvFieldSpec[] {
  if (!schema || !masterSheet) return [];
  const standardFields = schema.standard_fields ?? {};
  const specs: Omit<BulkCsvFieldSpec, 'header'>[] = [];

  for (const col of masterSheet.columns) {
    if (col.source !== 'DATABASE' || col.key === 'custom_fields') continue;
    const serviceKey = col.service_field_key;
    if (!serviceKey) continue;

    if (col.db_type === 'JSONB' && (col.json_fields?.length ?? 0) > 0) {
      const parentRule = standardFields[serviceKey] ?? 'HIDDEN';
      if (parentRule === 'HIDDEN') continue;
      for (const jf of col.json_fields ?? []) {
        if (jf.system_managed || jf.service_configurable === false) continue;
        const explicitSubRule = standardFields[jf.path];
        const subRule =
          explicitSubRule ?? (parentRule === 'REQUIRED' && CORE_ROUTE_ADDR_PATHS.has(jf.path) ? 'REQUIRED' : 'OPTIONAL');
        if (subRule !== 'REQUIRED') continue;
        specs.push({
          key: jf.path,
          label: jf.label,
          fieldType: jf.field_type,
          allowed: jf.allowed,
          sample: sampleValueForField(jf.path, jf.field_type, jf.allowed),
        });
      }
      continue;
    }

    if (col.service_configurable && standardFields[serviceKey] === 'REQUIRED') {
      specs.push({
        key: serviceKey,
        label: col.label,
        fieldType: col.field_type,
        allowed: col.allowed,
        sample: sampleValueForField(serviceKey, col.field_type, col.allowed),
      });
    }
  }

  for (const cf of schema.custom_fields) {
    if (isAutoComputedField(cf) || getFieldMode(cf) !== 'REQUIRED') continue;
    const key = `custom_fields.${cf.key}`;
    specs.push({
      key,
      label: cf.label || cf.key,
      fieldType: cf.type,
      allowed: cf.allowed,
      sample: sampleValueForField(cf.key, cf.type, cf.allowed),
    });
  }

  const labelCounts = new Map<string, number>();
  for (const spec of specs) {
    const low = spec.label.trim().toLowerCase();
    labelCounts.set(low, (labelCounts.get(low) ?? 0) + 1);
  }

  return specs.map((spec) => {
    const count = labelCounts.get(spec.label.trim().toLowerCase()) ?? 0;
    return {
      ...spec,
      header: count > 1 ? `${spec.label} (${spec.key})` : spec.label,
    };
  });
}

export function downloadDynamicBookingTemplate(specs: BulkCsvFieldSpec[], serviceCode: string) {
  if (specs.length === 0) return;
  const headerLine = specs.map((s) => escapeCsvCell(s.header)).join(',');
  const sampleLine = specs.map((s) => escapeCsvCell(s.sample)).join(',');
  const csv = `${headerLine}\n${sampleLine}`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `booking_${serviceCode.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_template.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function parseDynamicBookingCsv(
  text: string,
  specs: BulkCsvFieldSpec[],
  context: {
    customerId: string;
    bookingType: BookingType;
    serviceType: BookingServiceType;
    rateCardVersionId: string;
  },
): { rows: BookingBulkRow[]; error?: string } {
  const cleaned = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = cleaned.split('\n').filter((line) => line.trim().length > 0);
  if (lines.length < 2) {
    return { rows: [], error: 'CSV must have a header row and at least one data row.' };
  }

  const specByToken = new Map<string, BulkCsvFieldSpec>();
  for (const spec of specs) {
    specByToken.set(spec.header.trim().toLowerCase(), spec);
    specByToken.set(spec.label.trim().toLowerCase(), spec);
    specByToken.set(spec.key.trim().toLowerCase(), spec);
    if (spec.key.startsWith('custom_fields.')) {
      specByToken.set(spec.key.slice('custom_fields.'.length).toLowerCase(), spec);
    }
  }

  const rawHeaders = splitCsvLine(lines[0]);
  const mappedHeaders = rawHeaders.map((rawHeader) => {
    const norm = rawHeader.trim().toLowerCase();
    const matched = specByToken.get(norm);
    if (matched) return matched.key;
    if (norm === 'pickup_address' || norm === 'pickup address' || norm === 'pickup') {
      const routeAddrSpec = specs.find(
        (s) => s.key === 'route_info.passengers[].pickup_address' || s.key === 'route_info.cargo_items[].pickup_address',
      );
      if (routeAddrSpec) return routeAddrSpec.key;
    }
    if (norm === 'drop_address' || norm === 'drop address' || norm === 'drop') {
      const routeAddrSpec = specs.find(
        (s) => s.key === 'route_info.passengers[].drop_address' || s.key === 'route_info.cargo_items[].drop_address',
      );
      if (routeAddrSpec) return routeAddrSpec.key;
    }
    return LEGACY_HEADER_ALIASES[norm] ?? norm;
  });

  const missingHeaders = specs.filter((spec) => !mappedHeaders.includes(spec.key)).map((s) => s.header);
  if (missingHeaders.length > 0) {
    return {
      rows: [],
      error: `CSV is missing required column(s): ${missingHeaders.join(', ')}`,
    };
  }

  const rows: BookingBulkRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    if (cols.every((c) => !c.trim())) continue;

    const preview: Record<string, string> = {};
    const row: BookingBulkRow = {
      customer_id: context.customerId,
      booking_type: context.bookingType,
      service_type: context.serviceType,
      rate_card_version_id: context.rateCardVersionId,
      _preview: preview,
    };

    mappedHeaders.forEach((key, colIdx) => {
      const val = (cols[colIdx] ?? '').trim();
      preview[key] = val;
      if (!val) return;
      if (key === 'passenger_count' || key === 'cargo_weight_kg') {
        const num = Number(val);
        if (!Number.isNaN(num)) row[key] = num;
      } else if (key === 'escort_required') {
        row[key] = ['true', '1', 'yes', 'y'].includes(val.toLowerCase());
      } else if (key === 'client_code' || key === 'client_zolexora_id') {
        row[key] = val.includes('@') ? val.toLowerCase() : val.toUpperCase();
      } else if (key === 'booking_type') {
        row.booking_type = val.toUpperCase() as BookingType;
      } else if (key === 'service_type') {
        row.service_type = val.toUpperCase() as BookingServiceType;
      } else {
        row[key] = val;
      }
    });

    rows.push(row);
  }

  return { rows };
}

export function getDynamicBulkRowMissing(row: BookingBulkRow, specs: BulkCsvFieldSpec[]): string[] {
  const preview = (row._preview as Record<string, string> | undefined) ?? {};
  const missing: string[] = [];
  for (const spec of specs) {
    const val = preview[spec.key] ?? (row[spec.key] !== undefined ? String(row[spec.key]) : '');
    if (!String(val).trim()) {
      missing.push(spec.header);
    }
  }
  return missing;
}
