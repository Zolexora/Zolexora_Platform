import { useEffect, useMemo, useRef, useState } from 'react';
import { Calculator, Play, Plus, Sparkles, Trash2 } from 'lucide-react';
import { FormModal } from './FormModal';
import type { CalculationFormula, FormulaStep } from '../features/booking-field-schemas/api';
import {
  evaluateFormula,
  validateFormulaExpression,
} from '../features/booking-field-schemas/formulaEngine';
import { SearchableSelect } from './SearchableSelect';

export interface FormulaFieldOption {
  key: string;
  label: string;
  group: string;
  fieldType: string;
}

interface Props {
  isOpen: boolean;
  targetLabel: string;
  targetKey: string;
  initialFormula?: CalculationFormula | null;
  availableFields: FormulaFieldOption[];
  onClose: () => void;
  onSave: (formula: CalculationFormula) => void;
}

const OP_LABELS: Record<FormulaStep['op'], string> = {
  ADD: '+ Add',
  SUBTRACT: '− Subtract',
  MULTIPLY: '× Multiply',
  DIVIDE: '÷ Divide',
  PERCENT_OF: '% Percentage of',
  ADD_PERCENT: '+ Add %',
};

const QUICK_OPERATORS = ['+', '-', '*', '/', '(', ')', 'SUM(', 'PCT(', 'IF(', 'ROUND(', 'AVG(', 'MIN(', 'MAX(', 'HOURS_BETWEEN('];

function buildVisualExpression(baseExpr: string, steps: FormulaStep[]): string {
  let acc = baseExpr.trim() || '0';
  for (const step of steps) {
    const val = step.operandType === 'CONSTANT' ? (step.value.trim() || '0') : (step.value.trim() || '0');
    switch (step.op) {
      case 'ADD':
        acc = `(${acc} + ${val})`;
        break;
      case 'SUBTRACT':
        acc = `(${acc} - ${val})`;
        break;
      case 'MULTIPLY':
        acc = `(${acc} * ${val})`;
        break;
      case 'DIVIDE':
        acc = `(${acc} / ${val})`;
        break;
      case 'PERCENT_OF':
        acc = `PCT(${acc}, ${val})`;
        break;
      case 'ADD_PERCENT':
        acc = `(${acc} + PCT(${acc}, ${val}))`;
        break;
    }
  }
  return acc.startsWith('(') && acc.endsWith(')') && steps.length === 1 ? acc.slice(1, -1) : acc;
}

