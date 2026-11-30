import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileText, Plus, Search, ShieldCheck, Edit2, Upload } from 'lucide-react';
import { apiClient } from '../../lib/api';
import { RateCardForm } from './RateCardForm';
import { EditRatesModal } from './EditRatesModal';
import { RateCardCsvImport } from './RateCardCsvImport';
import type { RateRuleDraft } from './RateRulesEditor';

interface RateCardVendorSchedule {
  vendor_id: string;
  vendor_name?: string | null;
  rules: RateRuleDraft[];
}

interface RateCardRow {
  id: string;
  name: string;
  customer_name?: string | null;
  customer_id: string;
  service_id?: string | null;
  service_name: string;
  currency: string;
  service_type: string;
  is_active: boolean;
  customer_rules: RateRuleDraft[];
  vendor_schedules: RateCardVendorSchedule[];
  rules: RateRuleDraft[];
}

export function RateCardsPage() {
  const [searchTerm, setSearchTerm] = useState('');
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<RateCardRow | null>(null);

  const { data: rateCards = [], isLoading } = useQuery({
    queryKey: ['rate-cards'],
    queryFn: () => apiClient<RateCardRow[]>('/api/v1/rate-cards'),
  });

  const filteredCards = rateCards.filter((card) =>
    [card.name, card.customer_name, ...card.vendor_schedules.map((schedule) => schedule.vendor_name)]
      .some((value) => value?.toLowerCase().includes(searchTerm.toLowerCase())),
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">Rate Cards</h1>
          <p className="text-sm text-slate-400">
            Manage client charges and multiple vendor costs under one versioned rate card.
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => setIsImportOpen(true)} className="inline-flex items-center gap-2 rounded-xl border border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-slate-800 transition"><Upload className="h-4 w-4" /> Import CSV</button>
          <button onClick={() => setIsFormOpen(true)} className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-navy-800/30 hover:bg-navy-500 transition"><Plus className="h-4 w-4" /> Create Rate Card</button>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            placeholder="Search by card, client, or vendor..."
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value)}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 py-2.5 pl-10 pr-4 text-sm text-white placeholder-slate-500 focus:border-navy-500 focus:outline-none focus:ring-1 focus:ring-navy-500"
          />
        </div>
      </div>

      {isLoading ? (
        <div className="flex justify-center p-12">
          <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-t-2 border-navy-500" />
        </div>
      ) : filteredCards.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-12 text-center">
          <div className="mb-4 rounded-2xl bg-navy-800/40 p-4 text-silver-400"><FileText className="h-8 w-8" /></div>
          <h3 className="text-base font-semibold text-white">No rate cards found</h3>
          <p className="mt-1 max-w-sm text-sm text-slate-400">
            Create one card with a client price schedule and one or more vendor cost schedules.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filteredCards.map((card) => (
            <div key={card.id} className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/50 p-5 transition hover:border-slate-700">
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-semibold text-white">{card.name}</h3>
                    <p className="mt-1 text-xs text-slate-400">{card.service_name} · {card.currency}</p>
                  </div>
                  {card.is_active && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-silver-700/40 bg-silver-900/60 px-2 py-0.5 text-[10px] font-semibold text-silver-300">
                      <ShieldCheck className="h-3 w-3" /> Active
                    </span>
                  )}
                </div>
                <div className="mt-4 space-y-2 border-t border-slate-800/80 pt-4 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-slate-500">Client sell schedule</span>
                    <span className="truncate text-right font-medium text-slate-300" title={card.customer_name || undefined}>
                      {card.customer_name || 'Default client pricing'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-slate-500">Vendor cost schedules</span>
                    <span className="font-medium text-slate-300">{card.vendor_schedules.length}</span>
                  </div>
                  <p className="text-xs text-slate-500">
                    {card.vendor_schedules.map((schedule) => schedule.vendor_name || 'Vendor').join(', ') || 'No vendor schedules'}
                  </p>
                </div>
              </div>
              <div className="mt-4 flex justify-end border-t border-slate-800/80 pt-4">
                <button onClick={() => setEditingCard(card)} className="inline-flex items-center gap-1 text-xs font-medium text-silver-400 hover:text-silver-300">
                  <Edit2 className="h-3.5 w-3.5" /> Edit paired rates
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {isFormOpen && <RateCardForm onClose={() => setIsFormOpen(false)} />}
      {isImportOpen && <RateCardCsvImport onClose={() => setIsImportOpen(false)} />}
      {editingCard && <EditRatesModal card={editingCard} onClose={() => setEditingCard(null)} />}
    </div>
  );
}
