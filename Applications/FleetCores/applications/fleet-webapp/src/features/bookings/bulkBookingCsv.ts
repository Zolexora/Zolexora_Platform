import {
  getFieldMode,
  isAutoComputedField,
  type MasterSheetResponse,
  type ResolvedBookingFieldSchema,
} from '../booking-field-schemas/api';
import type { BookingBulkRow, BookingServiceType, BookingStop, BookingType } from '../../types';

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
  'booking group': 'booking_group',
  'booking_group': 'booking_group',
  'trip ref': 'booking_group',
  'trip_ref': 'booking_group',
  'trip group': 'booking_group',
  'trip_group': 'booking_group',
  'trip id': 'booking_group',
  'trip_id': 'booking_group',
  'group id': 'booking_group',
  'group_id': 'booking_group',
  'route group': 'booking_group',
  'route_group': 'booking_group',
};

function escapeCsvCell(val: string | number | undefined): string {
  const s = val !== undefined && val !== null ? String(val) : '';
  if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

interface CsvRecord {
  text: string;
  startLine: number;
}

function splitCsvRecordsWithLines(text: string): { records: CsvRecord[]; unclosedQuote: boolean } {
  const records: CsvRecord[] = [];
  let cur = '';
  let inQuotes = false;
  let lineNum = 1;
  let recordStartLine = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cur += '""';
        i++;
      } else {
        inQuotes = !inQuotes;
        cur += ch;
      }
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (cur.trim().length > 0) records.push({ text: cur, startLine: recordStartLine });
      cur = '';
      lineNum++;
      recordStartLine = lineNum;
    } else {
      if (ch === '\n') lineNum++;
      cur += ch;
    }
  }
  if (cur.trim().length > 0) records.push({ text: cur, startLine: recordStartLine });
  return { records, unclosedQuote: inQuotes };
}

export function splitCsvRecords(text: string): string[] {
  return splitCsvRecordsWithLines(text).records.map((r) => r.text);
}

