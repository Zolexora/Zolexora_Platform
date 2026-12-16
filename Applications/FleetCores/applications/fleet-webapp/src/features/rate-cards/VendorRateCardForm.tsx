import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Link2 } from 'lucide-react';
import { apiClient, fetchAllPages } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { useCreateVendorRateCard } from './hooks';
import {
  asApiRules,
  makeDefaultRules,
  outputFieldKeys,
  RateRulesEditor,
  validateRateRules,
  type RateRuleDraft,
} from './RateRulesEditor';
import { resolveBookingFieldSchema } from '../booking-field-schemas/api';
import { SearchableSelect } from '../../components/SearchableSelect';

interface VendorParty {
  id: string;
  name: string;
  zolexora_id?: string;
}

interface LinkedRateCard {
  id: string;
  name: string;
  customer_id: string;
  customer_name?: string | null;
  service_id?: string | null;
  service_name: string;
  currency: string;
  customer_rules: RateRuleDraft[];
  vendor_schedules: { vendor_id: string; vendor_name?: string | null; rules: RateRuleDraft[] }[];
}

export function VendorRateCardForm({
  onClose,
  initialRateCardId = '',
}: {
  onClose: () => void;
  initialRateCardId?: string;
}) {
  const createVendorMutation = useCreateVendorRateCard();
  const [formError, setFormError] = useState('');
  const [rateCardId, setRateCardId] = useState(initialRateCardId);
  const [vendorId, setVendorId] = useState('');
  const [vendorRules, setVendorRules] = useState(makeDefaultRules());

  const { data: rateCards = [] } = useQuery({
    queryKey: ['rate-cards'],
    queryFn: () => fetchAllPages<LinkedRateCard>('/api/v1/rate-cards', 200, 100),
  });
  const { data: vendors = [] } = useQuery({
    queryKey: ['rate-card-vendors'],
    queryFn: () => apiClient<VendorParty[]>('/api/v1/vendors?limit=200'),
  });

  const selectedCard = rateCards.find((card) => card.id === rateCardId);
  const linkedVendorIds = new Set((selectedCard?.vendor_schedules ?? []).map((schedule) => schedule.vendor_id));
  const availableVendors = vendors.filter((vendor) => !linkedVendorIds.has(vendor.id));
  const selectedVendor = vendors.find((vendor) => vendor.id === vendorId);

  const { data: pricingSchema } = useQuery({
    queryKey: ['rate-card-pricing-fields', selectedCard?.customer_id, selectedCard?.service_id],
    queryFn: () => resolveBookingFieldSchema(selectedCard!.customer_id, selectedCard!.service_id ?? undefined),
    enabled: Boolean(selectedCard?.customer_id && selectedCard?.service_id),
  });

  const reservedOutputFields = selectedCard
    ? [
        ...outputFieldKeys(selectedCard.customer_rules ?? []),
        ...selectedCard.vendor_schedules.flatMap((schedule) => outputFieldKeys(schedule.rules)),
      ]
    : [];

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError('');
    if (!rateCardId) return setFormError('Select the client rate card to link this vendor rate card to.');
    if (!vendorId) return setFormError('Select the vendor for this vendor rate card.');
    const rulesError = validateRateRules(vendorRules, 'creating the vendor rate card');
    if (rulesError) return setFormError(rulesError);

    try {
      await createVendorMutation.mutateAsync({
        rateCardId,
        payload: {
          vendor_id: vendorId,
          rules: asApiRules(vendorRules),
        },
      });
      onClose();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Failed to create vendor rate card.');
    }
  };

  return (
    <FormModal
      onClose={onClose}
      size="wide"
      zIndexClass="z-[60]"
      title="Create vendor rate card"
      subtitle="Link a vendor cost schedule to an existing client rate card using the same Rate Card ID."
      error={formError}
      onSubmit={submit}
      noValidate
      bodyClassName="space-y-5"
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
            disabled={createVendorMutation.isPending || !rateCards.length || !availableVendors.length}
            className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-5 py-2 text-sm font-bold text-white hover:bg-navy-500 disabled:opacity-50 transition"
          >
            <CheckCircle2 className="h-4 w-4" /> {createVendorMutation.isPending ? 'Linking…' : 'Create vendor rate card'}
          </button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-2">
        <label className="text-sm text-slate-400">
          Linked Client Rate Card (Rate Card ID)
          <SearchableSelect
            value={rateCardId}
            onChange={(event) => {
              setRateCardId(event.target.value);
              setVendorId('');
              setVendorRules(makeDefaultRules());
            }}
            className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white"
          >
            <option value="">{rateCards.length ? 'Select client rate card' : 'Create a client rate card first'}</option>
            {rateCards.map((card) => (
              <option key={card.id} value={card.id}>
                {card.name} · {card.customer_name || 'Client'} · {card.service_name} ({card.id})
              </option>
            ))}
          </SearchableSelect>
        </label>

        <label className="text-sm text-slate-400">
          Vendor
          <SearchableSelect
            value={vendorId}
            disabled={!rateCardId}
            onChange={(event) => setVendorId(event.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white disabled:opacity-50"
          >
            <option value="">
              {!rateCardId
                ? 'Select client rate card first'
                : availableVendors.length
                  ? 'Select vendor'
                  : 'All vendors are already linked to this rate card'}
            </option>
            {availableVendors.map((vendor) => (
              <option key={vendor.id} value={vendor.id}>
                {vendor.zolexora_id || vendor.id} — {vendor.name}
              </option>
            ))}
          </SearchableSelect>
        </label>
      </div>

      {selectedCard && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-cyan-500/20 bg-cyan-500/5 px-4 py-3 text-xs text-slate-300">
          <span className="inline-flex items-center gap-1.5 font-semibold text-cyan-300">
            <Link2 className="h-3.5 w-3.5" /> Linked Rate Card ID: <code className="font-mono">{selectedCard.id}</code>
          </span>
          <span>Client: <strong className="text-white">{selectedCard.customer_name || 'Client'}</strong></span>
          <span>Service: <strong className="text-white">{selectedCard.service_name}</strong></span>
          <span>Currency: <strong className="text-white">{selectedCard.currency}</strong></span>
        </div>
      )}

      <RateRulesEditor
        title={selectedVendor ? `${selectedVendor.name} cost rates` : 'Vendor cost rates'}
        rules={vendorRules}
        onChange={setVendorRules}
        pricingFields={pricingSchema?.custom_fields ?? []}
        decidingFactorFields={pricingSchema?.deciding_factor_fields ?? []}
        valueStoringFields={pricingSchema?.value_storing_fields ?? []}
        unavailableOutputFieldKeys={reservedOutputFields}
      />
    </FormModal>
  );
}
