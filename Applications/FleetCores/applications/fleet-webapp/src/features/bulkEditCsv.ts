export interface BulkEditCsvRow {
  record_id: string;
  updates: Record<string, unknown>;
}

export const KEEP_CSV_CELL = '__KEEP__';
export const CLEAR_CSV_CELL = '__CLEAR__';
export const ARRAY_ROW_INDEX_COLUMN = '__array_row_index';
export const ARRAY_ROW_COUNT_COLUMN = '__array_row_count';

export function escapeCsvCell(value: unknown): string {
  const text = value === undefined || value === null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function downloadCsv(headers: string[], rows: unknown[][], filename: string) {
  const csv = [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function readCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.length === 0) {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some((part) => part.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (quoted) throw new Error('CSV contains an unclosed quoted field.');
  row.push(cell);
  if (row.some((part) => part.trim() !== '')) rows.push(row);
  return rows;
}

export function parseBulkEditCsv(
  text: string,
  options: {
    idColumn: 'duty_id' | 'booking_id';
    editableFields: string[];
    readonlyFields: string[];
    booleanFields?: string[];
    numberFields?: string[];
    dateFields?: string[];
    dateTimeFields?: string[];
    arrayFields?: string[];
    clearableFields?: string[];
    arrayRowModes?: Record<string, 'MERGED' | 'SEPARATE_ROWS'>;
    arrayRowIndexColumn?: string;
    arrayRowCountColumn?: string;
    rejectBlankCells?: boolean;
    columnHeaders?: Record<string, string>;
  },
): BulkEditCsvRow[] {
  if (text.length > 5_000_000) throw new Error('CSV file must be smaller than 5 MB.');
  const rows = readCsv(text);
  if (rows.length < 2) throw new Error('CSV must contain a header and at least one data row.');
  const allowedPaths = new Set([options.idColumn, ...options.editableFields, ...options.readonlyFields]);
  const exportedToCanonical = new Map(Object.entries(options.columnHeaders ?? {})
    .filter(([path, label]) => allowedPaths.has(path) && label.trim())
    .map(([path, label]) => [label.trim(), path]));
  const headers = rows[0].map((header) => exportedToCanonical.get(header.trim()) ?? header.trim());
  if (new Set(headers).size !== headers.length) throw new Error('CSV contains duplicate column names.');
  const idIndex = headers.indexOf(options.idColumn);
  if (idIndex < 0) throw new Error(`CSV is missing the ${options.idColumn} column.`);
  const editableIndexes = headers
    .map((header, index) => ({ header, index }))
    .filter(({ header }) => options.editableFields.includes(header));
  if (!editableIndexes.length) throw new Error('CSV has no supported editable columns. Keep the exported column headers.');
  const unknown = headers.filter((header) => header && header !== options.idColumn &&
    !options.editableFields.includes(header) && !options.readonlyFields.includes(header));
  if (unknown.length) throw new Error(`Unsupported CSV column(s): ${unknown.join(', ')}`);
  if (rows.length - 1 > 5000) throw new Error('Import up to 5,000 CSV rows at a time.');
  const separateArrayFields = new Set((options.arrayFields ?? []).filter((field) => {
    const marker = field.indexOf('[].');
    if (marker < 0) return false;
    const prefix = field.slice(0, marker);
    return (options.arrayRowModes?.[field] ?? options.arrayRowModes?.[prefix]) === 'SEPARATE_ROWS';
  }));
  const indexColumn = options.arrayRowIndexColumn ?? ARRAY_ROW_INDEX_COLUMN;
  const countColumn = options.arrayRowCountColumn ?? ARRAY_ROW_COUNT_COLUMN;
  const indexColumnIndex = headers.indexOf(indexColumn);
  const countColumnIndex = headers.indexOf(countColumn);
  if (separateArrayFields.size && (indexColumnIndex < 0 || countColumnIndex < 0)) {
    throw new Error('CSV is missing the repeated-item row metadata required by this edit template. Download a fresh export.');
  }
  if (separateArrayFields.size && !options.rejectBlankCells) {
    throw new Error('Separate-row imports require explicit values for blank cells.');
  }

  interface BookingRows {
    updates: Record<string, unknown>;
    splitValues: Map<string, Map<number, unknown>>;
    rowIndexes: Set<number>;
    expectedRowCount?: number;
    arrayLengths?: Record<string, number>;
  }
  const records = new Map<string, BookingRows>();
  for (const [rowOffset, cells] of rows.slice(1).entries()) {
    if (cells.length > headers.length) throw new Error(`Row ${rowOffset + 2}: more values than CSV columns.`);
    if (options.rejectBlankCells) {
      if (cells.length !== headers.length) throw new Error(`Row ${rowOffset + 2}: blank cells are not allowed; use ${KEEP_CSV_CELL} to keep a value.`);
      const blankIndex = cells.findIndex((cell) => cell.trim() === '');
      if (blankIndex >= 0) throw new Error(`Row ${rowOffset + 2}: ${headers[blankIndex]} is blank; use ${KEEP_CSV_CELL} to keep a value.`);
    }
    const recordId = (cells[idIndex] ?? '').trim();
    if (!recordId) throw new Error(`Row ${rowOffset + 2}: ${options.idColumn} is required.`);
    let rowIndex: number | undefined;
    let expectedRowCount: number | undefined;
    let rowArrayLengths: Record<string, number> | undefined;
    if (separateArrayFields.size) {
      const rawIndex = cells[indexColumnIndex]?.trim() ?? '';
      const rawCounts = cells[countColumnIndex]?.trim() ?? '';
      if (!/^\d+$/.test(rawIndex)) {
        throw new Error(`Row ${rowOffset + 2}: invalid repeated-item row metadata.`);
      }
      rowIndex = Number(rawIndex);
      try {
        rowArrayLengths = JSON.parse(rawCounts) as Record<string, number>;
      } catch {
        throw new Error(`Row ${rowOffset + 2}: invalid repeated-item row counts.`);
      }
      if (!rowArrayLengths || typeof rowArrayLengths !== 'object' || Array.isArray(rowArrayLengths) ||
          Object.values(rowArrayLengths).some((length) => !Number.isSafeInteger(length) || length < 0 || length > 5000)) {
        throw new Error(`Row ${rowOffset + 2}: invalid repeated-item row counts.`);
      }
      expectedRowCount = Math.max(0, ...Object.values(rowArrayLengths));
      if (!Number.isSafeInteger(rowIndex) || expectedRowCount > 5000 || rowIndex > Math.max(0, expectedRowCount - 1)) {
        throw new Error(`Row ${rowOffset + 2}: repeated-item row index or count is out of range.`);
      }
      if (expectedRowCount === 0 && rowIndex !== 0) throw new Error(`Row ${rowOffset + 2}: an empty repeated list must use row index 0.`);
    }
    let record = records.get(recordId);
    if (!record) {
      if (records.size >= 500) throw new Error('Import up to 500 bookings at a time.');
      record = { updates: {}, splitValues: new Map(), rowIndexes: new Set() };
      records.set(recordId, record);
    } else if (!separateArrayFields.size) {
      throw new Error(`Row ${rowOffset + 2}: duplicate record ID ${recordId}.`);
    }
    if (rowIndex !== undefined) {
      if (record.rowIndexes.has(rowIndex)) throw new Error(`Row ${rowOffset + 2}: duplicate repeated-item row ${rowIndex + 1} for booking ${recordId}.`);
      record.rowIndexes.add(rowIndex);
      if (record.expectedRowCount !== undefined && record.expectedRowCount !== expectedRowCount) {
        throw new Error(`Row ${rowOffset + 2}: repeated-item row count differs for booking ${recordId}.`);
      }
      record.expectedRowCount = expectedRowCount;
      const counts = rowArrayLengths!;
      if (record.arrayLengths && JSON.stringify(record.arrayLengths) !== JSON.stringify(counts)) {
        throw new Error(`Row ${rowOffset + 2}: repeated-item row counts differ for booking ${recordId}.`);
      }
      record.arrayLengths = counts;
    }
    for (const { header, index } of editableIndexes) {
      const raw = (cells[index] ?? '').trim();
      if (separateArrayFields.has(header) && rowIndex !== undefined && raw.toUpperCase() !== KEEP_CSV_CELL) {
        const prefix = header.slice(0, header.indexOf('[].'));
        if (rowIndex >= (record.arrayLengths?.[prefix] ?? 0)) {
          throw new Error(`Row ${rowOffset + 2}: ${header} has a value beyond its exported item count.`);
        }
      }
      if (raw.toUpperCase() === KEEP_CSV_CELL) {
        if (separateArrayFields.has(header) && rowIndex !== undefined) {
          const values = record.splitValues.get(header) ?? new Map<number, unknown>();
          values.set(rowIndex, KEEP_CSV_CELL);
          record.splitValues.set(header, values);
        }
        continue;
      }
      let convertedValue: unknown;
      if (raw.toUpperCase() === CLEAR_CSV_CELL) {
        if (!options.clearableFields?.includes(header)) {
          throw new Error(`Row ${rowOffset + 2}: ${header} cannot be cleared.`);
        }
        convertedValue = null;
      } else {
        const isSplitArrayField = separateArrayFields.has(header);
        const parts = options.arrayFields?.includes(header) && !isSplitArrayField
          ? raw.split(/\s*\|\s*/).map((part) => part.trim())
          : [raw];
        const converted = parts.map((part) => {
          if (options.arrayFields?.includes(header) && !part) return null;
          if (options.booleanFields?.includes(header)) {
            const value = part.toLowerCase();
            if (['true', 'yes', '1'].includes(value)) return true;
            if (['false', 'no', '0'].includes(value)) return false;
            throw new Error(`Row ${rowOffset + 2}: ${header} must be Yes/No or True/False.`);
          }
          if (options.numberFields?.includes(header)) {
            const value = Number(part);
            if (!Number.isFinite(value)) throw new Error(`Row ${rowOffset + 2}: ${header} must contain a valid number.`);
            return value;
          }
          if (options.dateTimeFields?.includes(header)) {
            const match = /^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2})$/.exec(part);
            const date = match
              ? new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]), Number(match[4]), Number(match[5]))
              : new Date(part);
            if (match && (date.getFullYear() !== Number(match[3]) || date.getMonth() !== Number(match[2]) - 1 || date.getDate() !== Number(match[1]) || date.getHours() !== Number(match[4]) || date.getMinutes() !== Number(match[5]))) {
              throw new Error(`Row ${rowOffset + 2}: invalid date/time in ${header}. Use dd-mm-yyyy HH:mm.`);
            }
            if (Number.isNaN(date.getTime())) throw new Error(`Row ${rowOffset + 2}: invalid date/time in ${header}. Use dd-mm-yyyy HH:mm.`);
            return date.toISOString();
          }
          if (options.dateFields?.includes(header)) {
            if (/^\d{4}-\d{2}-\d{2}$/.test(part)) {
              const date = new Date(`${part}T00:00:00Z`);
              if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== part) {
                throw new Error(`Row ${rowOffset + 2}: invalid date in ${header}.`);
              }
              return part;
            }
            const date = new Date(part);
            if (Number.isNaN(date.getTime())) throw new Error(`Row ${rowOffset + 2}: invalid date in ${header}.`);
            return date.toISOString().slice(0, 10);
          }
          return part;
        });
        convertedValue = options.arrayFields?.includes(header) ? converted : converted[0];
      }
      if (separateArrayFields.has(header) && rowIndex !== undefined) {
        const values = record.splitValues.get(header) ?? new Map<number, unknown>();
        values.set(rowIndex, Array.isArray(convertedValue) ? convertedValue[0] : convertedValue);
        record.splitValues.set(header, values);
      } else if (Object.prototype.hasOwnProperty.call(record.updates, header)) {
        if (JSON.stringify(record.updates[header]) !== JSON.stringify(convertedValue)) {
          throw new Error(`Row ${rowOffset + 2}: conflicting values for ${header} across repeated rows for booking ${recordId}.`);
        }
      } else {
        record.updates[header] = convertedValue;
      }
    }
  }

  for (const [recordId, record] of records) {
    if (separateArrayFields.size) {
      const expectedRows = Math.max(1, record.expectedRowCount ?? 0);
      if (record.rowIndexes.size !== expectedRows || Array.from({ length: expectedRows }, (_, index) => index).some((index) => !record.rowIndexes.has(index))) {
        throw new Error(`Booking ${recordId}: repeated-item rows are incomplete. Keep every exported item row and its row index.`);
      }
    }
    for (const field of separateArrayFields) {
      const values = record.splitValues.get(field);
      if (!values) continue;
      const prefix = field.slice(0, field.indexOf('[].'));
      const fieldCount = record.arrayLengths?.[prefix] ?? 0;
      if (fieldCount === 0) continue;
      record.updates[field] = Array.from({ length: fieldCount }, (_, index) => values.get(index) ?? KEEP_CSV_CELL);
    }
    if (!Object.keys(record.updates).length) throw new Error(`Booking ${recordId}: enter at least one editable value.`);
  }
  return [...records].map(([record_id, record]) => ({ record_id, updates: record.updates }));
}
