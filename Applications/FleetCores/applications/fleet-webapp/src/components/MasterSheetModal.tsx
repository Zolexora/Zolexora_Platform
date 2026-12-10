import { Fragment, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  Download,
  GitMerge,
  Hand,
  Lock,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { CalculationEngineModal, type FormulaFieldOption } from './CalculationEngineModal';
import { FormModal } from './FormModal';
import {
  findRuleOverlap,
  getMasterSheet,
  parseCommaValues,
  upsertMasterSheet,
  validateSchemaDraft,
  type CalculationFormula,
  type CustomFieldDefinition,
  type CustomFieldMode,
  type CustomFieldType,
  type MasterSheetCategory,
  type MasterSheetColumn,
  type MasterSheetJsonField,
  type MasterSheetMergedColumn,
  type RateCardRole,
} from '../features/booking-field-schemas/api';
import { SearchableSelect } from './SearchableSelect';

interface JsonFieldDraft {
  key: string;
  path: string;
  label: string;
  data_type: string;
  field_type: CustomFieldType;
  group?: string | null;
  description?: string | null;
  use_in_export: boolean;
  supports_allowed_rules: boolean;
  allowedRaw: string;
  notAllowedRaw: string;
  is_array_item: boolean;
  system_managed: boolean;
  rate_card_role: RateCardRole;
  calculation_formula: CalculationFormula | null;
}

interface DbColDraft {
  key: string;
  label: string;
  db_type: string;
  use_in_export: boolean;
  supports_allowed_rules: boolean;
  allowedRaw: string;
  notAllowedRaw: string;
  system_managed: boolean;
  rate_card_role: RateCardRole;
  calculation_formula: CalculationFormula | null;
  json_fields: JsonFieldDraft[];
}

interface CustomColDraft extends CustomFieldDefinition {
  use_in_export: boolean;
  allowedRaw: string;
  notAllowedRaw: string;
  isSaved?: boolean;
}

const VALID_CUSTOM_TYPES = new Set<CustomFieldType>(['text', 'number', 'select', 'date', 'time', 'boolean']);

function moveRow<T>(items: T[], fromIdx: number, toIdx: number): T[] {
  if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= items.length || toIdx >= items.length) {
    return items;
  }
  const next = [...items];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

function RowMoveControls({
  label,
  index,
  total,
  onArmDrag,
  onDisarmDrag,
  onMoveUp,
  onMoveDown,
}: {
  label: string;
  index: number;
  total: number;
  onArmDrag: () => void;
  onDisarmDrag: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
}) {
  return (
    <div className="inline-flex items-center gap-0.5">
      <button
        type="button"
        onMouseDown={onArmDrag}
        onMouseUp={onDisarmDrag}
        aria-label={`Drag ${label} row`}
        title="Drag with hand or use arrows to move row up/down"
        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-cyan-300 cursor-grab active:cursor-grabbing"
      >
        <Hand className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        disabled={index === 0}
        onClick={onMoveUp}
        aria-label={`Move ${label} up`}
        title="Move row up"
        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-25 disabled:cursor-not-allowed"
      >
        <ArrowUp className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        disabled={index >= total - 1}
        onClick={onMoveDown}
        aria-label={`Move ${label} down`}
        title="Move row down"
        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-25 disabled:cursor-not-allowed"
      >
        <ArrowDown className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function generateUniqueColumnKey(label: string, takenKeys: Set<string>, fallbackIdx: number): string {
  let base = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!base) base = `custom_col_${fallbackIdx}`;
  else if (!/^[a-z]/.test(base)) base = `col_${base}`;
  if (base.length < 2) base = `${base}_col`;
  base = base.slice(0, 56).replace(/_+$/, '') || `custom_col_${fallbackIdx}`;

  let candidate = base;
  let suffix = 2;
  while (takenKeys.has(candidate)) {
    candidate = `${base.slice(0, 54)}_${suffix}`;
    suffix++;
  }
  return candidate;
}

function splitCsvLine(line: string): string[] {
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

function downloadAdditionalColumnsTemplate() {
  const rows = [
    'Column Header,Type,Use in Export,Allowed Values,Not Allowed Values',
    'Employee ID,text,Yes,,',
    'Cost Center,select,Yes,"IT, OPS, FINANCE",',
    'Client Sell Amount,number,Yes,,',
  ];
  const url = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'master_sheet_additional_columns_template.csv';
  a.click();
  URL.revokeObjectURL(url);
}

function parseAdditionalColumnsCsv(
  text: string,
  takenKeys: Set<string>,
  startIndex: number,
): { rows: CustomColDraft[]; error?: string } {
  const cleaned = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = cleaned.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    return { rows: [], error: 'CSV must contain a header row and at least one column row.' };
  }

  const normHeader = (h: string) => h.replace(/\*+$/, '').trim().toLowerCase();
  const headers = splitCsvLine(lines[0]).map(normHeader);
  const labelIdx = headers.findIndex((h) =>
    ['column header', 'header', 'label', 'column name', 'name'].includes(h),
  );
  if (labelIdx === -1) {
    return {
      rows: [],
      error: 'CSV must include a "Column Header" column (optional: Type, Use in Export, Allowed Values, Not Allowed Values).',
    };
  }
  const typeIdx = headers.findIndex((h) => ['type', 'data type'].includes(h));
  const exportIdx = headers.findIndex((h) => ['use in export', 'use in export sheet', 'export', 'use_in_export'].includes(h));
  const allowedIdx = headers.findIndex((h) => ['allowed', 'allowed values', 'allowed values (software)'].includes(h));
  const notAllowedIdx = headers.findIndex((h) => ['not allowed', 'not allowed values', 'not allowed values (software)', 'not_allowed'].includes(h));

  const out: CustomColDraft[] = [];
  const used = new Set(takenKeys);
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const label = (cols[labelIdx] || '').trim();
    if (!label) continue;
    const rawType = (typeIdx !== -1 ? cols[typeIdx] : 'text').trim().toLowerCase() as CustomFieldType;
    const fieldType: CustomFieldType = VALID_CUSTOM_TYPES.has(rawType) ? rawType : 'text';
    const rawExport = (exportIdx !== -1 ? cols[exportIdx] : 'yes').trim().toLowerCase();
    const useInExport = !['no', 'false', '0', 'n'].includes(rawExport);
    const allowedRaw = allowedIdx !== -1 ? (cols[allowedIdx] || '').replace(/\|/g, ',').trim() : '';
    const notAllowedRaw = notAllowedIdx !== -1 ? (cols[notAllowedIdx] || '').replace(/\|/g, ',').trim() : '';
    const key = generateUniqueColumnKey(label, used, startIndex + out.length + 1);
    used.add(key);
    out.push({
      key,
      label,
      type: fieldType,
      required: false,
      field_mode: 'OPTIONAL',
      use_in_export: useInExport,
      allowed: [],
      not_allowed: [],
      allowedRaw: fieldType === 'boolean' ? '' : allowedRaw,
      notAllowedRaw: fieldType === 'boolean' ? '' : notAllowedRaw,
      isSaved: false,
    });
  }
  if (out.length === 0) {
    return { rows: [], error: 'No valid column rows found in the CSV file.' };
  }
  return { rows: out };
}

const inputCls =
  'w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50';

function toJsonFieldDraft(jf: MasterSheetJsonField): JsonFieldDraft {
  return {
    key: jf.key,
    path: jf.path,
    label: jf.label,
    data_type: jf.data_type,
    field_type: jf.field_type,
    group: jf.group,
    description: jf.description,
    use_in_export: jf.use_in_export,
    supports_allowed_rules: jf.supports_allowed_rules,
    allowedRaw: jf.allowed.join(', '),
    notAllowedRaw: jf.not_allowed.join(', '),
    is_array_item: jf.is_array_item,
    system_managed: jf.system_managed,
    rate_card_role: jf.rate_card_role ?? 'NONE',
    calculation_formula: jf.calculation_formula ?? null,
  };
}

function toDbDraft(col: MasterSheetColumn): DbColDraft {
  return {
    key: col.key,
    label: col.label,
    db_type: col.db_type,
    use_in_export: col.use_in_export,
    supports_allowed_rules: col.supports_allowed_rules,
    allowedRaw: col.allowed.join(', '),
    notAllowedRaw: col.not_allowed.join(', '),
    system_managed: col.system_managed,
    rate_card_role: col.rate_card_role ?? 'NONE',
    calculation_formula: col.calculation_formula ?? null,
    json_fields: (col.json_fields ?? []).map(toJsonFieldDraft),
  };
}

function toCustomDraft(col: MasterSheetColumn): CustomColDraft {
  const role: RateCardRole =
    col.rate_card_role ?? (col.field_mode === 'CALCULATED' ? 'VALUE_STORING' : 'NONE');
  return {
    key: col.key,
    label: col.label,
    type: col.field_type,
    required: col.field_mode === 'REQUIRED',
    field_mode: col.field_mode,
    rate_card_role: role,
    calculation_formula: col.calculation_formula ?? null,
    use_in_export: col.use_in_export,
    allowed: col.allowed,
    not_allowed: col.not_allowed,
    allowedRaw: col.allowed.join(', '),
    notAllowedRaw: col.not_allowed.join(', '),
    isSaved: true,
  };
}

export function MasterSheetModal({
  isOpen,
  onClose,
  initialCategory = 'PASSENGER',
}: {
  isOpen: boolean;
  onClose: () => void;
  initialCategory?: MasterSheetCategory;
}) {
  const queryClient = useQueryClient();
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const [activeCategory, setActiveCategory] = useState<MasterSheetCategory>(initialCategory);
  const [error, setError] = useState('');
  const [dbCols, setDbCols] = useState<DbColDraft[]>([]);
  const [customCols, setCustomCols] = useState<CustomColDraft[]>([]);
  const [mergedCols, setMergedCols] = useState<MasterSheetMergedColumn[]>([]);
  const [expandedJsonb, setExpandedJsonb] = useState<Record<string, boolean>>({});
  const [mergeDraft, setMergeDraft] = useState<{
    firstPath: string;
    separatorPreset: string;
    customSeparator: string;
    secondPath: string;
    label: string;
    hideSourceColumns: boolean;
  } | null>(null);
  const [armedDrag, setArmedDrag] = useState<{ section: 'db' | 'custom'; index: number } | null>(null);
  const [draggingRow, setDraggingRow] = useState<{ section: 'db' | 'custom'; index: number } | null>(null);
  const [calcTarget, setCalcTarget] = useState<
    | { section: 'db'; colIdx: number }
    | { section: 'json'; colIdx: number; jfIdx: number }
    | { section: 'custom'; colIdx: number }
    | null
  >(null);

  useEffect(() => {
    if (isOpen) {
      setActiveCategory(initialCategory);
      setMergeDraft(null);
      setCalcTarget(null);
    }
  }, [isOpen, initialCategory]);

  const { data: masterSheet, isLoading } = useQuery({
    queryKey: ['master-sheet', activeCategory],
    queryFn: () => getMasterSheet(activeCategory),
    enabled: isOpen,
  });

  useEffect(() => {
    if (!masterSheet) return;
    const loadedDb = masterSheet.columns.filter((c) => c.source === 'DATABASE').map(toDbDraft);
    setDbCols(loadedDb);
    setCustomCols(masterSheet.columns.filter((c) => c.source === 'CUSTOM').map(toCustomDraft));
    setMergedCols(masterSheet.merged_columns ?? []);
    setExpandedJsonb(
      Object.fromEntries(
        loadedDb
          .filter((c) => c.db_type === 'JSONB' || c.json_fields.length > 0)
          .map((c) => [c.key, true]),
      ),
    );
  }, [masterSheet]);

  const mergeableOptions = [
    ...dbCols.flatMap((col) => {
      if (col.key === 'custom_fields') return [];
      if (col.db_type === 'JSONB' || col.json_fields.length > 0) {
        return col.json_fields.map((jf) => ({
          path: jf.path,
          label: jf.label || jf.key,
          group: col.label,
        }));
      }
      return [{ path: col.key, label: col.label || col.key, group: 'Bookings Columns' }];
    }),
    ...customCols
      .filter((cf) => cf.key.trim())
      .map((cf) => ({
        path: `custom_fields.${cf.key.trim()}`,
        label: cf.label || cf.key,
        group: 'Additional Columns',
      })),
  ];

  const openMergeDialog = (initialFirstPath?: string) => {
    setError('');
    const firstPath = initialFirstPath || mergeableOptions[0]?.path || '';
    const counterpartDrop = firstPath.includes('pickup_address')
      ? firstPath.replace('pickup_address', 'drop_address')
      : '';
    const secondDefault =
      mergeableOptions.find((o) => o.path === counterpartDrop)?.path ||
      mergeableOptions.find((o) => o.path !== firstPath)?.path ||
      '';
    setMergeDraft({
      firstPath,
      separatorPreset: ' -> ',
      customSeparator: '',
      secondPath: secondDefault,
      label: '',
      hideSourceColumns: true,
    });
  };

  const availableFormulaFields: FormulaFieldOption[] = [
    ...customCols
      .filter((cf) => cf.key.trim())
      .map((cf) => ({
        key: cf.key.trim(),
        label: cf.label || cf.key,
        group:
          cf.rate_card_role === 'VALUE_STORING'
            ? 'Ratecard Value Storing'
            : cf.rate_card_role === 'CALCULATE_VALUE'
              ? 'Calculated Value'
              : 'Additional Column',
        fieldType: cf.type,
      })),
    ...dbCols.flatMap((col) => {
      if (col.key === 'custom_fields') return [];
      if (col.db_type === 'JSONB' || col.json_fields.length > 0) {
        return col.json_fields
          .filter((jf) => !jf.is_array_item)
          .map((jf) => ({
            key: jf.path,
            label: jf.label || jf.key,
            group: col.label,
            fieldType: jf.field_type,
          }));
      }
      if (col.system_managed) return [];
      return [
        {
          key: col.key,
          label: col.label || col.key,
          group: 'Bookings Column',
          fieldType: col.db_type.toLowerCase(),
        },
      ];
    }),
  ];

  const saveMutation = useMutation({
    mutationFn: (opts?: { keepOpen?: boolean; nextMerged?: MasterSheetMergedColumn[] }) => {
      const cleanedCustom = customCols.map(({ allowedRaw, notAllowedRaw, isSaved: _s, ...rest }) => {
        const role: RateCardRole = rest.rate_card_role ?? 'NONE';
        const fieldMode: CustomFieldMode = role === 'VALUE_STORING' ? 'CALCULATED' : 'OPTIONAL';
        const supportsAllowed = rest.type !== 'boolean' && role !== 'VALUE_STORING' && role !== 'CALCULATE_VALUE';
        return {
          ...rest,
          field_mode: fieldMode,
          rate_card_role: role,
          calculation_formula: role === 'CALCULATE_VALUE' ? (rest.calculation_formula ?? null) : null,
          required: false,
          allowed: supportsAllowed ? parseCommaValues(allowedRaw) : [],
          not_allowed: supportsAllowed ? parseCommaValues(notAllowedRaw) : [],
        };
      });
      return upsertMasterSheet({
        service_category: activeCategory,
        database_columns: dbCols.map((col) => ({
          key: col.key,
          label: col.label.trim() || col.key,
          use_in_export: col.use_in_export,
          allowed: col.supports_allowed_rules ? parseCommaValues(col.allowedRaw) : [],
          not_allowed: col.supports_allowed_rules ? parseCommaValues(col.notAllowedRaw) : [],
          rate_card_role: col.system_managed ? 'NONE' : (col.rate_card_role ?? 'NONE'),
          calculation_formula: col.rate_card_role === 'CALCULATE_VALUE' ? (col.calculation_formula ?? null) : null,
          json_fields: col.key === 'custom_fields'
            ? []
            : col.json_fields.map((jf) => ({
                key: jf.key,
                label: jf.label.trim() || jf.key,
                use_in_export: jf.use_in_export,
                allowed: jf.supports_allowed_rules ? parseCommaValues(jf.allowedRaw) : [],
                not_allowed: jf.supports_allowed_rules ? parseCommaValues(jf.notAllowedRaw) : [],
                rate_card_role: jf.system_managed ? 'NONE' : (jf.rate_card_role ?? 'NONE'),
                calculation_formula: jf.rate_card_role === 'CALCULATE_VALUE' ? (jf.calculation_formula ?? null) : null,
              })),
        })),
        custom_columns: cleanedCustom,
        merged_columns: opts?.nextMerged ?? mergedCols,
      });
    },
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ['master-sheet'] });
      queryClient.invalidateQueries({ queryKey: ['organisation-services'] });
      queryClient.invalidateQueries({ queryKey: ['booking-field-schema-resolve'] });
      queryClient.invalidateQueries({ queryKey: ['rate-card-pricing-fields'] });
      if (vars?.keepOpen) {
        if (vars.nextMerged) setMergedCols(vars.nextMerged);
        setMergeDraft(null);
        toast.success('Merged column saved');
      } else {
        toast.success('Master Sheet updated');
        onClose();
      }
    },
    onError: (err: Error) => setError(err.message),
  });

  const handleSaveMerge = () => {
    if (!mergeDraft) return;
    setError('');
    if (!mergeDraft.firstPath || !mergeDraft.secondPath) {
      setError('Select both columns to merge.');
      return;
    }
    if (mergeDraft.firstPath === mergeDraft.secondPath) {
      setError('First and second columns must be different.');
      return;
    }
    const sep = mergeDraft.separatorPreset === '__CUSTOM__'
      ? mergeDraft.customSeparator
      : mergeDraft.separatorPreset;
    const firstOpt = mergeableOptions.find((o) => o.path === mergeDraft.firstPath);
    const secondOpt = mergeableOptions.find((o) => o.path === mergeDraft.secondPath);
    const label =
      mergeDraft.label.trim() ||
      `${firstOpt?.label || mergeDraft.firstPath}${sep}${secondOpt?.label || mergeDraft.secondPath}`;
    const newMerged: MasterSheetMergedColumn = {
      key: `merged_${Date.now().toString(36)}_${mergedCols.length + 1}`,
      label,
      first_path: mergeDraft.firstPath,
      separator: sep,
      second_path: mergeDraft.secondPath,
      hide_source_columns: mergeDraft.hideSourceColumns,
      use_in_export: true,
    };
    const nextMerged = [...mergedCols, newMerged];
    saveMutation.mutate({ keepOpen: true, nextMerged });
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    for (const col of dbCols) {
      if (!col.label.trim()) {
        setError(`Column header is required for "${col.key}".`);
        return;
      }
      if (col.supports_allowed_rules) {
        const overlap = findRuleOverlap(parseCommaValues(col.allowedRaw), parseCommaValues(col.notAllowedRaw));
        if (overlap.length > 0) {
          setError(`"${col.label}" has overlapping Allowed and Not Allowed values: ${overlap.join(', ')}`);
          return;
        }
      }
      for (const jf of col.json_fields) {
        if (!jf.label.trim()) {
          setError(`Sub-column header is required for "${jf.path}".`);
          return;
        }
        if (jf.supports_allowed_rules) {
          const overlap = findRuleOverlap(parseCommaValues(jf.allowedRaw), parseCommaValues(jf.notAllowedRaw));
          if (overlap.length > 0) {
            setError(`"${jf.path}" has overlapping Allowed and Not Allowed values: ${overlap.join(', ')}`);
            return;
          }
        }
      }
    }
    const normalizedCustom = customCols.map(({ allowedRaw, notAllowedRaw, isSaved: _s, ...rest }) => {
      const role: RateCardRole = rest.rate_card_role ?? 'NONE';
      const supportsAllowed = rest.type !== 'boolean' && role !== 'VALUE_STORING' && role !== 'CALCULATE_VALUE';
      return {
        ...rest,
        field_mode: (role === 'VALUE_STORING' ? 'CALCULATED' : 'OPTIONAL') as CustomFieldMode,
        rate_card_role: role,
        calculation_formula: role === 'CALCULATE_VALUE' ? (rest.calculation_formula ?? null) : null,
        required: false,
        allowed: supportsAllowed ? parseCommaValues(allowedRaw) : [],
        not_allowed: supportsAllowed ? parseCommaValues(notAllowedRaw) : [],
      };
    });
    const customErr = validateSchemaDraft('master_sheet', normalizedCustom);
    if (customErr) {
      setError(customErr);
      return;
    }
    const dbKeys = new Set(dbCols.map((c) => c.key));
    const collision = normalizedCustom.find((c) => dbKeys.has(c.key));
    if (collision) {
      setError(`Key "${collision.key}" already exists in the bookings database table.`);
      return;
    }
    saveMutation.mutate();
  };

  const addCustomColumn = () => {
    setCustomCols((prev) => {
      const taken = new Set([...dbCols.map((c) => c.key), ...prev.map((c) => c.key)]);
      const nextKey = generateUniqueColumnKey('', taken, prev.length + 1);
      return [
        ...prev,
        {
          key: nextKey,
          label: '',
          type: 'text' as CustomFieldType,
          required: false,
          field_mode: 'OPTIONAL' as CustomFieldMode,
          rate_card_role: 'NONE' as RateCardRole,
          calculation_formula: null,
          use_in_export: true,
          allowed: [],
          not_allowed: [],
          allowedRaw: '',
          notAllowedRaw: '',
          isSaved: false,
        },
      ];
    });
  };

  const handleImportColumnsCsv = (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    setError('');
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = typeof ev.target?.result === 'string' ? ev.target.result : '';
      const taken = new Set([...dbCols.map((c) => c.key), ...customCols.map((c) => c.key)]);
      const parsed = parseAdditionalColumnsCsv(text, taken, customCols.length);
      if (parsed.error) {
        setError(parsed.error);
        return;
      }
      setCustomCols((prev) => [...prev, ...parsed.rows]);
      toast.success(`Added ${parsed.rows.length} column(s) from CSV`);
    };
    reader.onerror = () => setError('Failed to read the CSV file.');
    reader.onloadend = () => {
      input.value = '';
    };
    reader.readAsText(file);
  };

  return (
    <>
    <FormModal
      isOpen={isOpen}
      onClose={onClose}
      size="wide"
      zIndexClass="z-[60]"
      title="Configure Master Sheet (bookings table)"
      subtitle="Single source of truth for booking column headers, export inclusion, and software-level Allowed / Not Allowed rules based on database column type. Columns can only be added or edited here."
      error={error}
      onSubmit={handleSave}
      bodyClassName="space-y-6"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isLoading || saveMutation.isPending}
            className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition"
          >
            <CheckCircle2 className="h-4 w-4" />
            {saveMutation.isPending ? 'Saving Master Sheet…' : 'Save Master Sheet'}
          </button>
        </>
      }
    >
      {isLoading ? (
        <div className="py-10 text-center text-sm text-slate-400">Loading bookings table schema…</div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-2">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => { setActiveCategory('PASSENGER'); setError(''); }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  activeCategory === 'PASSENGER'
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-white'
                }`}
              >
                Passenger Service Master Sheet
              </button>
              <button
                type="button"
                onClick={() => { setActiveCategory('CARGO'); setError(''); }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  activeCategory === 'CARGO'
                    ? 'bg-amber-600 text-white'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-white'
                }`}
              >
                Cargo Service Master Sheet
              </button>
            </div>
            <span className="text-[11px] text-slate-400 px-2">
              {activeCategory === 'PASSENGER'
                ? 'Passenger pickup/drop & timing fields live inside route_info.passengers[]'
                : 'Cargo pickup/drop & timing fields live inside route_info.cargo_items[]'}
            </span>
          </div>

          {/* Database Table Columns */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-cyan-400" />
                <h3 className="text-sm font-semibold text-white">
                  Booking Table Database Columns (<span className="font-mono text-cyan-300">bookings</span>)
                </h3>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-[11px] text-slate-400">
                  JSONB columns open below into detailed sub-fields
                </span>
                <button
                  type="button"
                  onClick={() => openMergeDialog()}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-500/20"
                >
                  <GitMerge className="h-3.5 w-3.5" /> Merge Column
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const jsonKeys = dbCols.filter((c) => c.db_type === 'JSONB' && c.key !== 'custom_fields').map((c) => c.key);
                    const allOpen = jsonKeys.every((k) => expandedJsonb[k] !== false);
                    setExpandedJsonb(Object.fromEntries(jsonKeys.map((k) => [k, !allOpen])));
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-cyan-300 hover:bg-slate-800"
                >
                  {dbCols.filter((c) => c.db_type === 'JSONB' && c.key !== 'custom_fields').every((c) => expandedJsonb[c.key] !== false)
                    ? 'Collapse all JSONB'
                    : 'Expand all JSONB'}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/70">
              <table className="w-full min-w-[1650px] table-fixed text-left text-xs text-slate-300">
                <colgroup>
                  <col className="w-[210px]" />
                  <col className="w-[240px]" />
                  <col className="w-[220px]" />
                  <col className="w-[120px]" />
                  <col className="w-[150px]" />
                  <col className="w-[160px]" />
                  <col className="w-[160px]" />
                  <col className="w-[270px]" />
                  <col className="w-[120px]" />
                </colgroup>
                <thead className="border-b border-slate-800 bg-slate-900/90 text-[11px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5">Main Column Header</th>
                    <th className="px-3 py-2.5">Sub Column Header</th>
                    <th className="px-3 py-2.5">Key / Path</th>
                    <th className="px-3 py-2.5">DB Type</th>
                    <th className="px-3 py-2.5">Use in Export Sheet</th>
                    <th className="px-3 py-2.5">Allowed Values (Software)</th>
                    <th className="px-3 py-2.5">Not Allowed Values (Software)</th>
                    <th className="px-3 py-2.5">Ratecard / Calculation Action</th>
                    <th className="px-2 py-2.5 text-right" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {dbCols.map((col, idx) => {
                    if (col.key === 'custom_fields') return null;
                    const isCustomFieldsCol = false;
                    const subRows: JsonFieldDraft[] = col.json_fields;
                    const isJsonb = col.db_type === 'JSONB';
                    const isExpanded = isJsonb && expandedJsonb[col.key] !== false;
                    return (
                      <Fragment key={col.key}>
                        <tr
                          draggable={armedDrag?.section === 'db' && armedDrag.index === idx}
                          onDragStart={() => setDraggingRow({ section: 'db', index: idx })}
                          onDragOver={(e) => {
                            if (draggingRow?.section === 'db') e.preventDefault();
                          }}
                          onDrop={() => {
                            if (draggingRow?.section === 'db') {
                              setDbCols((prev) => moveRow(prev, draggingRow.index, idx));
                            }
                            setDraggingRow(null);
                            setArmedDrag(null);
                          }}
                          onDragEnd={() => {
                            setDraggingRow(null);
                            setArmedDrag(null);
                          }}
                          className="hover:bg-slate-900/40"
                        >
                          <td className="px-3 py-2 min-w-[200px]">
                            <div className="flex items-center gap-1.5">
                              {isJsonb && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedJsonb((prev) => ({
                                      ...prev,
                                      [col.key]: prev[col.key] === false,
                                    }))
                                  }
                                  title={isExpanded ? 'Collapse JSONB details' : 'Open JSONB details'}
                                  className="shrink-0 rounded border border-cyan-500/30 bg-cyan-500/10 p-1 text-cyan-300 hover:bg-cyan-500/20"
                                >
                                  {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                                </button>
                              )}
                              <input
                                type="text"
                                value={col.label}
                                onChange={(e) =>
                                  setDbCols((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, label: e.target.value } : row))
                                  )
                                }
                                className={inputCls}
                              />
                            </div>
                          </td>
                          <td className="px-3 py-2 text-slate-600">—</td>
                          <td className="px-3 py-2 font-mono text-[11px] text-cyan-300 truncate" title={col.key}>
                            {col.key}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                              {col.db_type}
                              {isJsonb && (
                                <span className="text-cyan-300">· {subRows.length} fields</span>
                              )}
                            </span>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <SearchableSelect
                                value={col.use_in_export ? 'YES' : 'NO'}
                                onChange={(e) =>
                                  setDbCols((prev) =>
                                    prev.map((row, i) =>
                                      i === idx ? { ...row, use_in_export: e.target.value === 'YES' } : row
                                    )
                                  )
                                }
                                className={`rounded-lg border px-2 py-1 text-xs font-semibold ${
                                  col.use_in_export
                                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                    : 'border-slate-700 bg-slate-900 text-slate-400'
                                }`}
                              >
                                <option value="YES">Yes</option>
                                <option value="NO">No</option>
                              </SearchableSelect>
                              {!isJsonb && (
                                <button
                                  type="button"
                                  onClick={() => openMergeDialog(col.key)}
                                  title={`Merge ${col.label} with another column`}
                                  className="rounded border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-1 text-[10px] font-medium text-indigo-300 hover:bg-indigo-500/20"
                                >
                                  Merge
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2 min-w-[180px]">
                            {col.supports_allowed_rules ? (
                              <input
                                type="text"
                                value={col.allowedRaw}
                                onChange={(e) =>
                                  setDbCols((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, allowedRaw: e.target.value } : row))
                                  )
                                }
                                placeholder="Comma-separated (optional)"
                                className={inputCls}
                              />
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                                <Lock className="h-3 w-3" /> {isJsonb ? 'Configured per sub-field below' : `Locked by DB type (${col.db_type})`}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {col.supports_allowed_rules ? (
                              <input
                                type="text"
                                value={col.notAllowedRaw}
                                onChange={(e) =>
                                  setDbCols((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, notAllowedRaw: e.target.value } : row))
                                  )
                                }
                                placeholder="Comma-separated (optional)"
                                className={inputCls}
                              />
                            ) : (
                              <span className="text-[11px] text-slate-600">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {col.system_managed || isCustomFieldsCol ? (
                              <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                                <Lock className="h-3 w-3" /> {isCustomFieldsCol ? 'Per column below' : 'System'}
                              </span>
                            ) : isJsonb ? (
                              <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                                <Lock className="h-3 w-3" /> Per sub-field below
                              </span>
                            ) : (
                              <div className="space-y-1">
                                <div className="flex items-center gap-1.5">
                                  <SearchableSelect
                                    aria-label={`${col.label || col.key} Master Sheet Action`}
                                    value={col.rate_card_role}
                                    onChange={(e) => {
                                      const nextRole = e.target.value as RateCardRole;
                                      setDbCols((prev) =>
                                        prev.map((row, i) =>
                                          i === idx ? { ...row, rate_card_role: nextRole } : row,
                                        ),
                                      );
                                      if (nextRole === 'CALCULATE_VALUE') {
                                        setCalcTarget({ section: 'db', colIdx: idx });
                                      }
                                    }}
                                    className={inputCls}
                                  >
                                    <option value="NONE">None</option>
                                    <option value="DECIDING_FACTOR">RateCard Deciding Factor</option>
                                    <option value="CALCULATE_VALUE">Calculated Value</option>
                                  </SearchableSelect>
                                  {col.rate_card_role === 'CALCULATE_VALUE' && (
                                    <button
                                      type="button"
                                      onClick={() => setCalcTarget({ section: 'db', colIdx: idx })}
                                      title={col.calculation_formula?.expression || 'Open Calculation Engine'}
                                      className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-2 py-1 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-500/20"
                                    >
                                      <Calculator className="h-3 w-3" />
                                      {col.calculation_formula?.expression ? 'Formula' : 'Set'}
                                    </button>
                                  )}
                                </div>
                                {col.rate_card_role === 'CALCULATE_VALUE' && col.calculation_formula?.expression && (
                                  <div
                                    className="truncate font-mono text-[10px] text-indigo-300"
                                    title={col.calculation_formula.expression}
                                  >
                                    = {col.calculation_formula.expression}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="px-2 py-2 text-right whitespace-nowrap">
                            <RowMoveControls
                              label={col.label || col.key}
                              index={idx}
                              total={dbCols.length}
                              onArmDrag={() => setArmedDrag({ section: 'db', index: idx })}
                              onDisarmDrag={() => setArmedDrag(null)}
                              onMoveUp={() => setDbCols((prev) => moveRow(prev, idx, idx - 1))}
                              onMoveDown={() => setDbCols((prev) => moveRow(prev, idx, idx + 1))}
                            />
                          </td>
                        </tr>
                        {isExpanded && subRows.length === 0 && isCustomFieldsCol && (
                          <tr className="bg-slate-900/30">
                            <td colSpan={9} className="px-8 py-2 text-[11px] text-slate-500">
                              ↳ No extra columns inside <code className="font-mono text-cyan-300">custom_fields</code> yet — add them in Additional Master Sheet Columns below.
                            </td>
                          </tr>
                        )}
                        {isExpanded && subRows.map((jf, jfIdx) => (
                          <tr key={`${col.key}:${jf.key}`} className="bg-slate-900/35 hover:bg-slate-900/55">
                            <td className="py-2 pl-7 pr-3">
                              <span className="block truncate text-xs text-slate-400" title={col.label || col.key}>
                                ↳ {col.label || col.key}
                              </span>
                            </td>
                            <td className="px-3 py-2">
                              {isCustomFieldsCol ? (
                                <span className="text-xs font-medium text-slate-200">{jf.label}</span>
                              ) : (
                                <input
                                  type="text"
                                  value={jf.label}
                                  onChange={(e) =>
                                    setDbCols((prev) =>
                                      prev.map((row, i) =>
                                        i === idx
                                          ? {
                                              ...row,
                                              json_fields: row.json_fields.map((sub, si) =>
                                                si === jfIdx ? { ...sub, label: e.target.value } : sub
                                              ),
                                            }
                                          : row
                                      )
                                    )
                                  }
                                  className={inputCls}
                                />
                              )}
                              {(jf.group || jf.description) && (
                                <div className="mt-1 flex flex-wrap items-start gap-1.5">
                                  {jf.group && (
                                    <span className="shrink-0 rounded border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">
                                      {jf.group}
                                    </span>
                                  )}
                                  {jf.description && (
                                    <span className="text-[11px] leading-snug text-slate-400">
                                      {jf.description}
                                    </span>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-[11px] text-cyan-200/80 truncate" title={jf.path}>
                              {jf.path}
                            </td>
                            <td className="px-3 py-1.5 whitespace-nowrap">
                              <span className="inline-flex items-center rounded border border-cyan-500/20 bg-slate-950 px-2 py-0.5 font-mono text-[10px] text-cyan-300">
                                {jf.data_type}
                              </span>
                            </td>
                            <td className="px-3 py-1.5 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                {isCustomFieldsCol ? (
                                  <span className={jf.use_in_export ? 'text-emerald-300 font-semibold' : 'text-slate-500'}>
                                    {jf.use_in_export ? 'Yes' : 'No'}
                                  </span>
                                ) : (
                                  <SearchableSelect
                                    value={jf.use_in_export ? 'YES' : 'NO'}
                                    onChange={(e) => {
                                      const enabled = e.target.value === 'YES';
                                      setDbCols((prev) =>
                                        prev.map((row, i) =>
                                          i === idx
                                            ? {
                                                ...row,
                                                ...(enabled ? { use_in_export: true } : {}),
                                                json_fields: row.json_fields.map((sub, si) =>
                                                  si === jfIdx ? { ...sub, use_in_export: enabled } : sub
                                                ),
                                              }
                                            : row
                                        )
                                      );
                                    }}
                                    className={`rounded-lg border px-2 py-1 text-xs font-semibold ${
                                      jf.use_in_export
                                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                        : 'border-slate-700 bg-slate-900 text-slate-400'
                                    }`}
                                  >
                                    <option value="YES">Yes</option>
                                    <option value="NO">No</option>
                                  </SearchableSelect>
                                )}
                                <button
                                  type="button"
                                  onClick={() => openMergeDialog(jf.path)}
                                  title={`Merge ${jf.label} with another column`}
                                  className="rounded border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-1 text-[10px] font-medium text-indigo-300 hover:bg-indigo-500/20"
                                >
                                  Merge
                                </button>
                              </div>
                            </td>
                            <td className="px-3 py-1.5 min-w-[180px]">
                              {isCustomFieldsCol ? (
                                <span className="text-[11px] text-slate-400">
                                  {jf.allowedRaw || 'Managed below'}
                                </span>
                              ) : jf.supports_allowed_rules ? (
                                <input
                                  type="text"
                                  value={jf.allowedRaw}
                                  onChange={(e) =>
                                    setDbCols((prev) =>
                                      prev.map((row, i) =>
                                        i === idx
                                          ? {
                                              ...row,
                                              json_fields: row.json_fields.map((sub, si) =>
                                                si === jfIdx ? { ...sub, allowedRaw: e.target.value } : sub
                                              ),
                                            }
                                          : row
                                      )
                                    )
                                  }
                                  placeholder="Comma-separated (optional)"
                                  className={inputCls}
                                />
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                                  <Lock className="h-3 w-3" /> Locked by type ({jf.data_type})
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-1.5">
                              {isCustomFieldsCol ? (
                                <span className="text-[11px] text-slate-500">
                                  {jf.notAllowedRaw || '—'}
                                </span>
                              ) : jf.supports_allowed_rules ? (
                                <input
                                  type="text"
                                  value={jf.notAllowedRaw}
                                  onChange={(e) =>
                                    setDbCols((prev) =>
                                      prev.map((row, i) =>
                                        i === idx
                                          ? {
                                              ...row,
                                              json_fields: row.json_fields.map((sub, si) =>
                                                si === jfIdx ? { ...sub, notAllowedRaw: e.target.value } : sub
                                              ),
                                            }
                                          : row
                                      )
                                    )
                                  }
                                  placeholder="Comma-separated (optional)"
                                  className={inputCls}
                                />
                              ) : (
                                <span className="text-[11px] text-slate-600">—</span>
                              )}
                            </td>
                            <td className="px-3 py-1.5">
                              {isCustomFieldsCol ? (
                                <span className="text-[11px] text-slate-400">
                                  {jf.group}
                                </span>
                              ) : jf.system_managed ? (
                                <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                                  <Lock className="h-3 w-3" /> System
                                </span>
                              ) : (
                                <div className="space-y-1">
                                  <div className="flex items-center gap-1.5">
                                    <SearchableSelect
                                      aria-label={`${jf.path} Master Sheet Action`}
                                      value={jf.rate_card_role}
                                      onChange={(e) => {
                                        const nextRole = e.target.value as RateCardRole;
                                        setDbCols((prev) =>
                                          prev.map((row, i) =>
                                            i === idx
                                              ? {
                                                  ...row,
                                                  json_fields: row.json_fields.map((sub, si) =>
                                                    si === jfIdx ? { ...sub, rate_card_role: nextRole } : sub,
                                                  ),
                                                }
                                              : row,
                                          ),
                                        );
                                        if (nextRole === 'CALCULATE_VALUE') {
                                          setCalcTarget({ section: 'json', colIdx: idx, jfIdx });
                                        }
                                      }}
                                      className={inputCls}
                                    >
                                      <option value="NONE">None</option>
                                      <option value="DECIDING_FACTOR">RateCard Deciding Factor</option>
                                      {!jf.is_array_item && (
                                        <option value="CALCULATE_VALUE">Calculated Value</option>
                                      )}
                                    </SearchableSelect>
                                    {jf.rate_card_role === 'CALCULATE_VALUE' && !jf.is_array_item && (
                                      <button
                                        type="button"
                                        onClick={() => setCalcTarget({ section: 'json', colIdx: idx, jfIdx })}
                                        title={jf.calculation_formula?.expression || 'Open Calculation Engine'}
                                        className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-2 py-1 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-500/20"
                                      >
                                        <Calculator className="h-3 w-3" />
                                        {jf.calculation_formula?.expression ? 'Formula' : 'Set'}
                                      </button>
                                    )}
                                  </div>
                                  {jf.rate_card_role === 'CALCULATE_VALUE' && jf.calculation_formula?.expression && (
                                    <div
                                      className="truncate font-mono text-[10px] text-indigo-300"
                                      title={jf.calculation_formula.expression}
                                    >
                                      = {jf.calculation_formula.expression}
                                    </div>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="px-2 py-1.5" />
                          </tr>
                        ))}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Merged Export Columns */}
          {mergedCols.length > 0 && (
            <div className="space-y-2 border-t border-slate-800 pt-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    Merged Export Columns ({mergedCols.length})
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Combined columns exported as a single CSV column using your chosen separator.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => openMergeDialog()}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-xs font-semibold text-indigo-300 hover:bg-indigo-500/20"
                >
                  <GitMerge className="h-3.5 w-3.5" /> Merge Column
                </button>
              </div>
              <div className="space-y-2">
                {mergedCols.map((m, mIdx) => (
                  <div
                    key={m.key}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/25 bg-slate-950/70 px-3 py-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="font-semibold text-white">{m.label}</div>
                      <div className="font-mono text-[11px] text-slate-400">
                        <span className="text-cyan-300">{m.first_path}</span>
                        <span className="mx-1.5 rounded bg-indigo-500/15 px-1.5 py-0.5 text-indigo-300">
                          {JSON.stringify(m.separator)}
                        </span>
                        <span className="text-cyan-300">{m.second_path}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={m.hide_source_columns}
                          onChange={(e) =>
                            setMergedCols((prev) =>
                              prev.map((row, i) =>
                                i === mIdx ? { ...row, hide_source_columns: e.target.checked } : row
                              )
                            )
                          }
                          className="rounded border-slate-700"
                        />
                        Hide source columns
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          setMergedCols((prev) => prev.filter((_, i) => i !== mIdx))
                        }
                        className="rounded p-1.5 text-slate-400 hover:bg-rose-500/10 hover:text-rose-400"
                        title="Remove merged column"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Extra Master Sheet Columns stored inside bookings.custom_fields */}
          <div className="space-y-3 border-t border-slate-800 pt-4">
            <div>
              <h3 className="text-sm font-semibold text-white">
                Additional Master Sheet Columns (<span className="font-mono text-xs text-cyan-300">bookings.custom_fields</span>)
              </h3>
              <p className="text-[11px] text-slate-400">
                Define extra booking or numeric columns here, then configure whether each column is Optional, Required, or Calculated (Rate Card) when creating a Service.
              </p>
            </div>

            {customCols.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-800 py-5 text-center text-xs text-slate-500">
                No additional Master Sheet columns yet. Use &ldquo;Add Column&rdquo; below if you need extra columns beyond the base database columns.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/70">
                <table className="w-full min-w-[1440px] table-fixed text-left text-xs text-slate-300">
                  <colgroup>
                    <col className="w-[240px]" />
                    <col className="w-[220px]" />
                    <col className="w-[120px]" />
                    <col className="w-[150px]" />
                    <col className="w-[160px]" />
                    <col className="w-[160px]" />
                    <col className="w-[270px]" />
                    <col className="w-[120px]" />
                  </colgroup>
                  <thead className="border-b border-slate-800 bg-slate-900/90 text-[11px] uppercase tracking-wider text-slate-400">
                    <tr>
                      <th className="px-3 py-2.5">Column Header *</th>
                      <th className="px-3 py-2.5">Key *</th>
                      <th className="px-3 py-2.5">Type</th>
                      <th className="px-3 py-2.5">Use in Export Sheet</th>
                      <th className="px-3 py-2.5">Allowed Values (Software)</th>
                      <th className="px-3 py-2.5">Not Allowed Values (Software)</th>
                      <th className="px-3 py-2.5">Ratecard / Calculation Action</th>
                      <th className="px-2 py-2.5 text-right" aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {customCols.map((col, idx) => {
                      const role: RateCardRole = col.rate_card_role ?? 'NONE';
                      const canConfigureAllowed =
                        col.type !== 'boolean' && role !== 'VALUE_STORING' && role !== 'CALCULATE_VALUE';
                      return (
                        <tr
                          key={idx}
                          draggable={armedDrag?.section === 'custom' && armedDrag.index === idx}
                          onDragStart={() => setDraggingRow({ section: 'custom', index: idx })}
                          onDragOver={(e) => {
                            if (draggingRow?.section === 'custom') e.preventDefault();
                          }}
                          onDrop={() => {
                            if (draggingRow?.section === 'custom') {
                              setCustomCols((prev) => moveRow(prev, draggingRow.index, idx));
                            }
                            setDraggingRow(null);
                            setArmedDrag(null);
                          }}
                          onDragEnd={() => {
                            setDraggingRow(null);
                            setArmedDrag(null);
                          }}
                          className="hover:bg-slate-900/40"
                        >
                          <td className="px-3 py-2">
                            <input
                              type="text"
                              value={col.label}
                              onChange={(e) => {
                                const nextLabel = e.target.value;
                                setCustomCols((prev) => {
                                  const otherKeys = new Set([
                                    ...dbCols.map((c) => c.key),
                                    ...prev.filter((_, i) => i !== idx).map((c) => c.key),
                                  ]);
                                  return prev.map((row, i) => {
                                    if (i !== idx) return row;
                                    const nextKey = row.isSaved
                                      ? row.key
                                      : generateUniqueColumnKey(nextLabel, otherKeys, idx + 1);
                                    return { ...row, label: nextLabel, key: nextKey };
                                  });
                                });
                              }}
                              placeholder="e.g. Cost Center"
                              className={inputCls}
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="text"
                              readOnly
                              disabled
                              value={col.key}
                              title="Auto-generated from Column Header (non-editable)"
                              placeholder="auto_generated_key"
                              className={`${inputCls} font-mono cursor-not-allowed bg-slate-950 text-cyan-300`}
                            />
                          </td>
                          <td className="px-3 py-2">
                            <SearchableSelect
                              value={col.type}
                              onChange={(e) => {
                                const nextType = e.target.value as CustomFieldType;
                                setCustomCols((prev) =>
                                  prev.map((row, i) =>
                                    i === idx ? { ...row, type: nextType } : row
                                  )
                                );
                              }}
                              className={inputCls}
                            >
                              <option value="text">Text</option>
                              <option value="number">Number</option>
                              <option value="select">Select</option>
                              <option value="date">Date</option>
                              <option value="time">Time</option>
                              <option value="boolean">Boolean</option>
                            </SearchableSelect>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <SearchableSelect
                                value={col.use_in_export ? 'YES' : 'NO'}
                                onChange={(e) =>
                                  setCustomCols((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, use_in_export: e.target.value === 'YES' } : row))
                                  )
                                }
                                className={`rounded-lg border px-2 py-1 text-xs font-semibold ${
                                  col.use_in_export
                                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                    : 'border-slate-700 bg-slate-900 text-slate-400'
                                }`}
                              >
                                <option value="YES">Yes</option>
                                <option value="NO">No</option>
                              </SearchableSelect>
                              {col.key.trim() && (
                                <button
                                  type="button"
                                  onClick={() => openMergeDialog(`custom_fields.${col.key.trim()}`)}
                                  title={`Merge ${col.label || col.key} with another column`}
                                  className="rounded border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-1 text-[10px] font-medium text-indigo-300 hover:bg-indigo-500/20"
                                >
                                  Merge
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            {canConfigureAllowed ? (
                              <input
                                type="text"
                                value={col.allowedRaw}
                                onChange={(e) =>
                                  setCustomCols((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, allowedRaw: e.target.value } : row))
                                  )
                                }
                                placeholder="Comma-separated (optional)"
                                className={inputCls}
                              />
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                                <Lock className="h-3 w-3" /> Locked by type (Boolean)
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {canConfigureAllowed ? (
                              <input
                                type="text"
                                value={col.notAllowedRaw}
                                onChange={(e) =>
                                  setCustomCols((prev) =>
                                    prev.map((row, i) => (i === idx ? { ...row, notAllowedRaw: e.target.value } : row))
                                  )
                                }
                                placeholder="Comma-separated (optional)"
                                className={inputCls}
                              />
                            ) : (
                              <span className="text-[11px] text-slate-600">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5">
                                <SearchableSelect
                                  aria-label={`${col.label || col.key || `Row ${idx + 1}`} Master Sheet Action`}
                                  value={role}
                                  onChange={(e) => {
                                    const nextRole = e.target.value as RateCardRole;
                                    setCustomCols((prev) =>
                                      prev.map((row, i) => {
                                        if (i !== idx) return row;
                                        const forceNumber = nextRole === 'VALUE_STORING' || nextRole === 'CALCULATE_VALUE';
                                        return {
                                          ...row,
                                          rate_card_role: nextRole,
                                          type: forceNumber && row.type !== 'number' ? 'number' : row.type,
                                          field_mode: nextRole === 'VALUE_STORING' ? 'CALCULATED' : 'OPTIONAL',
                                        };
                                      }),
                                    );
                                    if (nextRole === 'CALCULATE_VALUE') {
                                      setCalcTarget({ section: 'custom', colIdx: idx });
                                    }
                                  }}
                                  className={inputCls}
                                >
                                  <option value="NONE">None</option>
                                  <option value="DECIDING_FACTOR">RateCard Deciding Factor</option>
                                  <option value="VALUE_STORING">RateCard Storing Value</option>
                                  <option value="CALCULATE_VALUE">Calculated Value</option>
                                </SearchableSelect>
                                {role === 'CALCULATE_VALUE' && (
                                  <button
                                    type="button"
                                    onClick={() => setCalcTarget({ section: 'custom', colIdx: idx })}
                                    title={col.calculation_formula?.expression || 'Open Calculation Engine'}
                                    className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-2 py-1.5 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-500/20"
                                  >
                                    <Calculator className="h-3 w-3" />
                                    {col.calculation_formula?.expression ? 'Edit' : 'Set'}
                                  </button>
                                )}
                              </div>
                              {role === 'CALCULATE_VALUE' && col.calculation_formula?.expression && (
                                <div
                                  className="truncate font-mono text-[10px] text-indigo-300"
                                  title={col.calculation_formula.expression}
                                >
                                  = {col.calculation_formula.expression}
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="px-2 py-2 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-0.5">
                              <RowMoveControls
                                label={col.label || col.key || `row ${idx + 1}`}
                                index={idx}
                                total={customCols.length}
                                onArmDrag={() => setArmedDrag({ section: 'custom', index: idx })}
                                onDisarmDrag={() => setArmedDrag(null)}
                                onMoveUp={() => setCustomCols((prev) => moveRow(prev, idx, idx - 1))}
                                onMoveDown={() => setCustomCols((prev) => moveRow(prev, idx, idx + 1))}
                              />
                              <button
                                type="button"
                                onClick={() => setCustomCols((prev) => prev.filter((_, i) => i !== idx))}
                                className="rounded p-1 text-slate-400 hover:bg-rose-500/10 hover:text-rose-400"
                                title="Remove column"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={csvInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  aria-label="Import additional columns CSV"
                  onChange={handleImportColumnsCsv}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={downloadAdditionalColumnsTemplate}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5" /> CSV Template
                </button>
                <button
                  type="button"
                  onClick={() => csvInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-1.5 text-xs font-semibold text-indigo-300 hover:bg-indigo-500/20"
                >
                  <Upload className="h-3.5 w-3.5" /> Import CSV
                </button>
              </div>
              <button
                type="button"
                onClick={() => addCustomColumn()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20"
              >
                <Plus className="h-3.5 w-3.5" /> Add Column
              </button>
            </div>
          </div>
        </>
      )}
    </FormModal>
    {mergeDraft && (
      <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
        <div
          role="dialog"
          aria-label="Merge Columns for Export"
          className="w-full max-w-2xl rounded-2xl border border-indigo-500/40 bg-slate-900 p-5 shadow-2xl space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-indigo-200">
              <GitMerge className="h-4 w-4 text-indigo-400" />
              <span>Merge Columns for Export</span>
            </div>
            <button
              type="button"
              onClick={() => setMergeDraft(null)}
              className="text-xs text-slate-400 hover:text-white"
            >
              Cancel
            </button>
          </div>
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">First Column</label>
              <SearchableSelect
                aria-label="Merge first column"
                value={mergeDraft.firstPath}
                onChange={(e) => setMergeDraft({ ...mergeDraft, firstPath: e.target.value })}
                className={inputCls}
              >
                {mergeableOptions.map((o) => (
                  <option key={o.path} value={o.path}>
                    {o.label} ({o.path})
                  </option>
                ))}
              </SearchableSelect>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Second Column</label>
              <SearchableSelect
                aria-label="Merge second column"
                value={mergeDraft.secondPath}
                onChange={(e) => setMergeDraft({ ...mergeDraft, secondPath: e.target.value })}
                className={inputCls}
              >
                {mergeableOptions
                  .filter((o) => o.path !== mergeDraft.firstPath)
                  .map((o) => (
                    <option key={o.path} value={o.path}>
                      {o.label} ({o.path})
                    </option>
                  ))}
              </SearchableSelect>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Separator</label>
              <SearchableSelect
                aria-label="Merge separator"
                value={mergeDraft.separatorPreset}
                onChange={(e) => setMergeDraft({ ...mergeDraft, separatorPreset: e.target.value })}
                className={inputCls}
              >
                <option value=" -> ">Arrow ( -&gt; )</option>
                <option value=" - ">Dash ( - )</option>
                <option value=" | ">Pipe ( | )</option>
                <option value=", ">Comma ( , )</option>
                <option value=" / ">Slash ( / )</option>
                <option value=" ">Space ( )</option>
                <option value="__CUSTOM__">Custom...</option>
              </SearchableSelect>
              {mergeDraft.separatorPreset === '__CUSTOM__' && (
                <input
                  type="text"
                  aria-label="Custom separator"
                  placeholder="Custom separator"
                  value={mergeDraft.customSeparator}
                  onChange={(e) => setMergeDraft({ ...mergeDraft, customSeparator: e.target.value })}
                  className={`${inputCls} mt-1.5`}
                />
              )}
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Merged Column Header</label>
              <input
                type="text"
                aria-label="Merged column header"
                placeholder="Auto from selected columns"
                value={mergeDraft.label}
                onChange={(e) => setMergeDraft({ ...mergeDraft, label: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-3">
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={mergeDraft.hideSourceColumns}
                onChange={(e) => setMergeDraft({ ...mergeDraft, hideSourceColumns: e.target.checked })}
                className="rounded border-slate-700"
              />
              Hide the two separate source columns when exporting CSV
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setMergeDraft(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saveMutation.isPending}
                onClick={handleSaveMerge}
                className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      </div>
    )}
    {calcTarget && (
      <CalculationEngineModal
        isOpen={Boolean(calcTarget)}
        targetLabel={
          calcTarget.section === 'custom'
            ? (customCols[calcTarget.colIdx]?.label || customCols[calcTarget.colIdx]?.key || 'Custom Column')
            : calcTarget.section === 'db'
              ? (dbCols[calcTarget.colIdx]?.label || dbCols[calcTarget.colIdx]?.key || 'Column')
              : (dbCols[calcTarget.colIdx]?.json_fields[calcTarget.jfIdx]?.label || 'Field')
        }
        targetKey={
          calcTarget.section === 'custom'
            ? (customCols[calcTarget.colIdx]?.key || '')
            : calcTarget.section === 'db'
              ? (dbCols[calcTarget.colIdx]?.key || '')
              : (dbCols[calcTarget.colIdx]?.json_fields[calcTarget.jfIdx]?.path || '')
        }
        initialFormula={
          calcTarget.section === 'custom'
            ? customCols[calcTarget.colIdx]?.calculation_formula
            : calcTarget.section === 'db'
              ? dbCols[calcTarget.colIdx]?.calculation_formula
              : dbCols[calcTarget.colIdx]?.json_fields[calcTarget.jfIdx]?.calculation_formula
        }
        availableFields={availableFormulaFields}
        onClose={() => setCalcTarget(null)}
        onSave={(formula) => {
          if (calcTarget.section === 'custom') {
            setCustomCols((prev) =>
              prev.map((row, i) =>
                i === calcTarget.colIdx
                  ? { ...row, rate_card_role: 'CALCULATE_VALUE', calculation_formula: formula }
                  : row,
              ),
            );
          } else if (calcTarget.section === 'db') {
            setDbCols((prev) =>
              prev.map((row, i) =>
                i === calcTarget.colIdx
                  ? { ...row, rate_card_role: 'CALCULATE_VALUE', calculation_formula: formula }
                  : row,
              ),
            );
          } else {
            setDbCols((prev) =>
              prev.map((row, i) =>
                i === calcTarget.colIdx
                  ? {
                      ...row,
                      json_fields: row.json_fields.map((sub, si) =>
                        si === calcTarget.jfIdx
                          ? { ...sub, rate_card_role: 'CALCULATE_VALUE', calculation_formula: formula }
                          : sub,
                      ),
                    }
                  : row,
              ),
            );
          }
          setCalcTarget(null);
          toast.success('Calculation formula configured');
        }}
      />
    )}
    </>
  );
}
