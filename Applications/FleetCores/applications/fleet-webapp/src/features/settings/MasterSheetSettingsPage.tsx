import { useState } from 'react';
import { ClipboardList, Package, Users } from 'lucide-react';
import { MasterSheetModal } from '../../components/MasterSheetModal';
import type { MasterSheetCategory } from '../booking-field-schemas/api';

export function MasterSheetSettingsPage() {
  const [isOpen, setIsOpen] = useState(false);
  const [category, setCategory] = useState<MasterSheetCategory>('PASSENGER');

  const openFor = (nextCategory: MasterSheetCategory) => {
    setCategory(nextCategory);
    setIsOpen(true);
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="rounded-xl border border-cyan-700/40 bg-cyan-950/40 p-2.5 text-cyan-300">
              <ClipboardList className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-white">Configure Master Sheet</h2>
              <p className="mt-1 max-w-2xl text-sm text-slate-400">
                Define the booking columns, JSON fields, calculated values, and merged columns used across FleetCores booking forms and exports.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => openFor('PASSENGER')}
            className="inline-flex items-center gap-2 rounded-xl bg-cyan-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-cyan-500"
          >
            <ClipboardList className="h-4 w-4" />
            Open Master Sheet
          </button>
        </div>

        <div className="mt-6 grid gap-4 md:grid-cols-2">
          <button
            type="button"
            onClick={() => openFor('PASSENGER')}
            className="flex items-start gap-3 rounded-xl border border-slate-800 bg-slate-950/40 p-4 text-left transition hover:border-cyan-500/40 hover:bg-slate-900"
          >
            <Users className="mt-0.5 h-5 w-5 shrink-0 text-cyan-300" />
            <span>
              <span className="block text-sm font-semibold text-white">Passenger service sheet</span>
              <span className="mt-1 block text-xs leading-5 text-slate-500">Configure employee, route, passenger, and trip fields.</span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => openFor('CARGO')}
            className="flex items-start gap-3 rounded-xl border border-slate-800 bg-slate-950/40 p-4 text-left transition hover:border-cyan-500/40 hover:bg-slate-900"
          >
            <Package className="mt-0.5 h-5 w-5 shrink-0 text-cyan-300" />
            <span>
              <span className="block text-sm font-semibold text-white">Cargo service sheet</span>
              <span className="mt-1 block text-xs leading-5 text-slate-500">Configure material, quantity, weight, and cargo trip fields.</span>
            </span>
          </button>
        </div>
      </div>

      <MasterSheetModal isOpen={isOpen} onClose={() => setIsOpen(false)} initialCategory={category} />
    </div>
  );
}
