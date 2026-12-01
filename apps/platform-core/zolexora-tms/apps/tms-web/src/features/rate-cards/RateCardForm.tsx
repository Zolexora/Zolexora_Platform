import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Plus, X } from 'lucide-react';
import { apiClient } from '../../lib/api';
import { useCreateRateCard } from './hooks';
import { makeDefaultRules, RateRulesEditor, type RateRuleDraft } from './RateRulesEditor';
import { resolveBookingFieldSchema } from '../booking-field-schemas/api';

interface Party { id: string; name: string }
interface Service { id: string; name: string; code: string; service_category: string }
interface VendorScheduleDraft { vendor_id: string; rules: RateRuleDraft[] }

const asApiRules = (rules: RateRuleDraft[]) => rules.map(({
  _conditionsValid: _ignored,
  _combinationLocked: _combinationLocked,
  ...rule
}) => rule);

const outputFieldKeys = (rules: RateRuleDraft[]) => rules.flatMap((rule) => {
  const value = rule.conditions.output_field_key;
  return typeof value === 'string' && value ? [value] : [];
});

export function RateCardForm({ onClose }: { onClose: () => void }) {
  const createMutation = useCreateRateCard();
  const [formError, setFormError] = useState('');
  const [name, setName] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [customerRules, setCustomerRules] = useState(makeDefaultRules());
  const [vendorSchedules, setVendorSchedules] = useState<VendorScheduleDraft[]>([]);
  const [selectedVendorId, setSelectedVendorId] = useState('');

  const { data: clients = [] } = useQuery({
    queryKey: ['rate-card-clients'],
    queryFn: () => apiClient<Party[]>('/api/v1/crm/clients'),
  });
  const { data: vendors = [] } = useQuery({
    queryKey: ['rate-card-vendors'],
    queryFn: () => apiClient<Party[]>('/api/v1/vendors?limit=200'),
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

  const addVendorSchedule = () => {
    if (!selectedVendorId || vendorSchedules.some((schedule) => schedule.vendor_id === selectedVendorId)) return;
    setVendorSchedules((current) => [...current, { vendor_id: selectedVendorId, rules: makeDefaultRules() }]);
    setSelectedVendorId('');
  };

  const updateVendorRules = (vendorId: string, rules: RateRuleDraft[]) => {
    setVendorSchedules((current) => current.map((schedule) =>
      schedule.vendor_id === vendorId ? { ...schedule, rules } : schedule,
    ));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError('');
    if (name.trim().length < 2) return setFormError('Enter a rate card name of at least two characters.');
    if (!/^[A-Z]{3}$/.test(currency)) return setFormError('Currency must be a three-letter code, for example INR.');
    if (!customerId) return setFormError('Choose the client covered by this rate card.');
    if (!serviceId) return setFormError('Choose the client service covered by this rate card.');
    if (!vendorSchedules.length) return setFormError('Add at least one vendor cost schedule.');
    if ([...customerRules, ...vendorSchedules.flatMap((schedule) => schedule.rules)]
      .some((rule) => rule._conditionsValid === false)) {
      return setFormError('Fix the invalid conditions JSON before saving.');
    }
    if ([...customerRules, ...vendorSchedules.flatMap((schedule) => schedule.rules)]
      .some((rule) => rule._combinationLocked === false)) {
      return setFormError('Save the rate-deciding booking-column combination for every rule before creating the rate card.');
    }
    if ([...customerRules, ...vendorSchedules.flatMap((schedule) => schedule.rules)]
      .some((rule) => typeof rule.conditions.output_field_key !== 'string' || !rule.conditions.output_field_key)) {
      return setFormError('Choose the number column that should store the calculated amount for every rule.');
    }

    try {
      await createMutation.mutateAsync({
        name: name.trim(),
        customer_id: customerId,
        service_id: serviceId,
        currency,
        active: true,
        initial_version: {
          effective_from: new Date().toISOString(),
          is_immutable: true,
          customer_rules: asApiRules(customerRules),
          vendor_schedules: vendorSchedules.map((schedule) => ({
            vendor_id: schedule.vendor_id,
            rules: asApiRules(schedule.rules),
          })),
        },
      });
      onClose();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Failed to create rate card.');
    }
  };

  const scheduledVendorIds = new Set(vendorSchedules.map((schedule) => schedule.vendor_id));
  const availableVendors = vendors.filter((vendor) => !scheduledVendorIds.has(vendor.id));
  const clientReservedOutputFields = vendorSchedules.flatMap((schedule) => outputFieldKeys(schedule.rules));

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-sm">
      <div className="my-8 flex max-h-[92vh] w-full max-w-5xl flex-col rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 p-6">
          <div>
            <h2 className="text-xl font-bold text-white">Create paired rate card</h2>
            <p className="text-sm text-slate-400">One client price schedule and vendor-specific cost schedules share the same card ID and version.</p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-500 hover:text-white"><X className="h-5 w-5" /></button>
        </div>

        <form noValidate onSubmit={submit} className="flex-1 space-y-5 overflow-y-auto p-6">
          {formError && <div className="rounded-lg border border-rose-500/20 bg-rose-500/10 p-3 text-sm text-rose-300">{formError}</div>}

          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">
            <label className="text-sm text-slate-400 lg:col-span-2">Rate card name
              <input value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. North region employee transport" className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white" />
            </label>
            <label className="text-sm text-slate-400 lg:col-span-2">Client
              <select value={customerId} onChange={(event) => { setCustomerId(event.target.value); setServiceId(''); }} className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white">
                <option value="">Select client</option>
                {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
              </select>
            </label>
            <label className="text-sm text-slate-400">Currency
              <input minLength={3} maxLength={3} pattern="[A-Z]{3}" value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 uppercase text-white" />
            </label>
            <label className="text-sm text-slate-400 lg:col-span-2">Client service
              <select disabled={!customerId} value={serviceId} onChange={(event) => setServiceId(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-white disabled:opacity-50">
                <option value="">{customerId ? 'Select service' : 'Select client first'}</option>
                {services.map((service) => <option key={service.id} value={service.id}>{service.name} · {service.service_category}</option>)}
              </select>
            </label>
          </div>

          <RateRulesEditor title="Client sell rates" rules={customerRules} onChange={setCustomerRules} pricingFields={pricingSchema?.custom_fields ?? []} unavailableOutputFieldKeys={clientReservedOutputFields} />

          <section className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/40 p-4">
            <div>
              <h3 className="font-semibold text-white">Vendor cost schedules</h3>
              <p className="mt-1 text-xs text-slate-500">Add a separate cost schedule for every vendor that may fulfill this client’s work.</p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <select value={selectedVendorId} onChange={(event) => setSelectedVendorId(event.target.value)} className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white">
                <option value="">Select vendor to add</option>
                {availableVendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
              </select>
              <button type="button" onClick={addVendorSchedule} disabled={!selectedVendorId} className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-800 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-40"><Plus className="h-4 w-4" /> Add vendor</button>
            </div>
            {vendorSchedules.map((schedule) => {
              const vendor = vendors.find((item) => item.id === schedule.vendor_id);
              return (
                <div key={schedule.vendor_id} className="space-y-3 rounded-xl border border-slate-700 p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-200">{vendor?.name || 'Vendor'}</span>
                    <button type="button" onClick={() => setVendorSchedules((current) => current.filter((item) => item.vendor_id !== schedule.vendor_id))} className="text-xs text-rose-300 hover:text-rose-200">Remove vendor</button>
                  </div>
                  <RateRulesEditor
                    title={`${vendor?.name || 'Vendor'} cost rates`}
                    rules={schedule.rules}
                    onChange={(rules) => updateVendorRules(schedule.vendor_id, rules)}
                    pricingFields={pricingSchema?.custom_fields ?? []}
                    unavailableOutputFieldKeys={[
                      ...outputFieldKeys(customerRules),
                      ...vendorSchedules
                        .filter((other) => other.vendor_id !== schedule.vendor_id)
                        .flatMap((other) => outputFieldKeys(other.rules)),
                    ]}
                  />
                </div>
              );
            })}
          </section>

          <div className="flex justify-end gap-3 border-t border-slate-800 pt-4">
            <button type="button" onClick={onClose} className="rounded-lg px-4 py-2 text-sm text-slate-400 hover:text-white">Cancel</button>
            <button type="submit" disabled={createMutation.isPending || !clients.length || !vendors.length} className="inline-flex items-center gap-2 rounded-lg bg-navy-600 px-5 py-2 text-sm font-bold text-white hover:bg-navy-500 disabled:opacity-50">
              <CheckCircle2 className="h-4 w-4" /> {createMutation.isPending ? 'Saving…' : 'Create paired rate card'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
