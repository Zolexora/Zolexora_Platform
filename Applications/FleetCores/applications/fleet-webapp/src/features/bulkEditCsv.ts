export interface BulkEditCsvRow {
  record_id: string;
  updates: Record<string, unknown>;
}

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
  },
): BulkEditCsvRow[] {
  if (text.length > 5_000_000) throw new Error('CSV file must be smaller than 5 MB.');
  const rows = readCsv(text);
  if (rows.length < 2) throw new Error('CSV must contain a header and at least one data row.');
  const headers = rows[0].map((header) => header.trim());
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
  if (rows.length - 1 > 500) throw new Error('Import up to 500 records at a time.');

  const seen = new Set<string>();
  return rows.slice(1).map((cells, rowOffset) => {
    if (cells.length > headers.length) throw new Error(`Row ${rowOffset + 2}: more values than CSV columns.`);
    const recordId = (cells[idIndex] ?? '').trim();
    if (!recordId) throw new Error(`Row ${rowOffset + 2}: ${options.idColumn} is required.`);
    if (seen.has(recordId)) throw new Error(`Row ${rowOffset + 2}: duplicate record ID ${recordId}.`);
    seen.add(recordId);
    const updates: Record<string, unknown> = {};
    for (const { header, index } of editableIndexes) {
      const raw = (cells[index] ?? '').trim();
      if (!raw) continue;
      if (raw.toUpperCase() === '__CLEAR__') {
        if (!options.clearableFields?.includes(header)) {
          throw new Error(`Row ${rowOffset + 2}: ${header} cannot be cleared.`);
        }
        updates[header] = null;
      } else {
        const parts = options.arrayFields?.includes(header) ? raw.split(/\s*\|\s*/).map((part) => part.trim()) : [raw];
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
        updates[header] = options.arrayFields?.includes(header) ? converted : converted[0];
      }
    }
    if (!Object.keys(updates).length) throw new Error(`Row ${rowOffset + 2}: enter at least one editable value.`);
    return { record_id: recordId, updates };
  });
}
