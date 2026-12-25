import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Link2 } from 'lucide-react';
import { fetchAllPages } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { fetchParties, type BillingModel } from './api';
import { useCreateSubRateCard } from './hooks';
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

interface LinkedRateCard {
  id: string;
  name: string;
  party_id?: string;
  party_name?: string | null;
  customer_id: string;
  customer_name?: string | null;
  service_id?: string | null;
  service_name: string;
  currency: string;
  billing_model?: BillingModel;
  customer_rules: RateRuleDraft[];
  vendor_schedules: { party_id?: string; party_name?: string | null; vendor_id: string; vendor_name?: string | null; rules: RateRuleDraft[] }[];
}

function partyRoleBadge(party: { is_client?: boolean; is_vendor?: boolean; is_self?: boolean }) {
  const roles: string[] = [];
  if (party.is_self) roles.push('Self');
  if (party.is_client) roles.push('Client');
  if (party.is_vendor) roles.push('Vendor');
  return roles.length ? ` (${roles.join('/')})` : '';
}

export function VendorRateCardForm({
  onClose,
  initialRateCardId = '',
}: {
  onClose: () => void;
  initialRateCardId?: string;
}) {
  const createSubMutation = useCreateSubRateCard();
  const [formError, setFormError] = useState('');
  const [rateCardId, setRateCardId] = useState(initialRateCardId);
  const [partyId, setPartyId] = useState('');
  const [billingModel, setBillingModel] = useState<BillingModel>('PER_DUTY');
  const [billingModelTouched, setBillingModelTouched] = useState(false);
  const [subRules, setSubRules] = useState(makeDefaultRules());

  const { data: rateCards = [] } = useQuery({
    queryKey: ['rate-cards'],
    queryFn: () => fetchAllPages<LinkedRateCard>('/api/v1/rate-cards', 200, 100),
  });
  const { data: parties = [] } = useQuery({
    queryKey: ['rate-card-parties'],
    queryFn: fetchParties,
  });

  const selectedCard = rateCards.find((card) => card.id === rateCardId);
  const effectiveBillingModel: BillingModel = billingModelTouched
    ? billingModel
    : (selectedCard?.billing_model ?? billingModel);
  const linkedPartyIds = new Set((selectedCard?.vendor_schedules ?? []).map((schedule) => schedule.party_id || schedule.vendor_id));
  const availableParties = parties.filter((party) => !linkedPartyIds.has(party.id));
  const selectedParty = parties.find((party) => party.id === partyId);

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
    if (!rateCardId) return setFormError('Select the parent rate card to link this Sub ratecard to.');
    if (!partyId) return setFormError('Select the party for this Sub ratecard.');
    const rulesError = validateRateRules(subRules, 'creating the Sub ratecard');
    if (rulesError) return setFormError(rulesError);

    try {
      await createSubMutation.mutateAsync({
        rateCardId,
        payload: {
          party_id: partyId,
          billing_model: effectiveBillingModel,
          rules: asApiRules(subRules),
        },
      });
      onClose();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Failed to create Sub ratecard.');
    }
  };

  return (
    <FormModal
      onClose={onClose}
      size="wide"
      zIndexClass="z-[60]"
      title="Add Sub ratecard"
      subtitle="Link a Sub ratecard for a party to an existing rate card under the same Rate Card ID."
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
            disabled={createSubMutation.isPending || !rateCards.length || !availableParties.length}
            className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-5 py-2 text-sm font-bold text-white hover:bg-navy-500 disabled:opacity-50 transition"
          >
            <CheckCircle2 className="h-4 w-4" /> {createSubMutation.isPending ? 'Saving…' : 'Add Sub ratecard'}
          </button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-3">
        <label className="text-sm text-slate-400">
          Parent Rate Card (Rate Card ID)
          <SearchableSelect
            value={rateCardId}
            onChange={(event) => {
              setRateCardId(event.target.value);
              setPartyId('');
              setBillingModelTouched(false);
              setSubRules(makeDefaultRules());
            }}
            className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white"
          >
            <option value="">{rateCards.length ? 'Select rate card' : 'Create a rate card first'}</option>
            {rateCards.map((card) => (
              <option key={card.id} value={card.id}>
                {card.name} · {card.party_name || card.customer_name || 'Party'} · {card.service_name} ({card.id})
              </option>
            ))}
          </SearchableSelect>
        </label>

        <label className="text-sm text-slate-400">
          Party
          <SearchableSelect
            value={partyId}
            disabled={!rateCardId}
            onChange={(event) => setPartyId(event.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white disabled:opacity-50"
          >
            <option value="">
              {!rateCardId
                ? 'Select parent rate card first'
                : availableParties.length
                  ? 'Select party'
                  : 'All parties already have a Sub ratecard on this rate card'}
            </option>
            {availableParties.map((party) => (
              <option key={party.id} value={party.id}>
                {party.zolexora_id || party.id} — {party.name}{partyRoleBadge(party)}
              </option>
            ))}
          </SearchableSelect>
        </label>

        <label className="text-sm text-slate-400">
          Sub ratecard Billing Model
          <select
            value={effectiveBillingModel}
            disabled={!rateCardId}
            onChange={(event) => {
              setBillingModel(event.target.value as BillingModel);
              setBillingModelTouched(true);
            }}
            className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white disabled:opacity-50"
          >
            <option value="PER_DUTY">Per Duty</option>
            <option value="PER_BOOKING">Per Booking</option>
          </select>
        </label>
      </div>

      {selectedCard && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-cyan-500/20 bg-cyan-500/5 px-4 py-3 text-xs text-slate-300">
          <span className="inline-flex items-center gap-1.5 font-semibold text-cyan-300">
            <Link2 className="h-3.5 w-3.5" /> Rate Card ID: <code className="font-mono">{selectedCard.id}</code>
          </span>
          <span>Party: <strong className="text-white">{selectedCard.party_name || selectedCard.customer_name || '—'}</strong></span>
          <span>Service: <strong className="text-white">{selectedCard.service_name}</strong></span>
          <span>Billing model: <strong className="text-white">{selectedCard.billing_model === 'PER_BOOKING' ? 'Per Booking' : 'Per Duty'}</strong></span>
          <span>Currency: <strong className="text-white">{selectedCard.currency}</strong></span>
        </div>
      )}

      <RateRulesEditor
        title={selectedParty ? `${selectedParty.name} Sub ratecard rules` : 'Sub ratecard rules'}
        rules={subRules}
        onChange={setSubRules}
        pricingFields={pricingSchema?.custom_fields ?? []}
        decidingFactorFields={pricingSchema?.deciding_factor_fields ?? []}
        valueStoringFields={pricingSchema?.value_storing_fields ?? []}
        unavailableOutputFieldKeys={reservedOutputFields}
      />
    </FormModal>
  );
}
