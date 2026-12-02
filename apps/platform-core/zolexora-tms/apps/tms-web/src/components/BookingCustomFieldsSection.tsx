import { Lock } from 'lucide-react';
import { getFieldMode, type ResolvedBookingFieldSchema } from '../features/booking-field-schemas/api';

interface Props {
  schema?: ResolvedBookingFieldSchema;
  values: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
}

const inputCls =
  'w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none';

export function BookingCustomFieldsSection({ schema, values, onChange }: Props) {
  const bookingFields = schema?.custom_fields.filter((field) => getFieldMode(field) !== 'CALCULATED') ?? [];
  if (!schema || bookingFields.length === 0) return null;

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
                <select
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
                </select>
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
    </div>
  );
}
