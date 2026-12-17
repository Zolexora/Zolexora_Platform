import type {
  MasterSheetMergedColumn,
  MasterSheetResponse,
} from '../booking-field-schemas/api';
import type {
  Booking,
  BookingExportTemplate,
  BookingServiceType,
  Duty,
  OrganisationService,
} from '../../types';

export function getRouteAddresses(b: {
  service_type?: BookingServiceType | string;
  route_info?: {
    passengers?: Array<{ pickup_address?: string; drop_address?: string }>;
    cargo_items?: Array<{ pickup_address?: string; drop_address?: string }>;
  } | null;
}): { pickup: string; drop: string } {
  const pax = b.route_info?.passengers;
  const cargo = b.route_info?.cargo_items;
  const items = b.service_type === 'CARGO'
    ? (Array.isArray(cargo) && cargo.length ? cargo : pax)
    : (Array.isArray(pax) && pax.length ? pax : cargo);
  const first = Array.isArray(items) && items.length ? items[0] : undefined;
  return {
    pickup: String(first?.pickup_address || ''),
    drop: String(first?.drop_address || ''),
  };
}

interface ExportColumnSpec {
  key?: string;
  arrayPrefix?: string;
  arrayPrefixes?: string[];
  arrayModeKey?: string;
  header: string;
  render: (b: Booking, arrayIndexes?: Record<string, number>) => string;
}

export type PassengerExportMode = 'MERGED' | 'SEPARATE_ROWS';
export type BookingDutiesByBooking = Record<string, Duty[]>;

function formatExportDateTime(date: Date): string {
  return `${date.toLocaleDateString('en-IN')} ${date.toLocaleTimeString('en-IN', { hourCycle: 'h23' })}`;
}

function getArrayPrefix(path: string): string | undefined {
  const marker = path.indexOf('[].');
  if (marker >= 0) return path.slice(0, marker);
  if (path.endsWith('[]')) return path.slice(0, -2);
  return undefined;
}

function withDutyColumns(columns: ExportColumnSpec[], dutiesByBooking: BookingDutiesByBooking): ExportColumnSpec[] {
  const dutiesFor = (booking: Booking) => [...(dutiesByBooking[booking.id] ?? [])]
    .sort((a, b) => a.scheduled_start_time.localeCompare(b.scheduled_start_time) || a.duty_number.localeCompare(b.duty_number));
  const bookingNumberColumn: ExportColumnSpec = {
    key: 'booking_number',
    header: 'Booking #',
    render: (booking) => booking.booking_number,
  };
  const dutyNumberColumn: ExportColumnSpec = {
    key: 'duty_numbers',
    header: 'Duty Numbers',
    render: (booking) => dutiesFor(booking).map((duty) => duty.duty_number).join(' | '),
  };
  const optionalColumns = columns.filter((column) => column.key !== 'booking_number' && column.key !== 'duty_numbers');
  return [
    bookingNumberColumn,
    dutyNumberColumn,
    ...optionalColumns,
  ];
}

const DATE_LEAF_KEYS = new Set([
  'duty_start_time',
  'duty_end_time',
  'eway_bill_valid_until',
  'safe_drop_confirmed_at',
  'actual_pickup_time',
  'actual_drop_time',
  'arrived_at',
  'boarded_at',
  'dropped_at',
  'delivered_at',
  'at',
]);

