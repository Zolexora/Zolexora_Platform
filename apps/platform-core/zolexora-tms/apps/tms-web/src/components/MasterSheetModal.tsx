import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Database, Lock, Plus, Trash2, CheckCircle2, WandSparkles } from 'lucide-react';
import { toast } from 'sonner';
import { FormModal } from './FormModal';
import {
  findRuleOverlap,
  getMasterSheet,
  parseCommaValues,
  upsertMasterSheet,
  validateSchemaDraft,
  type CustomFieldDefinition,
  type CustomFieldMode,
  type CustomFieldType,
  type MasterSheetColumn,
} from '../features/booking-field-schemas/api';

interface DbColDraft {
  key: string;
  label: string;
  db_type: string;
  use_in_export: boolean;
  supports_allowed_rules: boolean;
  allowedRaw: string;
  notAllowedRaw: string;
  system_managed: boolean;
}

interface CustomColDraft extends CustomFieldDefinition {
  use_in_export: boolean;
  allowedRaw: string;
  notAllowedRaw: string;
}

const MASTER_SHEET_TEMPLATES: Omit<CustomColDraft, 'allowedRaw' | 'notAllowedRaw'>[] = [
  { key: 'employee_id', label: 'Employee ID', type: 'text', required: false, field_mode: 'OPTIONAL', use_in_export: true, allowed: [], not_allowed: [] },
  { key: 'cost_center', label: 'Cost Center', type: 'select', required: false, field_mode: 'OPTIONAL', use_in_export: true, allowed: ['IT', 'OPS', 'FINANCE'], not_allowed: [] },
  { key: 'vehicle_segment', label: 'Vehicle Segment', type: 'select', required: false, field_mode: 'OPTIONAL', use_in_export: true, allowed: ['SEDAN', 'SUV', 'TEMPO_TRAVELLER'], not_allowed: [] },
  { key: 'client_sell_amount', label: 'Client Sell Amount', type: 'number', required: false, field_mode: 'CALCULATED', use_in_export: true, allowed: [], not_allowed: [] },
  { key: 'vendor_cost_amount', label: 'Vendor Cost Amount', type: 'number', required: false, field_mode: 'CALCULATED', use_in_export: true, allowed: [], not_allowed: [] },
];

const inputCls =
  'w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50';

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
  };
}

function toCustomDraft(col: MasterSheetColumn): CustomColDraft {
  return {
    key: col.key,
    label: col.label,
    type: col.field_type,
    required: col.field_mode === 'REQUIRED',
    field_mode: col.field_mode,
    use_in_export: col.use_in_export,
    allowed: col.allowed,
    not_allowed: col.not_allowed,
    allowedRaw: col.allowed.join(', '),
    notAllowedRaw: col.not_allowed.join(', '),
  };
}

