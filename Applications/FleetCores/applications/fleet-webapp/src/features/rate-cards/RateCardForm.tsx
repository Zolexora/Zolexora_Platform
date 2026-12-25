import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2 } from 'lucide-react';
import { apiClient } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { fetchParties, type BillingModel } from './api';
import { useCreateRateCard } from './hooks';
import {
  asApiRules,
  makeDefaultRules,
  RateRulesEditor,
  validateRateRules,
} from './RateRulesEditor';
import { resolveBookingFieldSchema } from '../booking-field-schemas/api';
import { SearchableSelect } from '../../components/SearchableSelect';

interface Service { id: string; name: string; code: string; service_category: string }

function partyRoleBadge(party: { is_client?: boolean; is_vendor?: boolean; is_self?: boolean }) {
  const roles: string[] = [];
  if (party.is_self) roles.push('Self');
  if (party.is_client) roles.push('Client');
  if (party.is_vendor) roles.push('Vendor');
  return roles.length ? ` (${roles.join('/')})` : '';
}

export function RateCardForm({ onClose }: { onClose: () => void }) {
  const createMutation = useCreateRateCard();
  const [formError, setFormError] = useState('');
  const [name, setName] = useState('');
  const [partyId, setPartyId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [billingModel, setBillingModel] = useState<BillingModel>('PER_DUTY');
  const [currency, setCurrency] = useState('INR');
  const [customerRules, setCustomerRules] = useState(makeDefaultRules());

  const { data: parties = [] } = useQuery({
    queryKey: ['rate-card-parties'],
    queryFn: fetchParties,
  });
  const { data: services = [] } = useQuery({
    queryKey: ['rate-card-services', partyId],
    queryFn: () => apiClient<Service[]>(`/api/v1/services?active_only=true&client_id=${encodeURIComponent(partyId)}`),
    enabled: Boolean(partyId),
  });
  const { data: pricingSchema } = useQuery({
    queryKey: ['rate-card-pricing-fields', partyId, serviceId],
    queryFn: () => resolveBookingFieldSchema(partyId, serviceId),
    enabled: Boolean(partyId && serviceId),
  });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError('');
    if (name.trim().length < 2) return setFormError('Enter a rate card name of at least two characters.');
    if (!/^[A-Z]{3}$/.test(currency)) return setFormError('Currency must be a three-letter code, for example INR.');
    if (!partyId) return setFormError('Choose the party covered by this rate card.');
    if (!serviceId) return setFormError('Choose the service covered by this rate card.');
    const rulesError = validateRateRules(customerRules, 'creating the rate card');
    if (rulesError) return setFormError(rulesError);

    try {
      await createMutation.mutateAsync({
        name: name.trim(),
        side: 'CUSTOMER',
        party_id: partyId,
        customer_id: partyId,
        service_id: serviceId,
        billing_model: billingModel,
        currency,
        active: true,
        initial_version: {
          effective_from: new Date().toISOString(),
          is_immutable: true,
          customer_rules: asApiRules(customerRules),
          vendor_schedules: [],
        },
      });
      onClose();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Failed to create rate card.');
    }
  };

  return (
    <FormModal
      onClose={onClose}
      size="wide"
      zIndexClass="z-[60]"
      title="Create rate card"
      subtitle="Choose the party, service, and billing model (Per Duty or Per Booking). Sub ratecards can be added afterwards under the same Rate Card ID."
      error={formError}
      onSubmit={submit}
      noValidate
      bodyClassName="space-y-5"
      footer={
        <>
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition">Cancel</button>
          <button type="submit" disabled={createMutation.isPending || !parties.length} className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-5 py-2 text-sm font-bold text-white hover:bg-navy-500 disabled:opacity-50 transition">
            <CheckCircle2 className="h-4 w-4" /> {createMutation.isPending ? 'Saving…' : 'Create rate card'}
          </button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">
        <label className="text-sm text-slate-400 lg:col-span-2">Rate card name
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. North region employee transport" className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white" />
        </label>
        <label className="text-sm text-slate-400 lg:col-span-2">Party
          <SearchableSelect value={partyId} onChange={(event) => { setPartyId(event.target.value); setServiceId(''); setCustomerRules(makeDefaultRules()); }} className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white">
            <option value="">Select party</option>
            {parties.map((party) => (
              <option key={party.id} value={party.id}>
                {party.zolexora_id || party.id} — {party.name}{partyRoleBadge(party)}
              </option>
            ))}
          </SearchableSelect>
        </label>
        <label className="text-sm text-slate-400">Currency
          <input minLength={3} maxLength={3} pattern="[A-Z]{3}" value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 uppercase text-white" />
        </label>
        <label className="text-sm text-slate-400 lg:col-span-2">Service
          <SearchableSelect disabled={!partyId} value={serviceId} onChange={(event) => { setServiceId(event.target.value); setCustomerRules(makeDefaultRules()); }} className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white disabled:opacity-50">
            <option value="">{partyId ? 'Select service' : 'Select party first'}</option>
            {services.map((service) => <option key={service.id} value={service.id}>{service.name} · {service.service_category}</option>)}
          </SearchableSelect>
        </label>
        <label className="text-sm text-slate-400 lg:col-span-2">Billing model
          <select
            value={billingModel}
            onChange={(event) => setBillingModel(event.target.value as BillingModel)}
            className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white"
          >
            <option value="PER_DUTY">Per Duty</option>
            <option value="PER_BOOKING">Per Booking</option>
          </select>
        </label>
      </div>

      {!partyId || !serviceId ? (
        <div className="rounded-xl border border-dashed border-slate-700 bg-slate-950/60 px-4 py-6 text-center text-xs text-slate-400">
          Select a <span className="font-semibold text-white">Party</span> and <span className="font-semibold text-white">Service</span> above to load the filtered <span className="text-cyan-300">RateCard Deciding Factor</span> and <span className="text-cyan-300">RateCard Storing Value</span> fields for that service.
        </div>
      ) : (
        <RateRulesEditor
          title="Party rate rules"
          rules={customerRules}
          onChange={setCustomerRules}
          pricingFields={pricingSchema?.custom_fields ?? []}
          decidingFactorFields={pricingSchema?.deciding_factor_fields ?? []}
          valueStoringFields={pricingSchema?.value_storing_fields ?? []}
        />
      )}
    </FormModal>
  );
}