function escapeCsvField(val: string | number | boolean | undefined): string {
  const raw = val !== undefined && val !== null ? String(val) : '';
  const s = /^[=@]/.test(raw) ? `'${raw}` : raw;
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function formatCellValue(
  leafKey: string,
  val: unknown,
  customerMap: Record<string, string>,
): string {
  if (val === undefined || val === null || val === '') return '';
  if (leafKey === 'customer_id') {
    const idStr = String(val);
    const clientName = customerMap[idStr];
    if (!clientName) return idStr;
    return clientName.includes(' · ') ? clientName.slice(clientName.indexOf(' · ') + 3) : clientName;
  }
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (DATE_LEAF_KEYS.has(leafKey) && typeof val === 'string') {
    const d = new Date(val);
    if (!Number.isNaN(d.getTime())) return formatExportDateTime(d);
  }
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function extractPathArrayValues(
  booking: Booking,
  path: string,
  customerMap: Record<string, string>,
): { arrayPrefix: string | null; values: string[] } {
  const rec = booking as unknown as Record<string, unknown>;
  if (path.includes('[].')) {
    const [prefix, leaf] = path.split('[].', 2);
    const arrParent = prefix.split('.').reduce<unknown>((acc, seg) => {
      if (acc && typeof acc === 'object') return (acc as Record<string, unknown>)[seg];
      return undefined;
    }, rec);
    if (!Array.isArray(arrParent)) return { arrayPrefix: prefix, values: [] };
    return {
      arrayPrefix: prefix,
      values: arrParent.map((item) => {
        if (!item || typeof item !== 'object') return '';
        const v = (item as Record<string, unknown>)[leaf];
        return formatCellValue(leaf, v, customerMap);
      }),
    };
  }

  if (path.endsWith('[]')) {
    const prefix = path.slice(0, -2);
    const arrParent = prefix.split('.').reduce<unknown>((acc, seg) => {
      if (acc && typeof acc === 'object') return (acc as Record<string, unknown>)[seg];
      return undefined;
    }, rec);
    if (!Array.isArray(arrParent)) return { arrayPrefix: prefix, values: [] };
    return {
      arrayPrefix: prefix,
      values: arrParent.map((v) => formatCellValue(prefix, v, customerMap)),
    };
  }

  const parts = path.split('.');
  const leaf = parts[parts.length - 1];
  const raw = parts.reduce<unknown>((acc, seg) => {
    if (acc && typeof acc === 'object') return (acc as Record<string, unknown>)[seg];
    return undefined;
  }, rec);
  const formatted = formatCellValue(leaf, raw, customerMap);
  return { arrayPrefix: null, values: formatted ? [formatted] : [] };
}

function renderPathValue(
  booking: Booking,
  path: string,
  customerMap: Record<string, string>,
  arrayIndexes?: Record<string, number>,
): string {
  const { arrayPrefix, values } = extractPathArrayValues(booking, path, customerMap);
  const itemIndex = arrayIndexes?.[path] ?? (arrayPrefix ? arrayIndexes?.[arrayPrefix] : undefined);
  if (itemIndex !== undefined) {
    return values[itemIndex] || '';
  }
  return values.filter(Boolean).join(' | ');
}

function combinePair(first: string, second: string, separator: string): string {
  if (first && second) return `${first}${separator}${second}`;
  return first || second || '';
}

function renderMergedValue(
  booking: Booking,
  merged: MasterSheetMergedColumn,
  customerMap: Record<string, string>,
  arrayIndexes?: Record<string, number>,
  modeKey?: string,
): string {
  const resA = extractPathArrayValues(booking, merged.first_path, customerMap);
  const resB = extractPathArrayValues(booking, merged.second_path, customerMap);
  if (resA.arrayPrefix && resA.arrayPrefix === resB.arrayPrefix) {
    const itemIndex = (modeKey ? arrayIndexes?.[modeKey] : undefined) ?? arrayIndexes?.[resA.arrayPrefix];
    if (itemIndex !== undefined) {
      return combinePair(resA.values[itemIndex] || '', resB.values[itemIndex] || '', merged.separator);
    }
    const count = Math.max(resA.values.length, resB.values.length);
    const pairs: string[] = [];
    for (let i = 0; i < count; i++) {
      const combined = combinePair(resA.values[i] || '', resB.values[i] || '', merged.separator);
      if (combined) pairs.push(combined);
    }
    return pairs.join(' | ');
  }
  const firstIndex = arrayIndexes?.[merged.first_path] ?? (resA.arrayPrefix ? arrayIndexes?.[resA.arrayPrefix] : undefined);
  const secondIndex = arrayIndexes?.[merged.second_path] ?? (resB.arrayPrefix ? arrayIndexes?.[resB.arrayPrefix] : undefined);
  return combinePair(
    firstIndex === undefined ? resA.values.filter(Boolean).join(' | ') : resA.values[firstIndex] || '',
    secondIndex === undefined ? resB.values.filter(Boolean).join(' | ') : resB.values[secondIndex] || '',
    merged.separator,
  );
}

function buildColumnsFromSheets(
  sheets: MasterSheetResponse[],
  customerMap: Record<string, string>,
  service?: OrganisationService,
  template?: BookingExportTemplate,
): ExportColumnSpec[] {
  const activeMerged: MasterSheetMergedColumn[] = [];
  const seenMergeKeys = new Set<string>();
  const hiddenSourcePaths = new Set<string>();

  const requiredColumns = new Set(service?.export_required_columns ?? []);
  const excludedColumns = new Set(service?.export_excluded_columns ?? []);
  const isIncluded = (path: string, defaultIncluded: boolean) => template
    ? template.included_columns.includes(path)
    : !excludedColumns.has(path) && (defaultIncluded || requiredColumns.has(path));
  for (const sheet of sheets) {
    for (const m of sheet.merged_columns || []) {
      const templatePath = `merged:${m.first_path}|${m.separator}|${m.second_path}`;
      if (!isIncluded(templatePath, m.use_in_export)) continue;
      if (m.hide_source_columns && !template) {
        hiddenSourcePaths.add(m.first_path);
        hiddenSourcePaths.add(m.second_path);
      }
      const dedupeKey = `${m.first_path}::${m.separator}::${m.second_path}`;
      if (!seenMergeKeys.has(dedupeKey)) {
        seenMergeKeys.add(dedupeKey);
        activeMerged.push(m);
      }
    }
  }

  const mergedByFirstPath = new Map<string, MasterSheetMergedColumn[]>();
  const placedMerges = new Set<string>();
  for (const m of activeMerged) {
    const bucket = mergedByFirstPath.get(m.first_path) || [];
    bucket.push(m);
    mergedByFirstPath.set(m.first_path, bucket);
  }

  const out: ExportColumnSpec[] = [];
  const seenPaths = new Set<string>();
  const serviceHasCustomField = (key: string) =>
    !service || service.custom_fields.some((field) => field.key === key && (template || field.use_in_export !== false || requiredColumns.has(`custom_fields.${key}`)));
  const isUnavailableByLegacyExportRules = (field: { system_managed?: boolean; field_mode?: string; rate_card_role?: string }) =>
    !template && (field.system_managed || field.field_mode === 'CALCULATED' || field.rate_card_role === 'VALUE_STORING' || field.rate_card_role === 'CALCULATE_VALUE');
  const serviceAllowsJsonPath = (path: string) => {
    if (!service) return true;
    const root = path.split('.')[0].split('[].')[0];
    return service.standard_fields[root] !== 'HIDDEN' && service.standard_fields[path] !== 'HIDDEN';
  };

  const pushMergesForPath = (path: string) => {
    const matches = mergedByFirstPath.get(path);
    if (!matches) return;
    for (const m of matches) {
      if (service && (!serviceAllowsJsonPath(m.first_path) || !serviceAllowsJsonPath(m.second_path))) continue;
      const mergeId = `${m.first_path}::${m.separator}::${m.second_path}`;
      if (placedMerges.has(mergeId)) continue;
      placedMerges.add(mergeId);
      const mergedKey = `merged:${m.first_path}|${m.separator}|${m.second_path}`;
      const sharedPrefix = getArrayPrefix(m.first_path) === getArrayPrefix(m.second_path) ? getArrayPrefix(m.first_path) : undefined;
      out.push({
        key: mergedKey,
        arrayPrefix: sharedPrefix,
        arrayPrefixes: [...new Set([getArrayPrefix(m.first_path), getArrayPrefix(m.second_path)].filter((prefix): prefix is string => Boolean(prefix)))],
        arrayModeKey: sharedPrefix ? mergedKey : undefined,
        header: m.label,
        render: (b, arrayIndexes) => renderMergedValue(b, m, customerMap, arrayIndexes, sharedPrefix ? mergedKey : undefined),
      });
    }
  };

  for (const sheet of sheets) {
    for (const col of sheet.columns) {
      if (col.key === 'custom_fields') continue;
      if (col.source === 'CUSTOM') {
        const path = `custom_fields.${col.key}`;
        if (seenPaths.has(path)) continue;
        seenPaths.add(path);
        pushMergesForPath(path);
        if (isIncluded(path, col.use_in_export) && !isUnavailableByLegacyExportRules(col) && serviceHasCustomField(col.key) && !hiddenSourcePaths.has(path)) {
          out.push({ key: path, arrayPrefix: getArrayPrefix(path), arrayModeKey: getArrayPrefix(path) ? path : undefined, header: col.label, render: (b, arrayIndexes) => renderPathValue(b, path, customerMap, arrayIndexes) });
        }
        continue;
      }

      if ((col.json_fields?.length ?? 0) > 0) {
        const hasIncludedJsonField = col.json_fields?.some((field) => isIncluded(field.path, field.use_in_export));
        if ((!template && !col.use_in_export && !hasIncludedJsonField) || (template && !hasIncludedJsonField) || (service && col.service_field_key && service.standard_fields[col.service_field_key] === 'HIDDEN')) continue;
        for (const jf of col.json_fields || []) {
          if (seenPaths.has(jf.path)) continue;
          seenPaths.add(jf.path);
          pushMergesForPath(jf.path);
          if (isIncluded(jf.path, jf.use_in_export) && !isUnavailableByLegacyExportRules(jf) && serviceAllowsJsonPath(jf.path) && !hiddenSourcePaths.has(jf.path)) {
            out.push({ key: jf.path, arrayPrefix: getArrayPrefix(jf.path), arrayModeKey: getArrayPrefix(jf.path) ? jf.path : undefined, header: jf.label, render: (b, arrayIndexes) => renderPathValue(b, jf.path, customerMap, arrayIndexes) });
          }
        }
        continue;
      }

      if (seenPaths.has(col.key)) continue;
      seenPaths.add(col.key);
      pushMergesForPath(col.key);
      const serviceFieldVisible = !service || !col.service_configurable || !col.service_field_key ||
        service.standard_fields[col.service_field_key] !== 'HIDDEN';
      if (isIncluded(col.key, col.use_in_export) && !isUnavailableByLegacyExportRules(col) && serviceFieldVisible && !hiddenSourcePaths.has(col.key)) {
        out.push({ key: col.key, arrayPrefix: getArrayPrefix(col.key), arrayModeKey: getArrayPrefix(col.key) ? col.key : undefined, header: col.label, render: (b, arrayIndexes) => renderPathValue(b, col.key, customerMap, arrayIndexes) });
      }
    }
  }

  for (const m of activeMerged) {
    if (service && (!serviceAllowsJsonPath(m.first_path) || !serviceAllowsJsonPath(m.second_path))) continue;
    const mergeId = `${m.first_path}::${m.separator}::${m.second_path}`;
    if (placedMerges.has(mergeId)) continue;
    placedMerges.add(mergeId);
    const mergedKey = `merged:${m.first_path}|${m.separator}|${m.second_path}`;
    const sharedPrefix = getArrayPrefix(m.first_path) === getArrayPrefix(m.second_path) ? getArrayPrefix(m.first_path) : undefined;
    out.push({
      key: mergedKey,
      arrayPrefix: sharedPrefix,
      arrayPrefixes: [...new Set([getArrayPrefix(m.first_path), getArrayPrefix(m.second_path)].filter((prefix): prefix is string => Boolean(prefix)))],
      arrayModeKey: sharedPrefix ? mergedKey : undefined,
      header: m.label,
      render: (b, arrayIndexes) => renderMergedValue(b, m, customerMap, arrayIndexes, sharedPrefix ? mergedKey : undefined),
    });
  }

  if (!template) return out;
  const exportOrder = new Map(template.included_columns.map((path, index) => [path, index]));
  return out.sort((left, right) =>
    (exportOrder.get(left.key ?? '') ?? Number.MAX_SAFE_INTEGER) -
    (exportOrder.get(right.key ?? '') ?? Number.MAX_SAFE_INTEGER),
  );
}

function getRepeatedArrayLength(booking: Booking, prefix: string): number {
  const value = prefix.split('.').reduce<unknown>((current, segment) =>
    current && typeof current === 'object' ? (current as Record<string, unknown>)[segment] : undefined, booking,
  );
  return Array.isArray(value) ? value.length : 0;
}

interface SeparateArrayGroup {
  modeKey: string;
  arrayPrefix: string;
}

function getSeparateArrayGroups(
  booking: Booking,
  columns: ExportColumnSpec[],
  passengerExportModes: Record<string, PassengerExportMode>,
  template?: BookingExportTemplate,
): SeparateArrayGroup[] {
  if (template?.template_type === 'EDIT') return [];
  const templateModes = template?.template_type === 'MIS' ? template.array_row_modes ?? {} : {};
  const groups = new Map<string, string>();
  for (const column of columns) {
    const prefixes = column.arrayPrefixes ?? (column.arrayPrefix ? [column.arrayPrefix] : []);
    for (const prefix of prefixes) {
      const modeKey = column.arrayModeKey ?? prefix;
      const mode = templateModes[modeKey]
        ?? templateModes[prefix]
        ?? (prefix === 'route_info.passengers' ? passengerExportModes[booking.booking_type] : undefined)
        ?? 'MERGED';
      if (mode === 'SEPARATE_ROWS' && getRepeatedArrayLength(booking, prefix) > 0) {
        groups.set(modeKey, prefix);
      }
    }
  }
  return [...groups].map(([modeKey, arrayPrefix]) => ({ modeKey, arrayPrefix }));
}

function getArrayRowCount(booking: Booking, groups: SeparateArrayGroup[]): number {
  return Math.max(1, ...groups.map((group) => getRepeatedArrayLength(booking, group.arrayPrefix)));
}

function getArrayIndexes(groups: SeparateArrayGroup[], index: number): Record<string, number> {
  return Object.fromEntries(groups.map((group) => [group.modeKey, index]));
}

const FALLBACK_COLUMNS: ExportColumnSpec[] = [
  { header: 'Booking #', render: (b) => b.booking_number },
  { header: 'Type', render: (b) => b.booking_type },
  { header: 'Service', render: (b) => b.service_type },
  { header: 'Status', render: (b) => b.status },
  { header: 'Duty Start Time', render: (b) => (b.duty_start_time ? formatExportDateTime(new Date(b.duty_start_time)) : '') },
];

export function downloadBookingsCSV(
  rows: Booking[],
  customerMap: Record<string, string>,
  masterSheets?: { PASSENGER?: MasterSheetResponse; CARGO?: MasterSheetResponse },
  filename = 'bookings_export.csv',
  passengerExportModes: Record<string, PassengerExportMode> = {},
  selectedService?: OrganisationService,
  dutiesByBooking: BookingDutiesByBooking = {},
  template?: BookingExportTemplate,
) {
  const hasPax = rows.some((r) => r.service_type === 'PASSENGER');
  const hasCargo = rows.some((r) => r.service_type === 'CARGO');
  const relevantSheets: MasterSheetResponse[] = [];
  if (hasPax && masterSheets?.PASSENGER) relevantSheets.push(masterSheets.PASSENGER);
  if (hasCargo && masterSheets?.CARGO) relevantSheets.push(masterSheets.CARGO);
  if (relevantSheets.length === 0) {
    if (masterSheets?.PASSENGER) relevantSheets.push(masterSheets.PASSENGER);
    else if (masterSheets?.CARGO) relevantSheets.push(masterSheets.CARGO);
  }

  const columns = relevantSheets.length > 0
    ? buildColumnsFromSheets(relevantSheets, customerMap, selectedService, template)
    : FALLBACK_COLUMNS;
  const effectiveColumns = withDutyColumns(columns.length > 0 ? columns : FALLBACK_COLUMNS, dutiesByBooking)
    .map((column) => ({ ...column, header: template?.column_headers?.[column.key ?? '']?.trim() || column.header }));

  const lines = [effectiveColumns.map((c) => escapeCsvField(c.header)).join(',')];
  for (const b of rows) {
    const separateGroups = getSeparateArrayGroups(b, effectiveColumns, passengerExportModes, template);
    const rowCount = getArrayRowCount(b, separateGroups);
    for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
      const arrayIndexes = getArrayIndexes(separateGroups, rowIndex);
      lines.push(effectiveColumns.map((c) => escapeCsvField(
        c.render(b, arrayIndexes),
      )).join(','));
    }
  }
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export async function downloadBookingsXLSX(
  rows: Booking[],
  customerMap: Record<string, string>,
  masterSheets?: { PASSENGER?: MasterSheetResponse; CARGO?: MasterSheetResponse },
  filename = 'bookings_export.xlsx',
  passengerExportModes: Record<string, PassengerExportMode> = {},
  selectedService?: OrganisationService,
  dutiesByBooking: BookingDutiesByBooking = {},
  template?: BookingExportTemplate,
) {
  const { default: ExcelJS } = await import('exceljs');
  const hasPax = rows.some((row) => row.service_type === 'PASSENGER');
  const hasCargo = rows.some((row) => row.service_type === 'CARGO');
  const relevantSheets: MasterSheetResponse[] = [];
  if (hasPax && masterSheets?.PASSENGER) relevantSheets.push(masterSheets.PASSENGER);
  if (hasCargo && masterSheets?.CARGO) relevantSheets.push(masterSheets.CARGO);
  if (relevantSheets.length === 0) {
    if (masterSheets?.PASSENGER) relevantSheets.push(masterSheets.PASSENGER);
    else if (masterSheets?.CARGO) relevantSheets.push(masterSheets.CARGO);
  }
  const columns = relevantSheets.length > 0
    ? buildColumnsFromSheets(relevantSheets, customerMap, selectedService, template)
    : FALLBACK_COLUMNS;
  const effectiveColumns = withDutyColumns(columns.length > 0 ? columns : FALLBACK_COLUMNS, dutiesByBooking)
    .map((column) => ({ ...column, header: template?.column_headers?.[column.key ?? '']?.trim() || column.header }));

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Zolexora FleetCores';
  const sheet = workbook.addWorksheet('Bookings', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.addRow(effectiveColumns.map((column) => column.header));
  for (const booking of rows) {
    const separateGroups = getSeparateArrayGroups(booking, effectiveColumns, passengerExportModes, template);
    const count = getArrayRowCount(booking, separateGroups);
    for (let passengerIndex = 0; passengerIndex < count; passengerIndex += 1) {
      const arrayIndexes = getArrayIndexes(separateGroups, passengerIndex);
      sheet.addRow(effectiveColumns.map((column) => column.render(booking, arrayIndexes)));
    }
  }
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(sheet.rowCount, 1), column: effectiveColumns.length } };
  sheet.columns.forEach((column) => { column.width = 20; });
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
