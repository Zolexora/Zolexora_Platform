import { Link } from 'react-router-dom';
import { SearchableSelect } from './SearchableSelect';
import {
  getRootOperatingUnits,
  getSubUnitOptions,
  type OperatingUnitOption,
} from '../lib/operatingUnitHierarchy';

interface OperatingUnitSelectFieldsProps {
  operatingUnits: OperatingUnitOption[];
  selectedParentOuId: string;
  operatingUnitId: string;
  onParentChange: (parentOuId: string) => void;
  onOperatingUnitChange: (operatingUnitId: string) => void;
  required?: boolean;
  layout?: 'stack' | 'grid';
  selectClassName?: string;
  labelClassName?: string;
  showCreateHint?: boolean;
}

export function OperatingUnitSelectFields({
  operatingUnits,
  selectedParentOuId,
  operatingUnitId,
  onParentChange,
  onOperatingUnitChange,
  required = false,
  layout = 'stack',
  selectClassName = 'w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none',
  labelClassName = 'block text-xs font-medium text-slate-400 mb-1',
  showCreateHint = false,
}: OperatingUnitSelectFieldsProps) {
  const activeUnits = operatingUnits.filter((ou) => ou.status === 'ACTIVE');
  const rootOperatingUnits = getRootOperatingUnits(activeUnits);
  const subUnitOptions = getSubUnitOptions(activeUnits, selectedParentOuId);

  const subSelectValue =
    operatingUnitId && operatingUnitId !== selectedParentOuId ? operatingUnitId : '';

  const content = (
    <>
      <div>
        <label className={labelClassName}>
          Operating Unit{required ? ' *' : ''}
        </label>
        <SearchableSelect
          aria-label="Operating Unit"
          required={required}
          value={selectedParentOuId}
          onChange={(e) => {
            const nextParentId = e.target.value;
            onParentChange(nextParentId);
            onOperatingUnitChange(nextParentId);
          }}
          className={selectClassName}
        >
          <option value="">
            {required ? 'Select operating unit...' : 'None (No Operating Unit)'}
          </option>
          {rootOperatingUnits.map((ou) => (
            <option key={ou.id} value={ou.id}>
              {ou.name} ({ou.code})
            </option>
          ))}
        </SearchableSelect>
        {showCreateHint && rootOperatingUnits.length === 0 && (
          <p className="mt-1 text-[11px] text-amber-300">
            No active operating units found.{' '}
            <Link to="/orgprofile/operating-units" className="underline hover:text-amber-200">
              Create an operating unit first
            </Link>
            .
          </p>
        )}
      </div>

      <div>
        <label className={labelClassName}>Sub Operating Unit (Optional)</label>
        <SearchableSelect
          aria-label="Sub Operating Unit"
          disabled={!selectedParentOuId || subUnitOptions.length === 0}
          value={subSelectValue}
          onChange={(e) => {
            const subId = e.target.value;
            onOperatingUnitChange(subId || selectedParentOuId);
          }}
          className={`${selectClassName} disabled:cursor-not-allowed disabled:opacity-50`}
        >
          <option value="">
            {!selectedParentOuId
              ? 'Select an operating unit first...'
              : subUnitOptions.length === 0
              ? 'No sub units under selected unit'
              : 'None — use main operating unit'}
          </option>
          {subUnitOptions.map((sub) => (
            <option key={sub.id} value={sub.id}>
              {sub.label}
            </option>
          ))}
        </SearchableSelect>
      </div>
    </>
  );

  if (layout === 'grid') {
    return <div className="grid grid-cols-2 gap-3">{content}</div>;
  }
  return <>{content}</>;
}