export function CalculationEngineModal({
  isOpen,
  targetLabel,
  targetKey,
  initialFormula,
  availableFields,
  onClose,
  onSave,
}: Props) {
  const numericOrCalcCandidates = useMemo(
    () =>
      availableFields.filter(
        (f) => f.key !== targetKey && !f.key.endsWith('[]'),
      ),
    [availableFields, targetKey],
  );
  const firstCandidate = numericOrCalcCandidates[0]?.key ?? '0';
  const secondCandidate = numericOrCalcCandidates[1]?.key ?? firstCandidate;

  const [mode, setMode] = useState<'VISUAL' | 'FORMULA'>('VISUAL');
  const [baseType, setBaseType] = useState<'COLUMN' | 'CONSTANT'>('COLUMN');
  const [baseValue, setBaseValue] = useState<string>(firstCandidate);
  const [steps, setSteps] = useState<FormulaStep[]>([
    { op: 'ADD', operandType: 'COLUMN', value: secondCandidate },
  ]);
  const [expression, setExpression] = useState<string>('');
  const [decimalPlaces, setDecimalPlaces] = useState<number>(2);
  const [sampleValues, setSampleValues] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const exprRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError('');
    if (initialFormula?.expression) {
      setMode(initialFormula.builder_mode ?? 'FORMULA');
      setExpression(initialFormula.expression);
      setDecimalPlaces(initialFormula.decimal_places ?? 2);
      if (initialFormula.steps?.length) {
        setSteps(initialFormula.steps);
      }
      return;
    }
    const defaultSteps: FormulaStep[] = [
      { op: 'ADD', operandType: numericOrCalcCandidates.length > 1 ? 'COLUMN' : 'CONSTANT', value: numericOrCalcCandidates.length > 1 ? secondCandidate : '0' },
    ];
    setMode('VISUAL');
    setBaseType(numericOrCalcCandidates.length > 0 ? 'COLUMN' : 'CONSTANT');
    setBaseValue(firstCandidate);
    setSteps(defaultSteps);
    setExpression(buildVisualExpression(firstCandidate, defaultSteps));
    setDecimalPlaces(2);
  }, [isOpen, initialFormula, firstCandidate, secondCandidate, numericOrCalcCandidates.length]);

  useEffect(() => {
    if (mode === 'VISUAL') {
      setExpression(buildVisualExpression(baseValue, steps));
    }
  }, [mode, baseValue, steps]);

  const validation = useMemo(() => validateFormulaExpression(expression), [expression]);
  const selfReferenced = useMemo(
    () =>
      validation.dependencies.some(
        (dep) => dep === targetKey || dep === `custom_fields.${targetKey}`,
      ),
    [validation.dependencies, targetKey],
  );

  const previewResult = useMemo(() => {
    if (!validation.valid || selfReferenced) return null;
    const ctx: Record<string, unknown> = { custom_fields: {} };
    for (const dep of validation.dependencies) {
      const raw = sampleValues[dep] ?? '100';
      const num = Number(raw);
      const val = raw.trim() !== '' && Number.isFinite(num) ? num : raw;
      if (dep.startsWith('custom_fields.')) {
        const leaf = dep.slice('custom_fields.'.length);
        (ctx.custom_fields as Record<string, unknown>)[leaf] = val;
      } else if (dep.includes('.')) {
        const [p, k] = dep.split('.', 2);
        ctx[p] = { ...((ctx[p] as Record<string, unknown>) || {}), [k]: val };
      } else {
        ctx[dep] = val;
        (ctx.custom_fields as Record<string, unknown>)[dep] = val;
      }
    }
    try {
      return evaluateFormula(expression, ctx, decimalPlaces, 'number');
    } catch {
      return null;
    }
  }, [validation, selfReferenced, sampleValues, expression, decimalPlaces]);

  const insertToken = (token: string) => {
    setMode('FORMULA');
    const el = exprRef.current;
    if (!el) {
      setExpression((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${token}`);
      return;
    }
    const start = el.selectionStart ?? expression.length;
    const end = el.selectionEnd ?? expression.length;
    const next = `${expression.slice(0, start)}${token}${expression.slice(end)}`;
    setExpression(next);
    requestAnimationFrame(() => {
      el.focus();
      const caret = start + token.length;
      el.setSelectionRange(caret, caret);
    });
  };

  const applyPreset = (preset: 'SUM2' | 'DIFF' | 'PCT_24' | 'ADD_PCT' | 'CONDITIONAL' | 'HOURS') => {
    setError('');
    if (preset === 'SUM2') {
      const nextSteps: FormulaStep[] = [{ op: 'ADD', operandType: 'COLUMN', value: secondCandidate }];
      setMode('VISUAL');
      setBaseType('COLUMN');
      setBaseValue(firstCandidate);
      setSteps(nextSteps);
      setExpression(buildVisualExpression(firstCandidate, nextSteps));
    } else if (preset === 'DIFF') {
      const nextSteps: FormulaStep[] = [{ op: 'SUBTRACT', operandType: 'COLUMN', value: secondCandidate }];
      setMode('VISUAL');
      setBaseType('COLUMN');
      setBaseValue(firstCandidate);
      setSteps(nextSteps);
      setExpression(buildVisualExpression(firstCandidate, nextSteps));
    } else if (preset === 'PCT_24') {
      const nextSteps: FormulaStep[] = [{ op: 'PERCENT_OF', operandType: 'CONSTANT', value: '2.4' }];
      setMode('VISUAL');
      setBaseType('COLUMN');
      setBaseValue(firstCandidate);
      setSteps(nextSteps);
      setExpression(buildVisualExpression(firstCandidate, nextSteps));
    } else if (preset === 'ADD_PCT') {
      const nextSteps: FormulaStep[] = [{ op: 'ADD_PERCENT', operandType: 'CONSTANT', value: '18' }];
      setMode('VISUAL');
      setBaseType('COLUMN');
      setBaseValue(firstCandidate);
      setSteps(nextSteps);
      setExpression(buildVisualExpression(firstCandidate, nextSteps));
    } else if (preset === 'CONDITIONAL') {
      setMode('FORMULA');
      setExpression(`IF(${firstCandidate} > 1000, ${firstCandidate} + PCT(${firstCandidate}, 5), ${firstCandidate})`);
    } else if (preset === 'HOURS') {
      setMode('FORMULA');
      setExpression('HOURS_BETWEEN(duty_start_time, duty_end_time)');
    }
  };

  const handleSave = () => {
    setError('');
    if (!validation.valid) {
      setError(validation.error || 'Fix the formula syntax error before saving.');
      return;
    }
    if (selfReferenced) {
      setError(`Column "${targetKey}" cannot reference itself in its own calculation.`);
      return;
    }
    onSave({
      expression: expression.trim(),
      decimal_places: decimalPlaces,
      builder_mode: mode,
      steps: mode === 'VISUAL' ? steps : [],
    });
  };

  if (!isOpen) return null;

  return (
    <FormModal
      isOpen={isOpen}
      onClose={onClose}
      size="wide"
      zIndexClass="z-[75]"
      title={`Calculation Engine — ${targetLabel || targetKey}`}
      subtitle={`Define how "${targetKey}" is automatically computed from other columns, percentages, totals, or conditional rules.`}
      error={error}
      bodyClassName="space-y-4"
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
            type="button"
            onClick={handleSave}
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-500 transition"
          >
            <Calculator className="h-4 w-4" /> Save Formula
          </button>
        </>
      }
    >
      {/* Presets & Mode Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
        <div className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setMode('VISUAL')}
            className={`rounded-md px-3 py-1 font-semibold transition ${
              mode === 'VISUAL' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Visual Step Builder
          </button>
          <button
            type="button"
            onClick={() => setMode('FORMULA')}
            className={`rounded-md px-3 py-1 font-semibold transition ${
              mode === 'FORMULA' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Advanced Formula
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 mr-1">
            <Sparkles className="h-3 w-3 text-amber-300" /> Presets:
          </span>
          <button type="button" onClick={() => applyPreset('SUM2')} className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800">
            Add Columns
          </button>
          <button type="button" onClick={() => applyPreset('DIFF')} className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800">
            Subtract
          </button>
          <button type="button" onClick={() => applyPreset('PCT_24')} className="rounded-md border border-indigo-500/40 bg-indigo-500/10 px-2 py-1 text-[11px] text-indigo-300 hover:bg-indigo-500/20">
            2.4% of Total
          </button>
          <button type="button" onClick={() => applyPreset('ADD_PCT')} className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800">
            + 18% Tax
          </button>
          <button type="button" onClick={() => applyPreset('CONDITIONAL')} className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800">
            IF Rule
          </button>
          <button type="button" onClick={() => applyPreset('HOURS')} className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800">
            Duty Hours
          </button>
        </div>
      </div>

      {mode === 'VISUAL' ? (
        <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div>
              <label className="block text-[11px] font-medium text-slate-400 mb-1">Start With</label>
              <SearchableSelect
                value={baseType}
                onChange={(e) => {
                  const nextType = e.target.value as 'COLUMN' | 'CONSTANT';
                  setBaseType(nextType);
                  setBaseValue(nextType === 'COLUMN' ? firstCandidate : '0');
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
              >
                <option value="COLUMN">Column Value</option>
                <option value="CONSTANT">Fixed Number</option>
              </SearchableSelect>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-medium text-slate-400 mb-1">
                {baseType === 'COLUMN' ? 'Source Column' : 'Fixed Number'}
              </label>
              {baseType === 'COLUMN' ? (
                <SearchableSelect
                  aria-label="Calculation start column"
                  value={baseValue}
                  onChange={(e) => setBaseValue(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                >
                  {numericOrCalcCandidates.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label} ({f.key}) — {f.group}
                    </option>
                  ))}
                </SearchableSelect>
              ) : (
                <input
                  type="number"
                  step="any"
                  value={baseValue}
                  onChange={(e) => setBaseValue(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                />
              )}
            </div>
          </div>

          <div className="space-y-2">
            {steps.map((step, sIdx) => (
              <div key={sIdx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center rounded-lg border border-slate-800 bg-slate-900/60 p-2">
                <div className="sm:col-span-3">
                  <SearchableSelect
                    aria-label={`Step ${sIdx + 1} operation`}
                    value={step.op}
                    onChange={(e) =>
                      setSteps((prev) =>
                        prev.map((row, i) => (i === sIdx ? { ...row, op: e.target.value as FormulaStep['op'] } : row)),
                      )
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-semibold text-cyan-300"
                  >
                    {(Object.keys(OP_LABELS) as FormulaStep['op'][]).map((opKey) => (
                      <option key={opKey} value={opKey}>{OP_LABELS[opKey]}</option>
                    ))}
                  </SearchableSelect>
                </div>
                <div className="sm:col-span-3">
                  <SearchableSelect
                    value={step.operandType}
                    onChange={(e) => {
                      const nextOpType = e.target.value as 'COLUMN' | 'CONSTANT';
                      setSteps((prev) =>
                        prev.map((row, i) =>
                          i === sIdx
                            ? { ...row, operandType: nextOpType, value: nextOpType === 'COLUMN' ? secondCandidate : '2.4' }
                            : row,
                        ),
                      );
                    }}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white"
                  >
                    <option value="COLUMN">Column</option>
                    <option value="CONSTANT">Number / %</option>
                  </SearchableSelect>
                </div>
                <div className="sm:col-span-5">
                  {step.operandType === 'COLUMN' ? (
                    <SearchableSelect
                      aria-label={`Step ${sIdx + 1} column`}
                      value={step.value}
                      onChange={(e) =>
                        setSteps((prev) =>
                          prev.map((row, i) => (i === sIdx ? { ...row, value: e.target.value } : row)),
                        )
                      }
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white"
                    >
                      {numericOrCalcCandidates.map((f) => (
                        <option key={f.key} value={f.key}>
                          {f.label} ({f.key})
                        </option>
                      ))}
                    </SearchableSelect>
                  ) : (
                    <input
                      type="number"
                      step="any"
                      aria-label={`Step ${sIdx + 1} number`}
                      value={step.value}
                      onChange={(e) =>
                        setSteps((prev) =>
                          prev.map((row, i) => (i === sIdx ? { ...row, value: e.target.value } : row)),
                        )
                      }
                      placeholder={step.op === 'PERCENT_OF' || step.op === 'ADD_PERCENT' ? 'e.g. 2.4' : 'e.g. 100'}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white"
                    />
                  )}
                </div>
                <div className="sm:col-span-1 flex justify-end">
                  <button
                    type="button"
                    disabled={steps.length <= 1}
                    onClick={() => setSteps((prev) => prev.filter((_, i) => i !== sIdx))}
                    className="rounded p-1.5 text-slate-400 hover:bg-rose-500/10 hover:text-rose-400 disabled:opacity-30"
                    title="Remove step"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={() =>
              setSteps((prev) => [...prev, { op: 'ADD', operandType: 'COLUMN', value: secondCandidate }])
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-1.5 text-xs font-semibold text-indigo-300 hover:bg-indigo-500/20"
          >
            <Plus className="h-3.5 w-3.5" /> Add Operation Step
          </button>
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
          <div className="flex flex-wrap gap-1.5">
            {QUICK_OPERATORS.map((op) => (
              <button
                key={op}
                type="button"
                onClick={() => insertToken(op)}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-cyan-300 hover:bg-slate-800"
              >
                {op}
              </button>
            ))}
          </div>
          <div>
            <div className="text-[11px] font-medium text-slate-400 mb-1.5">Click a column to insert into formula:</div>
            <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-slate-800 bg-slate-900/50 p-2">
              {numericOrCalcCandidates.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => insertToken(f.key)}
                  className="rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-200 hover:border-cyan-500/50 hover:text-cyan-300"
                  title={`${f.group}: ${f.key}`}
                >
                  {f.label} <span className="font-mono text-[10px] text-cyan-400">({f.key})</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Canonical Formula Expression + Rounding */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-start">
        <div className="sm:col-span-3">
          <label className="block text-xs font-medium text-slate-300 mb-1">
            Formula Expression (supports +, -, *, /, %, 2.4%, SUM, AVG, MIN, MAX, PCT, IF, ROUND, HOURS_BETWEEN, ARRAY_SUM)
          </label>
          <textarea
            ref={exprRef}
            aria-label="Formula expression"
            rows={2}
            value={expression}
            onChange={(e) => {
              setMode('FORMULA');
              setExpression(e.target.value);
            }}
            placeholder="e.g. PCT(client_sell_amount, 2.4) or base_fare + toll_charges"
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-cyan-200 focus:border-indigo-500 focus:outline-none"
          />
          {!validation.valid ? (
            <p className="mt-1 text-xs text-rose-400">{validation.error}</p>
          ) : selfReferenced ? (
            <p className="mt-1 text-xs text-rose-400">Formula cannot reference target column "{targetKey}".</p>
          ) : (
            <p className="mt-1 text-[11px] text-emerald-400">
              Valid expression · Uses {validation.dependencies.length} column reference(s)
            </p>
          )}
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-300 mb-1">Decimal Places</label>
          <SearchableSelect
            value={decimalPlaces}
            onChange={(e) => setDecimalPlaces(Number(e.target.value))}
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
          >
            <option value={0}>0 (Whole number)</option>
            <option value={2}>2 (Standard currency)</option>
            <option value={3}>3 decimals</option>
            <option value={4}>4 decimals</option>
          </SearchableSelect>
        </div>
      </div>

      {/* Live Sample Test Bench */}
      {validation.valid && !selfReferenced && (
        <div className="rounded-xl border border-indigo-500/25 bg-indigo-950/15 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-300">
              <Play className="h-3.5 w-3.5" /> Live Calculation Test Bench
            </span>
            <span className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-xs font-bold text-emerald-300">
              Result: {previewResult === null ? '—' : String(previewResult)}
            </span>
          </div>
          {validation.dependencies.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {validation.dependencies.map((dep) => (
                <label key={dep} className="block text-[11px] text-slate-400">
                  <span className="font-mono text-cyan-300 truncate block">{dep}</span>
                  <input
                    type="text"
                    value={sampleValues[dep] ?? '100'}
                    onChange={(e) =>
                      setSampleValues((prev) => ({ ...prev, [dep]: e.target.value }))
                    }
                    className="mt-0.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white"
                  />
                </label>
              ))}
            </div>
          )}
        </div>
      )}
    </FormModal>
  );
}
