import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2 } from 'lucide-react';
import { apiClient } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import {
  asApiRules,
  outputFieldKeys,
  RateRulesEditor,
  validateRateRules,
  type RateRuleDraft,
} from './RateRulesEditor';
import { resolveBookingFieldSchema } from '../booking-field-schemas/api';

interface VendorSchedule {
  vendor_id: string;
  vendor_name?: string | null;
  billing_model?: 'PER_DUTY' | 'PER_BOOKING';
  rules: RateRuleDraft[];
}
interface RateCard {
  id: string;
  name: string;
  customer_id: string;
  service_id?: string | null;
  billing_model?: 'PER_DUTY' | 'PER_BOOKING';
  customer_rules?: RateRuleDraft[];
  rules?: RateRuleDraft[];
  vendor_schedules?: VendorSchedule[];
}

function toLocalDateTimeInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function EditRatesModal({ card, onClose }: { card: RateCard; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [customerRules, setCustomerRules] = useState(card.customer_rules ?? card.rules ?? []);
  const vendorSchedules = card.vendor_schedules ?? [];
  const [error, setError] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState(() => toLocalDateTimeInput(new Date(Date.now() + 60_000)));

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
          billing_model: schedule.billing_model,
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

  const clientReservedOutputFields = vendorSchedules.flatMap((schedule) => outputFieldKeys(schedule.rules));

  const save = () => {
    setError('');
    if (!effectiveFrom) return setError('Choose when this rate version becomes effective.');
    const rulesError = validateRateRules(customerRules, 'creating this version');
    if (rulesError) return setError(rulesError);
    updateMutation.mutate();
  };

  return (
    <FormModal
      onClose={onClose}
      size="wide"
      title="Edit rate card"
      subtitle={`${card.name} · ${card.billing_model === 'PER_BOOKING' ? 'Per Booking' : 'Per Duty'} · saving creates a new immutable version`}
      error={error}
      bodyClassName="space-y-5"
      footer={
        <>
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition">Cancel</button>
          <button type="button" onClick={save} disabled={updateMutation.isPending} className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-6 py-2 text-sm font-bold text-white hover:bg-navy-500 disabled:opacity-50 transition">
            <CheckCircle2 className="h-4 w-4" /> {updateMutation.isPending ? 'Saving…' : 'Save new version'}
          </button>
        </>
      }
    >
          <label className="block max-w-xs text-sm text-slate-400">New version effective from
            <input required type="datetime-local" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white" />
          </label>
          <RateRulesEditor
            title="Party rate rules"
            rules={customerRules}
            onChange={setCustomerRules}
            pricingFields={pricingSchema?.custom_fields ?? []}
            decidingFactorFields={pricingSchema?.deciding_factor_fields}
            valueStoringFields={pricingSchema?.value_storing_fields}
            unavailableOutputFieldKeys={clientReservedOutputFields}
          />
    </FormModal>
  );
}
