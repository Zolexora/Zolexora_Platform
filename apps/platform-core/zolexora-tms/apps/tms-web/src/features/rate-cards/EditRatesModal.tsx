import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Plus, X } from 'lucide-react';
import { apiClient } from '../../lib/api';
import { makeDefaultRules, RateRulesEditor, type RateRuleDraft } from './RateRulesEditor';
import { resolveBookingFieldSchema } from '../booking-field-schemas/api';

interface VendorSchedule {
  vendor_id: string;
  vendor_name?: string | null;
  rules: RateRuleDraft[];
}
interface RateCard {
  id: string;
  name: string;
  customer_id: string;
  service_id?: string | null;
  customer_rules?: RateRuleDraft[];
  rules?: RateRuleDraft[];
  vendor_schedules?: VendorSchedule[];
}
interface Vendor { id: string; name: string }

const asApiRules = (rules: RateRuleDraft[]) => rules.map(({
  _conditionsValid: _ignored,
  _combinationLocked: _combinationLocked,
  ...rule
}) => rule);

const outputFieldKeys = (rules: RateRuleDraft[]) => rules.flatMap((rule) => {
  const value = rule.conditions.output_field_key;
  return typeof value === 'string' && value ? [value] : [];
});

export function EditRatesModal({ card, onClose }: { card: RateCard; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [customerRules, setCustomerRules] = useState(card.customer_rules ?? card.rules ?? []);
  const [vendorSchedules, setVendorSchedules] = useState(card.vendor_schedules ?? []);
  const [selectedVendorId, setSelectedVendorId] = useState('');
  const [error, setError] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState(() => new Date(Date.now() + 60_000).toISOString().slice(0, 16));

  const { data: vendors = [] } = useQuery({
    queryKey: ['rate-card-vendors'],
    queryFn: () => apiClient<Vendor[]>('/api/v1/vendors?limit=200'),
  });
  const { data: pricingSchema } = useQuery({
    queryKey: ['rate-card-pricing-fields', card.customer_id, card.service_id],
    queryFn: () => resolveBookingFieldSchema(card.customer_id, card.service_id),
    enabled: Boolean(card.customer_id && card.service_id),
  });

  const updateMutation = useMutation({
    mutationFn: () => apiClient(`/api/v1/rate-cards/${card.id}/rules`, {
      method: 'PUT',
      body: JSON.stringify({
        customer_rules: asApiRules(customerRules),
        vendor_schedules: vendorSchedules.map((schedule) => ({
          vendor_id: schedule.vendor_id,
          rules: asApiRules(schedule.rules),
        })),
        effective_from: new Date(effectiveFrom).toISOString(),
      }),
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rate-cards'] });
      onClose();
    },
    onError: (cause: Error) => setError(cause.message),
  });

  const availableVendors = vendors.filter((vendor) => !vendorSchedules.some((schedule) => schedule.vendor_id === vendor.id));
  const clientReservedOutputFields = vendorSchedules.flatMap((schedule) => outputFieldKeys(schedule.rules));
  const addVendor = () => {
    const vendor = vendors.find((item) => item.id === selectedVendorId);
    if (!vendor || vendorSchedules.some((schedule) => schedule.vendor_id === vendor.id)) return;
    setVendorSchedules((current) => [...current, { vendor_id: vendor.id, vendor_name: vendor.name, rules: makeDefaultRules() }]);
    setSelectedVendorId('');
  };

  const save = () => {
    setError('');
    if (!effectiveFrom) return setError('Choose when this rate version becomes effective.');
    if (!vendorSchedules.length) return setError('Add at least one vendor-specific cost schedule.');
    if ([...customerRules, ...vendorSchedules.flatMap((schedule) => schedule.rules)]
      .some((rule) => rule._conditionsValid === false)) {
      return setError('Fix the invalid conditions JSON before saving.');
    }
    if ([...customerRules, ...vendorSchedules.flatMap((schedule) => schedule.rules)]
      .some((rule) => rule._combinationLocked === false)) {
      return setError('Save the rate-deciding booking-column combination for every new or edited rule before creating this version.');
    }
    if ([...customerRules, ...vendorSchedules.flatMap((schedule) => schedule.rules)]
      .some((rule) => typeof rule.conditions.output_field_key !== 'string' || !rule.conditions.output_field_key)) {
      return setError('Choose the number column that should store the calculated amount for every rule.');
    }
    updateMutation.mutate();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-sm">
      <div className="my-8 flex max-h-[92vh] w-full max-w-5xl flex-col rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 p-6">
          <div>
            <h2 className="text-xl font-bold text-white">Edit paired rates</h2>
            <p className="text-sm text-slate-400">{card.name} · saving creates a new immutable version</p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-500 hover:text-white"><X className="h-5 w-5" /></button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          {error && <div className="rounded-lg border border-rose-500/20 bg-rose-500/10 p-3 text-sm text-rose-300">{error}</div>}
          <label className="block max-w-xs text-sm text-slate-400">New version effective from
            <input required type="datetime-local" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white" />
          </label>
          <RateRulesEditor title="Client sell rates" rules={customerRules} onChange={setCustomerRules} pricingFields={pricingSchema?.custom_fields ?? []} unavailableOutputFieldKeys={clientReservedOutputFields} />
          <section className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/40 p-4">
            <div>
              <h3 className="font-semibold text-white">Vendor cost schedules</h3>
              <p className="mt-1 text-xs text-slate-500">Each vendor has its own rules under this same rate card version.</p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <select value={selectedVendorId} onChange={(event) => setSelectedVendorId(event.target.value)} className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white">
                <option value="">Select vendor to add</option>
                {availableVendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
              </select>
              <button type="button" onClick={addVendor} disabled={!selectedVendorId} className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-800 px-4 py-2 text-sm font-medium text-white disabled:opacity-40"><Plus className="h-4 w-4" /> Add vendor</button>
            </div>
            {vendorSchedules.map((schedule) => (
              <div key={schedule.vendor_id} className="space-y-3 rounded-xl border border-slate-700 p-3">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-200">{schedule.vendor_name || vendors.find((vendor) => vendor.id === schedule.vendor_id)?.name || 'Vendor'}</span>
                  <button type="button" onClick={() => setVendorSchedules((current) => current.filter((item) => item.vendor_id !== schedule.vendor_id))} className="text-xs text-rose-300">Remove vendor</button>
                </div>
                <RateRulesEditor
                  title="Vendor cost rates"
                  rules={schedule.rules}
                  onChange={(rules) => setVendorSchedules((current) => current.map((item) => item.vendor_id === schedule.vendor_id ? { ...item, rules } : item))}
                  pricingFields={pricingSchema?.custom_fields ?? []}
                  unavailableOutputFieldKeys={[
                    ...outputFieldKeys(customerRules),
                    ...vendorSchedules
                      .filter((other) => other.vendor_id !== schedule.vendor_id)
                      .flatMap((other) => outputFieldKeys(other.rules)),
                  ]}
                />
              </div>
            ))}
          </section>
        </div>

        <div className="flex justify-end gap-3 border-t border-slate-800 p-6">
          <button type="button" onClick={onClose} className="rounded-lg px-4 py-2 text-sm font-medium text-slate-400 hover:text-white">Cancel</button>
          <button type="button" onClick={save} disabled={updateMutation.isPending || !vendors.length} className="inline-flex items-center gap-2 rounded-lg bg-navy-600 px-6 py-2 text-sm font-bold text-white hover:bg-navy-500 disabled:opacity-50">
            <CheckCircle2 className="h-4 w-4" /> {updateMutation.isPending ? 'Saving…' : 'Save new version'}
          </button>
        </div>
      </div>
    </div>
  );
}
