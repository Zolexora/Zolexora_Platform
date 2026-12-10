import { useState } from 'react';
import { Check, LockKeyhole, Plus, Trash2 } from 'lucide-react';
import { SearchableSelect } from '../../components/SearchableSelect';

export interface PricingField {
  key: string;
  label: string;
  type: string;
  allowed: string[];
  field_mode?: 'CALCULATED' | 'REQUIRED' | 'OPTIONAL';
  rate_card_role?: 'NONE' | 'DECIDING_FACTOR' | 'VALUE_STORING' | 'CALCULATE_VALUE';
}

export interface RateRuleDraft {
  rule_type: string;
  name: string;
  base_amount: number;
  quantity_included: number;
  rate_per_unit: number;
  is_percentage: boolean;
  percentage_value: number;
  sequence: number;
  application_mode: 'STACK' | 'EXCLUSIVE';
  conflict_group: string | null;
  priority: number;
  conditions: Record<string, unknown>;
  _conditionsValid?: boolean;
  _combinationLocked?: boolean;
}

export const makeDefaultRules = (): RateRuleDraft[] => [{
  rule_type: 'FIXED_TRIP',
  name: 'Base trip rate',
  base_amount: 0,
  quantity_included: 0,
  rate_per_unit: 0,
  is_percentage: false,
  percentage_value: 0,
  sequence: 10,
  application_mode: 'EXCLUSIVE',
  conflict_group: 'BASE_RATE',
  priority: 0,
  conditions: {},
  _combinationLocked: false,
}];

export const asApiRules = (rules: RateRuleDraft[]) => rules.map(({
  _conditionsValid: _ignored,
  _combinationLocked: _combinationLocked,
  ...rule
}) => rule);

export const outputFieldKeys = (rules: RateRuleDraft[]) => rules.flatMap((rule) => {
  const value = rule.conditions.output_field_key;
  return typeof value === 'string' && value ? [value] : [];
});

export function validateRateRules(rules: RateRuleDraft[], contextAction = 'saving'): string | null {
  if (rules.some((rule) => rule._conditionsValid === false)) {
    return 'Fix the invalid conditions JSON before saving.';
  }
  if (rules.some((rule) => rule._combinationLocked === false)) {
    return `Save the rate-deciding booking-column combination for every rule before ${contextAction}.`;
  }
  if (rules.some((rule) => typeof rule.conditions.output_field_key !== 'string' || !rule.conditions.output_field_key)) {
    return 'Choose the number column that should store the calculated amount for every rule.';
  }
  return null;
}

