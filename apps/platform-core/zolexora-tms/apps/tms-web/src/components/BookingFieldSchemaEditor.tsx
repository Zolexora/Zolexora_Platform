import { Plus, Trash2, AlertTriangle } from 'lucide-react';
import {
  PRESET_DEFAULTS,
  STANDARD_FIELD_LABELS,
  findRuleOverlap,
  getFieldMode,
  parseCommaValues,
  type CustomFieldDefinition,
  type CustomFieldType,
  type PresetType,
  type StandardFieldRule,
} from '../features/booking-field-schemas/api';

export interface SchemaDraftValue {
  schema_name: string;
  preset_type: PresetType;
  standard_fields: Record<string, StandardFieldRule>;
  custom_fields: CustomFieldDefinition[];
}

interface Props {
  value: SchemaDraftValue;
  onChange: (next: SchemaDraftValue) => void;
  title?: string;
  subtitle?: string;
  fieldsOnly?: boolean;
}

const inputCls =
  'w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none';

function slugifyKey(label: string): string {
  const cleaned = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return 'field_1';
  return /^[a-z]/.test(cleaned) ? cleaned.slice(0, 64) : `f_${cleaned}`.slice(0, 64);
}

export function BookingFieldSchemaEditor({ value, onChange, title, subtitle, fieldsOnly = false }: Props) {
  const handlePresetChange = (preset: PresetType) => {
    onChange({
      ...value,
      preset_type: preset,
      standard_fields: { ...PRESET_DEFAULTS[preset] },
    });
  };

  const handleRuleChange = (key: string, rule: StandardFieldRule) => {
    onChange({
      ...value,
      standard_fields: { ...value.standard_fields, [key]: rule },
    });
  };

  const addCustomField = () => {
    const idx = value.custom_fields.length + 1;
    onChange({
      ...value,
      custom_fields: [
        ...value.custom_fields,
        {
          key: `custom_field_${idx}`,
          label: `Custom Field ${idx}`,
          type: 'text',
          required: false,
          field_mode: 'OPTIONAL',
          allowed: [],
          not_allowed: [],
        },
      ],
    });
  };

  const updateField = (idx: number, patch: Partial<CustomFieldDefinition>) => {
    const next = value.custom_fields.map((f, i) => (i === idx ? { ...f, ...patch } : f));
    onChange({ ...value, custom_fields: next });
  };

  const removeField = (idx: number) => {
    onChange({
      ...value,
      custom_fields: value.custom_fields.filter((_, i) => i !== idx),
    });
  };

  return (
    <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
      {(title || subtitle) && (
        <div>
          {title && <h4 className="text-sm font-semibold text-white">{title}</h4>}
          {subtitle && <p className="text-xs text-slate-400 mt-0.5">{subtitle}</p>}
        </div>
      )}

      {!fieldsOnly && <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-300 mb-1">
            Schema Name *
          </label>
          <input
            type="text"
            value={value.schema_name}
            onChange={(e) => onChange({ ...value, schema_name: e.target.value })}
            placeholder="e.g. XYZ_CARGO_MAIN"
            className={inputCls}
            required
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-300 mb-1">
            Booking Preset *
          </label>
          <select
            value={value.preset_type}
            onChange={(e) => handlePresetChange(e.target.value as PresetType)}
            className={inputCls}
          >
            <option value="PASSENGER_STANDARD">PASSENGER_STANDARD</option>
            <option value="CARGO_STANDARD">CARGO_STANDARD</option>
            <option value="CUSTOM">CUSTOM</option>
          </select>
        </div>
      </div>}

      {!fieldsOnly && <div>
        <p className="text-xs font-medium text-slate-300 mb-2">Standard Field Rules</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {Object.entries(STANDARD_FIELD_LABELS).map(([key, label]) => (
            <div
              key={key}
              className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-1.5"
            >
              <span className="text-xs text-slate-300">{label}</span>
              <select
                value={value.standard_fields[key] ?? 'OPTIONAL'}
                onChange={(e) => handleRuleChange(key, e.target.value as StandardFieldRule)}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-white focus:border-cyan-500 focus:outline-none"
              >
                <option value="REQUIRED">REQUIRED</option>
                <option value="OPTIONAL">OPTIONAL</option>
                <option value="HIDDEN">HIDDEN</option>
              </select>
            </div>
          ))}
        </div>
      </div>}

      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <p className="text-xs font-medium text-slate-300">
            {fieldsOnly ? 'Service Columns' : 'Custom Fields'} ({value.custom_fields.length})
          </p>
          <button
            type="button"
            onClick={addCustomField}
            className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
          >
            <Plus className="h-3.5 w-3.5" /> Add Field
          </button>
        </div>

        {value.custom_fields.map((field, idx) => {
          const overlap = findRuleOverlap(field.allowed, field.not_allowed);
          const isCalculated = getFieldMode(field) === 'CALCULATED';
          return (
            <div
              key={idx}
              className="space-y-2.5 rounded-lg border border-slate-800 bg-slate-950/80 p-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                <div className="sm:col-span-4">
                  <label className="block text-[11px] text-slate-400 mb-1">Label *</label>
                  <input
                    type="text"
                    value={field.label}
                    onChange={(e) => {
                      const label = e.target.value;
                      updateField(idx, {
                        label,
                        key: field.key.startsWith('custom_field_') ? slugifyKey(label) : field.key,
                      });
                    }}
                    placeholder="e.g. Employee ID"
                    className={inputCls}
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-[11px] text-slate-400 mb-1">Key *</label>
                  <input
                    type="text"
                    value={field.key}
                    onChange={(e) => updateField(idx, { key: e.target.value.toLowerCase() })}
                    placeholder="emp_id"
                    className={inputCls}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] text-slate-400 mb-1">Type</label>
                  <select
                    value={field.type}
                    onChange={(e) => updateField(idx, { type: e.target.value as CustomFieldType })}
                    className={inputCls}
                  >
                    <option value="text">Text</option>
                    <option value="number">Number</option>
                    <option value="select">Select</option>
                    <option value="date">Date</option>
                    <option value="boolean">Boolean</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] text-slate-400 mb-1">Use in</label>
                  <select
                    value={getFieldMode(field)}
                    onChange={(e) => {
                      const fieldMode = e.target.value as 'CALCULATED' | 'REQUIRED' | 'OPTIONAL';
                      updateField(idx, {
                        field_mode: fieldMode,
                        required: fieldMode === 'REQUIRED',
                        ...(fieldMode === 'CALCULATED' ? { type: 'number' } : {}),
                      });
                    }}
                    className={inputCls}
                  >
                    <option value="CALCULATED">Calculated Field</option>
                    <option value="REQUIRED">Required Field</option>
                    <option value="OPTIONAL">Optional Field</option>
                  </select>
                </div>
                <div className="sm:col-span-1 flex justify-end pb-1">
                  <button
                    type="button"
                    onClick={() => removeField(idx)}
                    className="rounded p-1.5 text-slate-400 hover:bg-rose-500/10 hover:text-rose-400"
                    title="Remove field"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {!isCalculated && <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Allowed Values (comma-separated)
                  </label>
                  <input
                    type="text"
                    defaultValue={field.allowed.join(', ')}
                    onBlur={(e) => updateField(idx, { allowed: parseCommaValues(e.target.value) })}
                    placeholder="e.g. IT, OPS, HR"
                    className={inputCls}
                  />
                  {field.allowed.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1">
                      {field.allowed.map((v) => (
                        <span
                          key={v}
                          className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300"
                        >
                          {v}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Not Allowed Values (comma-separated)
                  </label>
                  <input
                    type="text"
                    defaultValue={field.not_allowed.join(', ')}
                    onBlur={(e) =>
                      updateField(idx, { not_allowed: parseCommaValues(e.target.value) })
                    }
                    placeholder="e.g. GUEST, PERSONAL"
                    className={inputCls}
                  />
                  {field.not_allowed.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1">
                      {field.not_allowed.map((v) => (
                        <span
                          key={v}
                          className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-300"
                        >
                          {v}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>}

              {!isCalculated && overlap.length > 0 && (
                <div className="flex items-center gap-1.5 text-xs text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    Overlap detected: {overlap.join(', ')} cannot be in both Allowed and Not Allowed.
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
