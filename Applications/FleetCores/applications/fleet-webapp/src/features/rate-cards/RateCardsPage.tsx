import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileText, Link2, Plus, Search, ShieldCheck, Edit2, Upload } from 'lucide-react';
import { fetchAllPages } from '../../lib/api';
import type { BillingModel } from './api';
import { RateCardForm } from './RateCardForm';
import { VendorRateCardForm } from './VendorRateCardForm';
import { EditRatesModal } from './EditRatesModal';
import { RateCardCsvImport } from './RateCardCsvImport';
import type { RateRuleDraft } from './RateRulesEditor';
import { useAuth } from '../auth/useAuth';

interface RateCardSubSchedule {
  party_id?: string;
  party_name?: string | null;
  vendor_id: string;
  vendor_name?: string | null;
  billing_model?: BillingModel;
  rules: RateRuleDraft[];
}

interface RateCardRow {
  id: string;
  name: string;
  party_id?: string;
  party_name?: string | null;
  customer_name?: string | null;
  customer_id: string;
  service_id?: string | null;
  service_name: string;
  currency: string;
  billing_model?: BillingModel;
  service_type: string;
  is_active: boolean;
  customer_rules: RateRuleDraft[];
  vendor_schedules: RateCardSubSchedule[];
  sub_rate_cards?: RateCardSubSchedule[];
  rules: RateRuleDraft[];
}

function billingModelLabel(model?: BillingModel) {
  return model === 'PER_BOOKING' ? 'Per Booking' : 'Per Duty';
}

export function RateCardsPage() {
  const { isCommander, hasPermission } = useAuth();
  const canCreateRateCards = isCommander || hasPermission('finance', 'rate_cards', 'create');
  const canEditRateCards = isCommander || hasPermission('finance', 'rate_cards', 'edit');
  const [searchTerm, setSearchTerm] = useState('');
  const [isRateCardFormOpen, setIsRateCardFormOpen] = useState(false);
  const [subModalRateCardId, setSubModalRateCardId] = useState<string | null>(null);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<RateCardRow | null>(null);

  const { data: rateCards = [], isLoading } = useQuery({
    queryKey: ['rate-cards'],
    queryFn: () => fetchAllPages<RateCardRow>('/api/v1/rate-cards', 200, 100),
  });

  const filteredCards = rateCards.filter((card) =>
    [
      card.id,
      card.name,
      card.party_name || card.customer_name,
      ...(card.vendor_schedules ?? []).map((schedule) => schedule.party_name || schedule.vendor_name),
    ].some((value) => value?.toLowerCase().includes(searchTerm.toLowerCase())),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Rate Cards</h1>
          <p className="text-sm text-slate-400">
            Create a party rate card with a billing model (Per Duty or Per Booking), then add Sub ratecards linked under the same Rate Card ID.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canCreateRateCards && <>
            <button onClick={() => setIsImportOpen(true)} className="inline-flex items-center gap-2 rounded-xl border border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-slate-800 transition"><Upload className="h-4 w-4" /> Import CSV</button>
            <button onClick={() => setIsRateCardFormOpen(true)} className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-navy-800/30 hover:bg-navy-500 transition"><Plus className="h-4 w-4" /> Create Rate Card</button>
            <button onClick={() => setSubModalRateCardId('')} disabled={!rateCards.length} title={!rateCards.length ? 'Create a rate card first' : undefined} className="inline-flex items-center gap-2 rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-4 py-2.5 text-sm font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-40 transition"><Link2 className="h-4 w-4" /> Add Sub ratecard</button>
          </>}
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            placeholder="Search by Rate Card ID, name, or party..."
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
            Create a party rate card first, then add Sub ratecards linked to its Rate Card ID.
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
                    <p className="mt-1 text-xs text-slate-400">
                      {card.service_name} · {card.currency} · <span className="text-cyan-300">{billingModelLabel(card.billing_model)}</span>
                    </p>
                  </div>
                  {card.is_active && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-silver-700/40 bg-silver-900/60 px-2 py-0.5 text-[10px] font-semibold text-silver-300">
                      <ShieldCheck className="h-3 w-3" /> Active
                    </span>
                  )}
                </div>
                <div className="mt-2 rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-1.5 text-[11px] text-slate-400">
                  Rate Card ID: <code className="font-mono text-cyan-300">{card.id}</code>
                </div>
                <div className="mt-4 space-y-2 border-t border-slate-800/80 pt-4 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-slate-500">Party</span>
                    <span className="truncate text-right font-medium text-slate-300" title={card.party_name || card.customer_name || undefined}>
                      {card.party_name || card.customer_name || '—'} ({card.customer_rules.length} rule{card.customer_rules.length === 1 ? '' : 's'})
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-slate-500">Billing model</span>
                    <span className="font-medium text-slate-300">{billingModelLabel(card.billing_model)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-slate-500">Sub ratecards</span>
                    <span className="font-medium text-slate-300">{card.vendor_schedules.length}</span>
                  </div>
                  <p className="text-xs text-slate-500">
                    {card.vendor_schedules.map((schedule) => `${schedule.party_name || schedule.vendor_name || 'Party'} (${billingModelLabel(schedule.billing_model ?? card.billing_model)})`).join(', ') || 'No Sub ratecards yet'}
                  </p>
                </div>
              </div>
              <div className="mt-4 flex items-center justify-between gap-3 border-t border-slate-800/80 pt-4">
                {canCreateRateCards && <button
                  onClick={() => setSubModalRateCardId(card.id)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-cyan-400 hover:text-cyan-300"
                >
                  <Link2 className="h-3.5 w-3.5" /> Add Sub ratecard
                </button>}
                {canEditRateCards && <button onClick={() => setEditingCard(card)} className="inline-flex items-center gap-1 text-xs font-medium text-silver-400 hover:text-silver-300">
                  <Edit2 className="h-3.5 w-3.5" /> Edit rates
                </button>}
              </div>
            </div>
          ))}
        </div>
      )}

      {canCreateRateCards && isRateCardFormOpen && <RateCardForm onClose={() => setIsRateCardFormOpen(false)} />}
      {canCreateRateCards && subModalRateCardId !== null && (
        <VendorRateCardForm
          initialRateCardId={subModalRateCardId}
          onClose={() => setSubModalRateCardId(null)}
        />
      )}
      {canCreateRateCards && isImportOpen && <RateCardCsvImport onClose={() => setIsImportOpen(false)} />}
      {canEditRateCards && editingCard && <EditRatesModal card={editingCard} onClose={() => setEditingCard(null)} />}
    </div>
  );
}