export function RateRulesEditor({
  title,
  rules,
  onChange,
  pricingFields = [],
  decidingFactorFields,
  valueStoringFields,
  unavailableOutputFieldKeys = [],
}: {
  title: string;
  rules: RateRuleDraft[];
  onChange: (rules: RateRuleDraft[]) => void;
  pricingFields?: PricingField[];
  decidingFactorFields?: PricingField[];
  valueStoringFields?: PricingField[];
  unavailableOutputFieldKeys?: string[];
}) {
  const [combinationError, setCombinationError] = useState('');

  const update = (index: number, patch: Partial<RateRuleDraft>) => {
    onChange(rules.map((rule, ruleIndex) => ruleIndex === index ? { ...rule, ...patch } : rule));
  };

  const customConditions = (rule: RateRuleDraft): Record<string, string | string[]> => {
    const selected = rule.conditions.custom_fields;
    return selected && typeof selected === 'object' && !Array.isArray(selected)
      ? selected as Record<string, string | string[]>
      : {};
  };

  const outputFieldKey = (rule: RateRuleDraft) => {
    const value = rule.conditions.output_field_key;
    return typeof value === 'string' ? value : '';
  };

  const conditionFields =
    decidingFactorFields !== undefined
      ? decidingFactorFields
      : pricingFields.filter(
          (field) =>
            field.field_mode !== 'CALCULATED' &&
            field.rate_card_role !== 'VALUE_STORING' &&
            field.rate_card_role !== 'CALCULATE_VALUE',
        );
  const outputFields =
    valueStoringFields !== undefined
      ? valueStoringFields.filter((field) => field.type === 'number')
      : pricingFields.filter(
          (field) =>
            (field.field_mode === 'CALCULATED' || field.rate_card_role === 'VALUE_STORING') &&
            field.type === 'number',
        );

  const updateCustomConditions = (
    index: number,
    nextCustomConditions: Record<string, string | string[]>,
  ) => {
    const next = { ...rules[index].conditions };
    if (Object.keys(nextCustomConditions).length) next.custom_fields = nextCustomConditions;
    else delete next.custom_fields;
    update(index, { conditions: next, _conditionsValid: true, _combinationLocked: false });
  };

  const updateOutputField = (index: number, fieldKey: string) => {
    const next = { ...rules[index].conditions };
    if (fieldKey) next.output_field_key = fieldKey;
    else delete next.output_field_key;
    const field = outputFields.find((item) => item.key === fieldKey);
    update(index, {
      conditions: next,
      name: field?.label || rules[index].name,
      conflict_group: fieldKey ? `BASE_RATE:${fieldKey}` : 'BASE_RATE',
      _combinationLocked: false,
    });
  };

  const combinationKey = (rule: RateRuleDraft) => JSON.stringify({
    output_field_key: typeof rule.conditions.output_field_key === 'string' ? rule.conditions.output_field_key : '',
    custom_fields: Object.entries(customConditions(rule))
      .map(([key, value]) => [key, Array.isArray(value) ? [...value].sort() : value])
      .sort(([left], [right]) => String(left).localeCompare(String(right))),
  });

  const isCombinationLocked = (rule: RateRuleDraft) => rule._combinationLocked !== false;

  const lockCombination = (index: number) => {
    const duplicate = rules.findIndex((rule, ruleIndex) => ruleIndex !== index && combinationKey(rule) === combinationKey(rules[index]));
    if (duplicate >= 0) {
      setCombinationError(`Rule ${index + 1} has the same rate-deciding booking columns as rule ${duplicate + 1}. Choose a different combination.`);
      return;
    }
    setCombinationError('');
    update(index, { _combinationLocked: true });
  };

  return (
    <section className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/40 p-4">
      <div>
        <h3 className="font-semibold text-white">{title}</h3>
      </div>
      {combinationError && <p className="rounded-lg border border-rose-500/20 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{combinationError}</p>}
      {rules.map((rule, index) => (
        <div key={`${rule.sequence}-${index}`} className="space-y-3 rounded-lg border border-slate-800 p-3">
          <div className="space-y-2 rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-cyan-200">Rate deciding booking columns</p>
                <p className="text-[11px] text-slate-400">
                  {conditionFields.length
                    ? 'Every selected condition must match for this rule to apply.'
                    : 'No RateCard Deciding Factor columns selected on this service (rule applies to all bookings unless added).'}
                </p>
              </div>
              <SearchableSelect
                value=""
                disabled={!conditionFields.length || isCombinationLocked(rule)}
                onChange={(event) => {
                  const key = event.target.value;
                  if (!key || customConditions(rule)[key]) return;
                  const field = conditionFields.find((item) => item.key === key);
                  updateCustomConditions(index, {
                    ...customConditions(rule),
                    [key]: field?.allowed[0] || '',
                  });
                }}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white"
              >
                <option value="">{conditionFields.length ? 'Add column condition' : 'No booking columns available'}</option>
                {conditionFields.filter((field) => !customConditions(rule)[field.key]).map((field) => (
                  <option key={field.key} value={field.key}>{field.label}</option>
                ))}
              </SearchableSelect>
            </div>
            {Object.entries(customConditions(rule)).map(([key, value]) => {
              const field = conditionFields.find((item) => item.key === key);
              if (!field) return null;
              const valueText = Array.isArray(value) ? value.join(', ') : String(value);
              return (
                <div key={key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2">
                  <span className="truncate text-xs text-slate-200">{field.label}</span>
                  {field.allowed.length ? (
                    <SearchableSelect
                      value={valueText}
                      disabled={isCombinationLocked(rule)}
                      onChange={(event) => updateCustomConditions(index, { ...customConditions(rule), [key]: event.target.value })}
                      className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white"
                    >
                      <option value="">Select value</option>
                      {field.allowed.map((option) => <option key={option} value={option}>{option}</option>)}
                    </SearchableSelect>
                  ) : (
                    <input
                      value={valueText}
                      disabled={isCombinationLocked(rule)}
                      onChange={(event) => updateCustomConditions(index, { ...customConditions(rule), [key]: event.target.value })}
                      placeholder={`Enter ${field.label}`}
                      className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white"
                    />
                  )}
                  <button
                    type="button"
                    disabled={isCombinationLocked(rule)}
                    onClick={() => {
                      const next = { ...customConditions(rule) };
                      delete next[key];
                      updateCustomConditions(index, next);
                    }}
                    className="rounded p-1 text-slate-500 hover:bg-rose-500/10 hover:text-rose-300"
                    aria-label={`Remove ${field.label} condition`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
          <div className="grid gap-3 md:grid-cols-[1fr_auto]">
            <label className="text-xs text-slate-400">Store calculated amount in
              <SearchableSelect
                value={outputFieldKey(rule)}
                disabled={isCombinationLocked(rule)}
                onChange={(event) => updateOutputField(index, event.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-50"
              >
                <option value="">{outputFields.length ? 'Select a number column' : 'No RateCard Storing Value columns on this service'}</option>
                {outputFields
                  .filter((field) => !unavailableOutputFieldKeys.includes(field.key) || field.key === outputFieldKey(rule))
                  .map((field) => <option key={field.key} value={field.key}>{field.label}</option>)}
              </SearchableSelect>
            </label>
            <button type="button" disabled={rules.length === 1} onClick={() => onChange(rules.filter((_, ruleIndex) => ruleIndex !== index))} aria-label="Remove rate rule" className="rounded-lg p-2 text-slate-500 hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-30">
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          <div>
            <label className="text-xs text-slate-400">Base amount
              <input type="number" min="0" step="0.01" value={rule.base_amount} onChange={(event) => update(index, { base_amount: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white" />
            </label>
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-slate-800 pt-3">
            <p className="text-[11px] text-slate-500">Choose a number column for the calculated amount, then save to lock this combination.</p>
            {isCombinationLocked(rule) ? (
              <button
                type="button"
                onClick={() => { setCombinationError(''); update(index, { _combinationLocked: false }); }}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-cyan-500/30 px-2.5 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/10"
              >
                <LockKeyhole className="h-3.5 w-3.5" /> Locked · Edit
              </button>
            ) : (
              <button
                type="button"
                onClick={() => lockCombination(index)}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-cyan-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-cyan-500"
              >
                <Check className="h-3.5 w-3.5" /> Save combination
              </button>
            )}
          </div>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...rules, {
          ...makeDefaultRules()[0],
          name: 'Additional rate',
          sequence: (rules.length + 1) * 10,
        }])}
        className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
      >
        <Plus className="h-3.5 w-3.5" /> Add rule
      </button>
    </section>
  );
}