export function MasterSheetModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const [dbCols, setDbCols] = useState<DbColDraft[]>([]);
  const [customCols, setCustomCols] = useState<CustomColDraft[]>([]);

  const { data: masterSheet, isLoading } = useQuery({
    queryKey: ['master-sheet'],
    queryFn: getMasterSheet,
    enabled: isOpen,
  });

  useEffect(() => {
    if (!masterSheet) return;
    setDbCols(masterSheet.columns.filter((c) => c.source === 'DATABASE').map(toDbDraft));
    setCustomCols(masterSheet.columns.filter((c) => c.source === 'CUSTOM').map(toCustomDraft));
  }, [masterSheet]);

  const saveMutation = useMutation({
    mutationFn: () => {
      const cleanedCustom = customCols.map(({ allowedRaw, notAllowedRaw, ...rest }) => ({
        ...rest,
        allowed: rest.type === 'boolean' || rest.field_mode === 'CALCULATED' ? [] : parseCommaValues(allowedRaw),
        not_allowed: rest.type === 'boolean' || rest.field_mode === 'CALCULATED' ? [] : parseCommaValues(notAllowedRaw),
      }));
      return upsertMasterSheet({
        database_columns: dbCols.map((col) => ({
          key: col.key,
          label: col.label.trim() || col.key,
          use_in_export: col.use_in_export,
          allowed: col.supports_allowed_rules ? parseCommaValues(col.allowedRaw) : [],
          not_allowed: col.supports_allowed_rules ? parseCommaValues(col.notAllowedRaw) : [],
        })),
        custom_columns: cleanedCustom,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['master-sheet'] });
      queryClient.invalidateQueries({ queryKey: ['organisation-services'] });
      queryClient.invalidateQueries({ queryKey: ['booking-field-schema-resolve'] });
      queryClient.invalidateQueries({ queryKey: ['rate-card-pricing-fields'] });
      toast.success('Master Sheet updated');
      onClose();
    },
    onError: (err: Error) => setError(err.message),
  });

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
    }
    const normalizedCustom = customCols.map(({ allowedRaw, notAllowedRaw, ...rest }) => ({
      ...rest,
      allowed: rest.type === 'boolean' || rest.field_mode === 'CALCULATED' ? [] : parseCommaValues(allowedRaw),
      not_allowed: rest.type === 'boolean' || rest.field_mode === 'CALCULATED' ? [] : parseCommaValues(notAllowedRaw),
    }));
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

  const addCustomColumn = (template?: Omit<CustomColDraft, 'allowedRaw' | 'notAllowedRaw'>) => {
    if (template && customCols.some((c) => c.key === template.key)) return;
    const item = template ?? {
      key: `custom_col_${customCols.length + 1}`,
      label: '',
      type: 'text' as CustomFieldType,
      required: false,
      field_mode: 'OPTIONAL' as CustomFieldMode,
      use_in_export: true,
      allowed: [],
      not_allowed: [],
    };
    setCustomCols((prev) => [
      ...prev,
      { ...item, allowedRaw: item.allowed.join(', '), notAllowedRaw: item.not_allowed.join(', ') },
    ]);
  };

  return (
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
          {/* Database Table Columns */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-cyan-400" />
                <h3 className="text-sm font-semibold text-white">
                  Booking Table Database Columns (<span className="font-mono text-cyan-300">bookings</span>)
                </h3>
              </div>
              <span className="text-[11px] text-slate-400">
                Allowed / Not Allowed rules follow each column’s database type
              </span>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/70">
              <table className="w-full text-left text-xs text-slate-300">
                <thead className="border-b border-slate-800 bg-slate-900/90 text-[11px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5">Column Header</th>
                    <th className="px-3 py-2.5">Key</th>
                    <th className="px-3 py-2.5">DB Type</th>
                    <th className="px-3 py-2.5">Use in Export Sheet</th>
                    <th className="px-3 py-2.5">Allowed Values (Software)</th>
                    <th className="px-3 py-2.5">Not Allowed Values (Software)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {dbCols.map((col, idx) => (
                    <tr key={col.key} className="hover:bg-slate-900/40">
                      <td className="px-3 py-2 min-w-[170px]">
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
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-cyan-300 whitespace-nowrap">
                        {col.key}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span className="inline-flex items-center rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                          {col.db_type}
                        </span>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <select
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
                        </select>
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
                            <Lock className="h-3 w-3" /> Locked by DB type ({col.db_type})
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 min-w-[180px]">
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
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Extra Master Sheet Columns stored inside bookings.custom_fields */}
          <div className="space-y-3 border-t border-slate-800 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Additional Master Sheet Columns (<span className="font-mono text-xs text-cyan-300">bookings.custom_fields</span>)
                </h3>
                <p className="text-[11px] text-slate-400">
                  Add or edit custom booking &amp; rate columns here, then select which ones belong to each Service.
                </p>
              </div>
              <button
                type="button"
                onClick={() => addCustomColumn()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20"
              >
                <Plus className="h-3.5 w-3.5" /> Add Column
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-indigo-500/20 bg-indigo-500/5 p-2.5">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-200 mr-1">
                <WandSparkles className="h-3 w-3" /> Quick add:
              </span>
              {MASTER_SHEET_TEMPLATES.map((tpl) => {
                const added = customCols.some((c) => c.key === tpl.key);
                return (
                  <button
                    key={tpl.key}
                    type="button"
                    disabled={added}
                    onClick={() => addCustomColumn(tpl)}
                    className="rounded border border-indigo-400/30 bg-slate-950 px-2 py-0.5 text-[11px] text-indigo-200 hover:bg-indigo-500/15 disabled:opacity-40"
                  >
                    {added ? '✓ ' : '+ '}{tpl.label}
                  </button>
                );
              })}
            </div>

            {customCols.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-800 py-5 text-center text-xs text-slate-500">
                No additional Master Sheet columns yet. Use &ldquo;Add Column&rdquo; above if you need extra columns beyond the base database columns.
              </p>
            ) : (
              <div className="space-y-2.5">
                {customCols.map((col, idx) => {
                  const canConfigureAllowed = col.type !== 'boolean' && col.field_mode !== 'CALCULATED';
                  return (
                    <div key={idx} className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                        <div className="sm:col-span-3">
                          <label className="block text-[11px] text-slate-400 mb-1">Column Header *</label>
                          <input
                            type="text"
                            value={col.label}
                            onChange={(e) =>
                              setCustomCols((prev) =>
                                prev.map((row, i) => (i === idx ? { ...row, label: e.target.value } : row))
                              )
                            }
                            placeholder="e.g. Cost Center"
                            className={inputCls}
                          />
                        </div>
                        <div className="sm:col-span-3">
                          <label className="block text-[11px] text-slate-400 mb-1">Key *</label>
                          <input
                            type="text"
                            value={col.key}
                            onChange={(e) =>
                              setCustomCols((prev) =>
                                prev.map((row, i) => (i === idx ? { ...row, key: e.target.value.toLowerCase() } : row))
                              )
                            }
                            placeholder="cost_center"
                            className={inputCls}
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] text-slate-400 mb-1">Type</label>
                          <select
                            value={col.type}
                            onChange={(e) => {
                              const nextType = e.target.value as CustomFieldType;
                              setCustomCols((prev) =>
                                prev.map((row, i) =>
                                  i === idx
                                    ? {
                                        ...row,
                                        type: nextType,
                                        ...(nextType !== 'number' && row.field_mode === 'CALCULATED'
                                          ? { field_mode: 'OPTIONAL' }
                                          : {}),
                                      }
                                    : row
                                )
                              );
                            }}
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
                          <label className="block text-[11px] text-slate-400 mb-1">Role / Rate Mode</label>
                          <select
                            value={col.field_mode || 'OPTIONAL'}
                            onChange={(e) => {
                              const nextMode = e.target.value as CustomFieldMode;
                              setCustomCols((prev) =>
                                prev.map((row, i) =>
                                  i === idx
                                    ? {
                                        ...row,
                                        field_mode: nextMode,
                                        required: nextMode === 'REQUIRED',
                                        ...(nextMode === 'CALCULATED' ? { type: 'number' } : {}),
                                      }
                                    : row
                                )
                              );
                            }}
                            className={inputCls}
                          >
                            <option value="OPTIONAL">Booking Column</option>
                            <option value="CALCULATED">Calculated (Rate Card)</option>
                          </select>
                        </div>
                        <div className="sm:col-span-1">
                          <label className="block text-[11px] text-slate-400 mb-1">Export</label>
                          <select
                            value={col.use_in_export ? 'YES' : 'NO'}
                            onChange={(e) =>
                              setCustomCols((prev) =>
                                prev.map((row, i) => (i === idx ? { ...row, use_in_export: e.target.value === 'YES' } : row))
                              )
                            }
                            className={inputCls}
                          >
                            <option value="YES">Yes</option>
                            <option value="NO">No</option>
                          </select>
                        </div>
                        <div className="sm:col-span-1 flex justify-end pb-1">
                          <button
                            type="button"
                            onClick={() => setCustomCols((prev) => prev.filter((_, i) => i !== idx))}
                            className="rounded p-1.5 text-slate-400 hover:bg-rose-500/10 hover:text-rose-400"
                            title="Remove column"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[11px] text-slate-400 mb-1">
                            Allowed Values (Software level)
                          </label>
                          {canConfigureAllowed ? (
                            <input
                              type="text"
                              value={col.allowedRaw}
                              onChange={(e) =>
                                setCustomCols((prev) =>
                                  prev.map((row, i) => (i === idx ? { ...row, allowedRaw: e.target.value } : row))
                                )
                              }
                              placeholder="Comma-separated allowed values"
                              className={inputCls}
                            />
                          ) : (
                            <div className="inline-flex items-center gap-1 rounded border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-500">
                              <Lock className="h-3 w-3" /> Not applicable for {col.field_mode === 'CALCULATED' ? 'Calculated' : 'Boolean'} type
                            </div>
                          )}
                        </div>
                        <div>
                          <label className="block text-[11px] text-slate-400 mb-1">
                            Not Allowed Values (Software level)
                          </label>
                          {canConfigureAllowed ? (
                            <input
                              type="text"
                              value={col.notAllowedRaw}
                              onChange={(e) =>
                                setCustomCols((prev) =>
                                  prev.map((row, i) => (i === idx ? { ...row, notAllowedRaw: e.target.value } : row))
                                )
                              }
                              placeholder="Comma-separated blocked values"
                              className={inputCls}
                            />
                          ) : (
                            <div className="rounded border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-600">—</div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </FormModal>
  );
}