function cleanCsvCellValue(raw: string | undefined): string {
  return (raw ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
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
      cols.push(cleanCsvCellValue(cur));
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cleanCsvCellValue(cur));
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

function collectBulkFields(
  schema?: ResolvedBookingFieldSchema,
  masterSheet?: MasterSheetResponse,
  includeOptional = false,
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
        if (explicitSubRule === 'HIDDEN') continue;
        const subRule =
          explicitSubRule ?? (parentRule === 'REQUIRED' && CORE_ROUTE_ADDR_PATHS.has(jf.path) ? 'REQUIRED' : 'OPTIONAL');
        if (!includeOptional && subRule !== 'REQUIRED') continue;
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

    if (col.service_configurable) {
      const rule = standardFields[serviceKey];
      if (rule === 'HIDDEN') continue;
      if (!includeOptional && rule !== 'REQUIRED') continue;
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
    if (isAutoComputedField(cf)) continue;
    if (!includeOptional && getFieldMode(cf) !== 'REQUIRED') continue;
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

export function getRequiredBulkFields(
  schema?: ResolvedBookingFieldSchema,
  masterSheet?: MasterSheetResponse,
): BulkCsvFieldSpec[] {
  return collectBulkFields(schema, masterSheet, false);
}

export function getAllBulkFields(
  schema?: ResolvedBookingFieldSchema,
  masterSheet?: MasterSheetResponse,
): BulkCsvFieldSpec[] {
  return collectBulkFields(schema, masterSheet, true);
}

export function downloadDynamicBookingTemplate(
  specs: BulkCsvFieldSpec[],
  serviceCode: string,
  includeBookingGroup = false,
) {
  if (specs.length === 0) return;
  const headers = includeBookingGroup ? ['booking_group', ...specs.map((s) => s.header)] : specs.map((s) => s.header);
  const samples = includeBookingGroup ? ['TRIP-1', ...specs.map((s) => s.sample)] : specs.map((s) => s.sample);
  const headerLine = headers.map((h) => escapeCsvCell(h)).join(',');
  const sampleLine = samples.map((v) => escapeCsvCell(v)).join(',');
  const csv = `${headerLine}\n${sampleLine}`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `booking_${serviceCode.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_template.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

const PASSENGER_ITEM_KEYS = new Set(['passenger_name', 'passenger_phone', 'pickup_address', 'drop_address']);
const CARGO_ITEM_KEYS = new Set(['cargo_material', 'cargo_weight_kg', 'pickup_address', 'drop_address']);

function isPerEmployeeOrItemKey(key: string, serviceType: BookingServiceType): boolean {
  if (key.startsWith('route_info.passengers[].') || key.startsWith('route_info.cargo_items[].')) return true;
  if (serviceType === 'CARGO') return CARGO_ITEM_KEYS.has(key);
  return PASSENGER_ITEM_KEYS.has(key);
}

function buildPassengerOrCargoEntry(
  row: Record<string, unknown>,
  serviceType: BookingServiceType,
): Record<string, unknown> {
  const item: Record<string, unknown> = {};
  if (serviceType === 'CARGO') {
    for (const [k, v] of Object.entries(row)) {
      if (k.startsWith('route_info.cargo_items[].') && v !== undefined && String(v).trim() !== '') {
        item[k.split('[].')[1]] = v;
      }
    }
    if (row.cargo_material && !item.material) item.material = row.cargo_material;
    if (row.cargo_weight_kg !== undefined && item.weight_kg === undefined) item.weight_kg = row.cargo_weight_kg;
  } else {
    for (const [k, v] of Object.entries(row)) {
      if (k.startsWith('route_info.passengers[].') && v !== undefined && String(v).trim() !== '') {
        item[k.split('[].')[1]] = v;
      }
    }
    if (row.passenger_name && !item.name) item.name = row.passenger_name;
    if (row.passenger_phone && !item.phone) item.phone = row.passenger_phone;
  }
  if (row.pickup_address && !item.pickup_address) item.pickup_address = row.pickup_address;
  if (row.drop_address && !item.drop_address) item.drop_address = row.drop_address;
  return item;
}

export function parseDynamicBookingCsv(
  text: string,
  specs: BulkCsvFieldSpec[],
  context: {
    customerId: string;
    bookingType: BookingType;
    serviceType: BookingServiceType;
    rateCardVersionId?: string;
  },
  allSpecs?: BulkCsvFieldSpec[],
): { rows: BookingBulkRow[]; error?: string } {
  const cleaned = text.replace(/^\uFEFF/, '');
  const { records, unclosedQuote } = splitCsvRecordsWithLines(cleaned);
  if (unclosedQuote) {
    return { rows: [], error: 'CSV rejected: unclosed quotation mark found. Fix quotes in the CSV and re-upload.' };
  }
  if (records.length < 2) {
    return { rows: [], error: 'CSV rejected: file must have a header row and at least one data row.' };
  }

  const mappingSpecs = allSpecs && allSpecs.length > 0 ? allSpecs : specs;
  const specByToken = new Map<string, BulkCsvFieldSpec>();
  for (const spec of mappingSpecs) {
    specByToken.set(spec.header.trim().toLowerCase(), spec);
    specByToken.set(spec.label.trim().toLowerCase(), spec);
    specByToken.set(spec.key.trim().toLowerCase(), spec);
    if (spec.key.startsWith('custom_fields.')) {
      specByToken.set(spec.key.slice('custom_fields.'.length).toLowerCase(), spec);
    }
  }

  const rawHeaders = splitCsvLine(records[0].text);
  const mappedHeaders = rawHeaders.map((rawHeader) => {
    const norm = rawHeader.trim().toLowerCase();
    const matched = specByToken.get(norm);
    if (matched) return matched.key;
    if (norm === 'pickup_address' || norm === 'pickup address' || norm === 'pickup') {
      const routeAddrSpec = mappingSpecs.find(
        (s) => s.key === 'route_info.passengers[].pickup_address' || s.key === 'route_info.cargo_items[].pickup_address',
      );
      if (routeAddrSpec) return routeAddrSpec.key;
    }
    if (norm === 'drop_address' || norm === 'drop address' || norm === 'drop') {
      const routeAddrSpec = mappingSpecs.find(
        (s) => s.key === 'route_info.passengers[].drop_address' || s.key === 'route_info.cargo_items[].drop_address',
      );
      if (routeAddrSpec) return routeAddrSpec.key;
    }
    return LEGACY_HEADER_ALIASES[norm] ?? norm;
  });

  const seenHeaders = new Set<string>();
  const duplicateHeaders = new Set<string>();
  for (const h of mappedHeaders) {
    if (!h) continue;
    if (seenHeaders.has(h)) duplicateHeaders.add(h);
    seenHeaders.add(h);
  }
  if (duplicateHeaders.size > 0) {
    return {
      rows: [],
      error: `CSV rejected: duplicate column mapping found for ${[...duplicateHeaders].join(', ')}.`,
    };
  }

  const missingHeaders = specs.filter((spec) => !mappedHeaders.includes(spec.key)).map((s) => s.header);
  if (missingHeaders.length > 0) {
    return {
      rows: [],
      error: `CSV is missing required column(s): ${missingHeaders.join(', ')}`,
    };
  }

  interface ParsedEntry {
    lineNum: number;
    row: BookingBulkRow;
    preview: Record<string, string>;
    groupKey: string;
  }

  const rawEntries: ParsedEntry[] = [];
  for (let i = 1; i < records.length; i++) {
    const rec = records[i];
    const cols = splitCsvLine(rec.text);
    if (cols.every((c) => !c.trim())) continue;
    if (cols.length > rawHeaders.length && cols.slice(rawHeaders.length).some((c) => c.length > 0)) {
      return {
        rows: [],
        error: `CSV rejected: line ${rec.startLine} has extra value(s) beyond the ${rawHeaders.length} header columns.`,
      };
    }

    const preview: Record<string, string> = {};
    const row: BookingBulkRow = {
      customer_id: context.customerId,
      booking_type: context.bookingType,
      service_type: context.serviceType,
      ...(context.rateCardVersionId ? { rate_card_version_id: context.rateCardVersionId } : {}),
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

    rawEntries.push({
      lineNum: rec.startLine,
      row,
      preview,
      groupKey: String(row.booking_group ?? '').trim(),
    });
  }

  const grouped = new Map<string, ParsedEntry[]>();
  const sequence: Array<{ kind: 'single'; entry: ParsedEntry } | { kind: 'group'; key: string }> = [];
  for (const entry of rawEntries) {
    if (!entry.groupKey) {
      sequence.push({ kind: 'single', entry });
    } else {
      const list = grouped.get(entry.groupKey);
      if (list) {
        list.push(entry);
      } else {
        grouped.set(entry.groupKey, [entry]);
        sequence.push({ kind: 'group', key: entry.groupKey });
      }
    }
  }

  const rows: BookingBulkRow[] = [];
  for (const token of sequence) {
    if (token.kind === 'single') {
      const { row, preview, lineNum } = token.entry;
      const missingFields = specs
        .filter((spec) => !String(preview[spec.key] ?? '').trim())
        .map((spec) => spec.header);
      rows.push({
        ...row,
        _preview: preview,
        _employeeCount: 1,
        _missingFields: missingFields,
        _csvLines: [lineNum],
      });
      continue;
    }

    const entries = grouped.get(token.key)!;
    if (entries.length === 1) {
      const { row, preview, groupKey, lineNum } = entries[0];
      const missingFields = specs
        .filter((spec) => !String(preview[spec.key] ?? '').trim())
        .map((spec) => spec.header);
      rows.push({
        ...row,
        _preview: preview,
        _bookingGroup: groupKey,
        _employeeCount: 1,
        _missingFields: missingFields,
        _csvLines: [lineNum],
      });
      continue;
    }

    const mergedPreview: Record<string, string> = {};
    const mergedRow: BookingBulkRow = {
      customer_id: context.customerId,
      booking_type: context.bookingType,
      service_type: context.serviceType,
      ...(context.rateCardVersionId ? { rate_card_version_id: context.rateCardVersionId } : {}),
      booking_group: token.key,
    };
    const itemArray: Record<string, unknown>[] = [];
    const stopsList: BookingStop[] = [];
    const itemSummaries: Record<string, string[]> = {};

    for (const { lineNum, row, preview } of entries) {
      const entryItem = buildPassengerOrCargoEntry(row, context.serviceType);
      if (Object.keys(entryItem).length > 0) itemArray.push(entryItem);

      const stopObj: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (k.startsWith('stops[].') && v !== undefined && String(v).trim() !== '') {
          stopObj[k.split('[].')[1]] = v;
        }
      }
      if (Object.keys(stopObj).length > 0) {
        stopsList.push({
          ...stopObj,
          seq: stopsList.length + 1,
          stop_type: String(stopObj.stop_type || '').toUpperCase() === 'DROP' ? 'DROP' : 'PICKUP',
          address: String(stopObj.address ?? ''),
        });
      }

      for (const spec of specs) {
        if (isPerEmployeeOrItemKey(spec.key, context.serviceType)) {
          const v = preview[spec.key];
          if (v) {
            itemSummaries[spec.key] = [...(itemSummaries[spec.key] ?? []), v];
          }
        }
      }

      for (const [k, v] of Object.entries(row)) {
        if (
          k === 'booking_group' ||
          k === 'passenger_count' ||
          k.startsWith('stops[].') ||
          isPerEmployeeOrItemKey(k, context.serviceType) ||
          v === undefined
        ) {
          continue;
        }
        if (
          (k === 'customer_id' || k === 'booking_type' || k === 'service_type' || k === 'rate_card_version_id') &&
          k in mergedRow &&
          mergedRow[k] !== v
        ) {
          return {
            rows: [],
            error: `CSV row ${lineNum} (booking_group "${token.key}") conflicts with row ${entries[0].lineNum} on "${k}".`,
          };
        }
        if (k === 'escort_required') {
          mergedRow[k] = Boolean(mergedRow[k]) || Boolean(v);
        } else if (k.startsWith('custom_fields.')) {
          const prevStr = String(mergedRow[k] ?? '').trim();
          const nextStr = String(v).trim();
          if (!prevStr) {
            mergedRow[k] = v;
          } else if (nextStr) {
            const seen = prevStr.split(',').map((s) => s.trim().toLowerCase());
            if (!seen.includes(nextStr.toLowerCase())) {
              mergedRow[k] = `${prevStr}, ${nextStr}`;
            }
          }
        } else if (!(k in mergedRow)) {
          mergedRow[k] = v;
        }
      }
      for (const [k, v] of Object.entries(preview)) {
        if (!v || k.startsWith('stops[].') || isPerEmployeeOrItemKey(k, context.serviceType)) continue;
        if (k.startsWith('custom_fields.')) {
          const prevStr = String(mergedPreview[k] ?? '').trim();
          const nextStr = v.trim();
          if (!prevStr) {
            mergedPreview[k] = nextStr;
          } else {
            const seen = prevStr.split(',').map((s) => s.trim().toLowerCase());
            if (!seen.includes(nextStr.toLowerCase())) {
              mergedPreview[k] = `${prevStr}, ${nextStr}`;
            }
          }
        } else if (!mergedPreview[k]) {
          mergedPreview[k] = v;
        }
      }
    }

    for (const [k, vals] of Object.entries(itemSummaries)) {
      mergedPreview[k] = vals.length > 1 ? `${vals[0]} (+${vals.length - 1})` : vals[0];
    }

    if (context.serviceType === 'CARGO') {
      if (itemArray.length > 0) mergedRow.route_info = { cargo_items: itemArray };
    } else {
      if (itemArray.length > 0) {
        mergedRow.route_info = { passengers: itemArray, count: itemArray.length };
      }
    }
    if (stopsList.length > 0) mergedRow.stops = stopsList;

    const missingSet = new Set<string>();
    for (const spec of specs) {
      if (isPerEmployeeOrItemKey(spec.key, context.serviceType)) {
        if (entries.some(({ preview }) => !String(preview[spec.key] ?? '').trim())) {
          missingSet.add(spec.header);
        }
      } else if (!String(mergedPreview[spec.key] ?? '').trim()) {
        missingSet.add(spec.header);
      }
    }

    rows.push({
      ...mergedRow,
      _preview: mergedPreview,
      _bookingGroup: token.key,
      _employeeCount: entries.length,
      _missingFields: Array.from(missingSet),
      _csvLines: entries.map((e) => e.lineNum),
    });
  }

  return { rows };
}

export function formatBulkRowRejectionLines(rows: BookingBulkRow[], specs: BulkCsvFieldSpec[]): string[] {
  const messages: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const missing = getDynamicBulkRowMissing(r, specs);
    if (!missing.length) continue;
    const csvLines = Array.isArray(r._csvLines) ? (r._csvLines as number[]) : [i + 2];
    const lineDesc = csvLines.length > 1 ? `Lines ${csvLines.join(', ')}` : `Line ${csvLines[0]}`;
    const grp = r._bookingGroup ? ` (${String(r._bookingGroup)})` : '';
    messages.push(`${lineDesc}${grp}: Missing ${missing.join(', ')}`);
  }
  return messages;
}

export function getDynamicBulkRowMissing(row: BookingBulkRow, specs: BulkCsvFieldSpec[]): string[] {
  if (Array.isArray(row._missingFields)) {
    return row._missingFields as string[];
  }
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
