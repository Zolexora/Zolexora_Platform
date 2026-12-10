import { Calculator, Lock } from 'lucide-react';
import {
  getFieldMode,
  isAutoComputedField,
  type ResolvedBookingFieldSchema,
} from '../features/booking-field-schemas/api';
import { evaluateFormulaSpecs } from '../features/booking-field-schemas/formulaEngine';
import { SearchableSelect } from './SearchableSelect';

interface Props {
  schema?: ResolvedBookingFieldSchema;
  values: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
  bookingContext?: Record<string, unknown>;
  requiredOnly?: boolean;
}

const inputCls =
  'w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none';

export function BookingCustomFieldsSection({ schema, values, onChange, bookingContext, requiredOnly = false }: Props) {
  const bookingFields =
    schema?.custom_fields.filter(
      (field) => !isAutoComputedField(field) && (!requiredOnly || getFieldMode(field) === 'REQUIRED'),
    ) ?? [];
  const calculatedFields = schema?.calculated_fields ?? [];
  const liveComputed = calculatedFields.length
    ? evaluateFormulaSpecs(
        calculatedFields
          .filter((f) => f.calculation_formula?.expression)
          .map((f) => ({
            key: f.key,
            expression: f.calculation_formula!.expression,
            decimalPlaces: f.calculation_formula!.decimal_places ?? 2,
            returnType: f.type === 'text' || f.type === 'boolean' ? f.type : 'number',
          })),
        { ...(bookingContext ?? {}), custom_fields: values },
      )
    : {};
  if (!schema || (bookingFields.length === 0 && calculatedFields.length === 0)) return null;

  return (
    <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/50 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-300">
          Custom Booking Fields
        </span>
        {schema.schema_name && (
          <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-medium text-cyan-300">
            {schema.schema_name}
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {bookingFields.map((field) => {
          const val = values[field.key] ?? '';
          return (
            <div key={field.key}>
              <label className="flex items-center gap-1.5 text-xs font-medium text-slate-300 mb-1">
                <span>
                  {field.label}
                  {getFieldMode(field) === 'REQUIRED' ? ' *' : ''}
                </span>
                {field.locked && (
                  <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                    <Lock className="h-2.5 w-2.5" /> Locked by Client
                  </span>
                )}
              </label>
              {field.allowed.length > 0 ? (
                <SearchableSelect
                  value={val}
                  onChange={(e) => onChange({ ...values, [field.key]: e.target.value })}
                  required={getFieldMode(field) === 'REQUIRED'}
                  className={inputCls}
                >
                  <option value="">Select {field.label}...</option>
                  {field.allowed.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </SearchableSelect>
              ) : (
                <input
                  type={
                    field.type === 'number'
                      ? 'number'
                      : field.type === 'date'
                        ? 'date'
                        : field.type === 'time'
                          ? 'time'
                          : 'text'
                  }
                  value={val}
                  onChange={(e) => onChange({ ...values, [field.key]: e.target.value })}
                  required={getFieldMode(field) === 'REQUIRED'}
                  placeholder={
                    field.allowed.length > 0
                      ? `Allowed: ${field.allowed.join(', ')}`
                      : `Enter ${field.label}`
                  }
                  className={inputCls}
                />
              )}
              {field.not_allowed.length > 0 && (
                <p className="mt-0.5 text-[10px] text-rose-400">
                  Not allowed: {field.not_allowed.join(', ')}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {calculatedFields.length > 0 && (
        <div className="border-t border-slate-800 pt-2.5 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-indigo-300">
            <Calculator className="h-3.5 w-3.5" /> Auto-Calculated Columns (Live Preview)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {calculatedFields.map((field) => (
              <div
                key={field.key}
                className="flex items-center justify-between gap-2 rounded-lg border border-indigo-500/25 bg-slate-950/80 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium text-slate-200 truncate">{field.label}</div>
                  {field.calculation_formula?.expression && (
                    <div className="font-mono text-[10px] text-slate-500 truncate">
                      = {field.calculation_formula.expression}
                    </div>
                  )}
                </div>
                <span className="shrink-0 font-mono text-sm font-semibold text-indigo-300">
                  {liveComputed[field.key] !== undefined ? String(liveComputed[field.key]) : '—'}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
