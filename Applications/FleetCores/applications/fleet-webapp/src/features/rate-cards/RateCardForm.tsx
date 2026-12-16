import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2 } from 'lucide-react';
import { apiClient, fetchAllPages } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { useCreateRateCard } from './hooks';
import {
  asApiRules,
  makeDefaultRules,
  RateRulesEditor,
  validateRateRules,
} from './RateRulesEditor';
import { resolveBookingFieldSchema } from '../booking-field-schemas/api';
import { SearchableSelect } from '../../components/SearchableSelect';

interface Party { id: string; name: string; zolexora_id?: string }
interface Service { id: string; name: string; code: string; service_category: string }

export function RateCardForm({ onClose }: { onClose: () => void }) {
  const createMutation = useCreateRateCard();
  const [formError, setFormError] = useState('');
  const [name, setName] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [customerRules, setCustomerRules] = useState(makeDefaultRules());

  const { data: clients = [] } = useQuery({
    queryKey: ['rate-card-clients'],
    queryFn: () => fetchAllPages<Party>('/api/v1/crm/clients', 500),
  });
  const { data: services = [] } = useQuery({
    queryKey: ['rate-card-services', customerId],
    queryFn: () => apiClient<Service[]>(`/api/v1/services?active_only=true&client_id=${encodeURIComponent(customerId)}`),
    enabled: Boolean(customerId),
  });
  const { data: pricingSchema } = useQuery({
    queryKey: ['rate-card-pricing-fields', customerId, serviceId],
    queryFn: () => resolveBookingFieldSchema(customerId, serviceId),
    enabled: Boolean(customerId && serviceId),
  });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError('');
    if (name.trim().length < 2) return setFormError('Enter a rate card name of at least two characters.');
    if (!/^[A-Z]{3}$/.test(currency)) return setFormError('Currency must be a three-letter code, for example INR.');
    if (!customerId) return setFormError('Choose the client covered by this rate card.');
    if (!serviceId) return setFormError('Choose the client service covered by this rate card.');
    const rulesError = validateRateRules(customerRules, 'creating the client rate card');
    if (rulesError) return setFormError(rulesError);

    try {
      await createMutation.mutateAsync({
        name: name.trim(),
        side: 'CUSTOMER',
        customer_id: customerId,
        service_id: serviceId,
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
      setFormError(error instanceof Error ? error.message : 'Failed to create client rate card.');
    }
  };

  return (
    <FormModal
      onClose={onClose}
      size="wide"
      zIndexClass="z-[60]"
      title="Create client rate card"
      subtitle="Creates the client sell rate card and generates a Rate Card ID. Vendor rate cards are created separately and linked to this Rate Card ID."
      error={formError}
      onSubmit={submit}
      noValidate
      bodyClassName="space-y-5"
      footer={
        <>
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition">Cancel</button>
          <button type="submit" disabled={createMutation.isPending || !clients.length} className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-5 py-2 text-sm font-bold text-white hover:bg-navy-500 disabled:opacity-50 transition">
            <CheckCircle2 className="h-4 w-4" /> {createMutation.isPending ? 'Saving…' : 'Create client rate card'}
          </button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">
        <label className="text-sm text-slate-400 lg:col-span-2">Rate card name
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. North region employee transport" className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white" />
        </label>
        <label className="text-sm text-slate-400 lg:col-span-2">Client
          <SearchableSelect value={customerId} onChange={(event) => { setCustomerId(event.target.value); setServiceId(''); setCustomerRules(makeDefaultRules()); }} className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white">
            <option value="">Select client</option>
            {clients.map((client) => <option key={client.id} value={client.id}>{client.zolexora_id || client.id} — {client.name}</option>)}
          </SearchableSelect>
        </label>
        <label className="text-sm text-slate-400">Currency
          <input minLength={3} maxLength={3} pattern="[A-Z]{3}" value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 uppercase text-white" />
        </label>
        <label className="text-sm text-slate-400 lg:col-span-2">Client service
          <SearchableSelect disabled={!customerId} value={serviceId} onChange={(event) => { setServiceId(event.target.value); setCustomerRules(makeDefaultRules()); }} className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white disabled:opacity-50">
            <option value="">{customerId ? 'Select service' : 'Select client first'}</option>
            {services.map((service) => <option key={service.id} value={service.id}>{service.name} · {service.service_category}</option>)}
          </SearchableSelect>
        </label>
      </div>

      {!customerId || !serviceId ? (
        <div className="rounded-xl border border-dashed border-slate-700 bg-slate-950/60 px-4 py-6 text-center text-xs text-slate-400">
          Select a <span className="font-semibold text-white">Client</span> and <span className="font-semibold text-white">Client service</span> above to load the filtered <span className="text-cyan-300">RateCard Deciding Factor</span> and <span className="text-cyan-300">RateCard Storing Value</span> fields for that service.
        </div>
      ) : (
        <RateRulesEditor
          title="Client sell rates"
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
