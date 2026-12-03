import type {
  MasterSheetMergedColumn,
  MasterSheetResponse,
} from '../booking-field-schemas/api';
import type { Booking } from '../../types';

interface ExportColumnSpec {
  header: string;
  render: (b: Booking) => string;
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
  const s = val !== undefined && val !== null ? String(val) : '';
  if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g, '""')}"`;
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
    return customerMap[idStr] || idStr;
  }
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (DATE_LEAF_KEYS.has(leafKey) && typeof val === 'string') {
    const d = new Date(val);
    if (!Number.isNaN(d.getTime())) return d.toLocaleString('en-IN');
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
): string {
  const { values } = extractPathArrayValues(booking, path, customerMap);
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
): string {
  const resA = extractPathArrayValues(booking, merged.first_path, customerMap);
  const resB = extractPathArrayValues(booking, merged.second_path, customerMap);
  if (resA.arrayPrefix && resA.arrayPrefix === resB.arrayPrefix) {
    const count = Math.max(resA.values.length, resB.values.length);
    const pairs: string[] = [];
    for (let i = 0; i < count; i++) {
      const combined = combinePair(resA.values[i] || '', resB.values[i] || '', merged.separator);
      if (combined) pairs.push(combined);
    }
    return pairs.join(' | ');
  }
  return combinePair(
    resA.values.filter(Boolean).join(' | '),
    resB.values.filter(Boolean).join(' | '),
    merged.separator,
  );
}

function buildColumnsFromSheets(
  sheets: MasterSheetResponse[],
  customerMap: Record<string, string>,
): ExportColumnSpec[] {
  const activeMerged: MasterSheetMergedColumn[] = [];
  const seenMergeKeys = new Set<string>();
  const hiddenSourcePaths = new Set<string>();

  for (const sheet of sheets) {
    for (const m of sheet.merged_columns || []) {
      if (!m.use_in_export) continue;
      if (m.hide_source_columns) {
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

  const pushMergesForPath = (path: string) => {
    const matches = mergedByFirstPath.get(path);
    if (!matches) return;
    for (const m of matches) {
      const mergeId = `${m.first_path}::${m.separator}::${m.second_path}`;
      if (placedMerges.has(mergeId)) continue;
      placedMerges.add(mergeId);
      out.push({
        header: m.label,
        render: (b) => renderMergedValue(b, m, customerMap),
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
        if (col.use_in_export && !hiddenSourcePaths.has(path)) {
          out.push({ header: col.label, render: (b) => renderPathValue(b, path, customerMap) });
        }
        continue;
      }

      if ((col.json_fields?.length ?? 0) > 0) {
        if (!col.use_in_export) continue;
        for (const jf of col.json_fields || []) {
          if (seenPaths.has(jf.path)) continue;
          seenPaths.add(jf.path);
          pushMergesForPath(jf.path);
          if (jf.use_in_export && !hiddenSourcePaths.has(jf.path)) {
            out.push({ header: jf.label, render: (b) => renderPathValue(b, jf.path, customerMap) });
          }
        }
        continue;
      }

      if (seenPaths.has(col.key)) continue;
      seenPaths.add(col.key);
      pushMergesForPath(col.key);
      if (col.use_in_export && !hiddenSourcePaths.has(col.key)) {
        out.push({ header: col.label, render: (b) => renderPathValue(b, col.key, customerMap) });
      }
    }
  }

  for (const m of activeMerged) {
    const mergeId = `${m.first_path}::${m.separator}::${m.second_path}`;
    if (placedMerges.has(mergeId)) continue;
    placedMerges.add(mergeId);
    out.push({
      header: m.label,
      render: (b) => renderMergedValue(b, m, customerMap),
    });
  }

  return out;
}

const FALLBACK_COLUMNS: ExportColumnSpec[] = [
  { header: 'Booking #', render: (b) => b.booking_number },
  { header: 'Type', render: (b) => b.booking_type },
  { header: 'Service', render: (b) => b.service_type },
  { header: 'Status', render: (b) => b.status },
  { header: 'Duty Start Time', render: (b) => (b.duty_start_time ? new Date(b.duty_start_time).toLocaleString('en-IN') : '') },
];

export function downloadBookingsCSV(
  rows: Booking[],
  customerMap: Record<string, string>,
  masterSheets?: { PASSENGER?: MasterSheetResponse; CARGO?: MasterSheetResponse },
  filename = 'bookings_export.csv',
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

  const columns =
    relevantSheets.length > 0 ? buildColumnsFromSheets(relevantSheets, customerMap) : FALLBACK_COLUMNS;
  const effectiveColumns = columns.length > 0 ? columns : FALLBACK_COLUMNS;

  const lines = [effectiveColumns.map((c) => escapeCsvField(c.header)).join(',')];
  for (const b of rows) {
    lines.push(effectiveColumns.map((c) => escapeCsvField(c.render(b))).join(','));
  }
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
