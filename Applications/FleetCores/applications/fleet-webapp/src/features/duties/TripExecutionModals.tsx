import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import type { Duty, Trip, TripCompletionFieldDefinition, TripCompleteRequest, TripStartRequest } from '../../types';

export interface ExecutionDutyTarget {
  id: string;
  duty_number: string;
  pickup_address?: string;
  drop_address?: string;
  escort_required?: boolean | null;
  safe_drop_confirmed_at?: string | null;
  booking?: {
    customer_id?: string | null;
    booking_type?: string;
    pickup_address?: string;
    drop_address?: string;
    escort_required?: boolean;
    safe_drop_confirmed_at?: string | null;
  };
  vehicle?: {
    odometer_km?: number | null;
  };
}

export function getDutySafeDropState(duty: ExecutionDutyTarget) {
  const escortRequired = Boolean(duty.booking?.escort_required ?? duty.escort_required);
  const safeDropConfirmed = Boolean(
    duty.booking?.safe_drop_confirmed_at ?? duty.safe_drop_confirmed_at
  );
  return { escortRequired, safeDropConfirmed };
}

export function useDutyExecutionActions() {
  const queryClient = useQueryClient();

  const invalidateExecutionQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['duties'] });
    queryClient.invalidateQueries({ queryKey: ['dispatch-board'] });
    queryClient.invalidateQueries({ queryKey: ['trips'] });
    queryClient.invalidateQueries({ queryKey: ['bookings'] });
    queryClient.invalidateQueries({ queryKey: ['invoices'] });
    queryClient.invalidateQueries({ queryKey: ['billing'] });
    queryClient.invalidateQueries({ queryKey: ['payables'] });
    queryClient.invalidateQueries({ queryKey: ['pl-summary'] });
    queryClient.invalidateQueries({ queryKey: ['receivables-ageing'] });
  };

  const acceptMutation = useMutation({
    mutationFn: (dutyId: string) =>
      apiClient<Duty>(`/api/v1/duties/${dutyId}/accept`, { method: 'POST' }),
    onSuccess: () => {
      invalidateExecutionQueries();
      toast.success('Duty accepted');
    },
    onError: (err: Error) => toast.error(err.message || 'Error accepting duty'),
  });

  const rejectMutation = useMutation({
    mutationFn: ({ dutyId, reason }: { dutyId: string; reason?: string }) =>
      apiClient<Duty>(`/api/v1/duties/${dutyId}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: reason?.trim() || undefined }),
      }),
    onSuccess: () => {
      invalidateExecutionQueries();
      toast.success('Duty rejected and returned to unassigned queue');
    },
    onError: (err: Error) => toast.error(err.message || 'Error rejecting duty'),
  });

  const arrivePickupMutation = useMutation({
    mutationFn: (dutyId: string) =>
      apiClient<Duty>(`/api/v1/duties/${dutyId}/arrived-pickup`, { method: 'POST' }),
    onSuccess: () => {
      invalidateExecutionQueries();
      toast.success('Marked arrived at pickup');
    },
    onError: (err: Error) => toast.error(err.message || 'Failed to mark arrived at pickup'),
  });

  const startTransitMutation = useMutation({
    mutationFn: (dutyId: string) =>
      apiClient<Duty>(`/api/v1/duties/${dutyId}/in-transit`, { method: 'POST' }),
    onSuccess: () => {
      invalidateExecutionQueries();
      toast.success('Trip is now in transit to drop');
    },
    onError: (err: Error) => toast.error(err.message || 'Failed to start transit'),
  });

  const arriveDropMutation = useMutation({
    mutationFn: (dutyId: string) =>
      apiClient<Duty>(`/api/v1/duties/${dutyId}/arrived-drop`, { method: 'POST' }),
    onSuccess: () => {
      invalidateExecutionQueries();
      toast.success('Marked arrived at drop');
    },
    onError: (err: Error) => toast.error(err.message || 'Failed to mark arrived at drop'),
  });

  const completeDutyMutation = useMutation({
    mutationFn: (dutyId: string) =>
      apiClient<Duty>(`/api/v1/duties/${dutyId}/complete`, { method: 'POST' }),
    onSuccess: () => {
      invalidateExecutionQueries();
      toast.success('Duty completed and ready for billing');
    },
    onError: (err: Error) => toast.error(err.message || 'Failed to complete duty'),
  });

  const confirmSafeDropMutation = useMutation({
    mutationFn: (dutyId: string) =>
      apiClient<Duty>(`/api/v1/duties/${dutyId}/safe-drop`, {
        method: 'POST',
        body: JSON.stringify({}),
      }),
    onSuccess: () => {
      invalidateExecutionQueries();
      toast.success('Night-shift safe drop confirmed');
    },
    onError: (err: Error) => toast.error(err.message || 'Failed to confirm safe drop'),
  });

  const updateStopMutation = useMutation({
    mutationFn: ({
      dutyId,
      seq,
      status,
      pin,
    }: {
      dutyId: string;
      seq: number;
      status: 'ARRIVED' | 'BOARDED' | 'DROPPED' | 'NO_SHOW' | 'DELIVERED';
      pin?: string;
    }) =>
      apiClient<Duty>(`/api/v1/duties/${dutyId}/stops/${seq}/update`, {
        method: 'POST',
        body: JSON.stringify({ status, ...(pin ? { pin } : {}) }),
      }),
    onSuccess: (_res, vars) => {
      invalidateExecutionQueries();
      toast.success(`Stop #${vars.seq} marked ${vars.status}`);
    },
    onError: (err: Error) => toast.error(err.message || 'Failed to update stop'),
  });

  const startTripMutation = useMutation({
    mutationFn: ({ dutyId, req }: { dutyId: string; req: TripStartRequest }) =>
      apiClient<Trip>(`/api/v1/trips/duties/${dutyId}/start`, {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    onSuccess: () => {
      invalidateExecutionQueries();
      toast.success('Trip started');
    },
  });

  const completeTripMutation = useMutation({
    mutationFn: ({ tripId, req }: { tripId: string; req: TripCompleteRequest }) =>
      apiClient<Trip>(`/api/v1/trips/${tripId}/complete`, {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    onSuccess: () => {
      invalidateExecutionQueries();
      toast.success('Trip completed');
    },
  });

  return {
    acceptMutation,
    rejectMutation,
    arrivePickupMutation,
    startTransitMutation,
    arriveDropMutation,
    completeDutyMutation,
    confirmSafeDropMutation,
    updateStopMutation,
    startTripMutation,
    completeTripMutation,
  };
}

export function StartTripModal({
  duty,
  onClose,
  startTripMutation,
}: {
  duty: ExecutionDutyTarget;
  onClose: () => void;
  startTripMutation: ReturnType<typeof useDutyExecutionActions>['startTripMutation'];
}) {
  const [startOdo, setStartOdo] = useState(() =>
    duty.vehicle?.odometer_km != null ? String(duty.vehicle.odometer_km) : '50000.00'
  );
  const [formError, setFormError] = useState('');
  const pickupAddress = duty.pickup_address ?? duty.booking?.pickup_address;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError('');
    try {
      await startTripMutation.mutateAsync({
        dutyId: duty.id,
        req: {
          start_odometer: startOdo,
          start_location: pickupAddress ? { address: pickupAddress } : {},
        },
      });
      onClose();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Failed to start trip');
    }
  };

  return (
    <FormModal
      onClose={onClose}
      size="compact"
      title="Start Duty & Trip"
      subtitle={
        <>
          Duty <span className="font-mono text-silver-400 font-semibold">{duty.duty_number}</span>
        </>
      }
      error={formError}
      onSubmit={handleSubmit}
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
            disabled={startTripMutation.isPending}
            className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-600 transition disabled:opacity-50"
          >
            {startTripMutation.isPending ? 'Starting...' : 'Start Duty'}
          </button>
        </>
      }
    >
      <div>
        <label className="block text-xs font-medium text-slate-400 mb-1">Starting Odometer (KM) *</label>
        <input
          type="number"
          step="0.01"
          required
          value={startOdo}
          onChange={(e) => setStartOdo(e.target.value)}
          className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
        />
      </div>

      {pickupAddress && (
        <div className="rounded-xl border border-slate-800/80 bg-slate-950/60 p-3 text-xs text-slate-400">
          <span className="font-semibold text-slate-300">Starting Location: </span>
          {pickupAddress}
        </div>
      )}
    </FormModal>
  );
}

export function CompleteTripModal({
  duty,
  tripId,
  tripStatus,
  startOdometer,
  tripCompletionFields = [],
  completionData = {},
  canCompleteDuty = false,
  onClose,
  completeTripMutation,
  completeDutyMutation,
  confirmSafeDropMutation,
}: {
  duty: ExecutionDutyTarget;
  tripId: string;
  tripStatus?: string;
  startOdometer: number | string;
  tripCompletionFields?: TripCompletionFieldDefinition[];
  completionData?: Record<string, unknown>;
  canCompleteDuty?: boolean;
  onClose: () => void;
  completeTripMutation: ReturnType<typeof useDutyExecutionActions>['completeTripMutation'];
  completeDutyMutation?: ReturnType<typeof useDutyExecutionActions>['completeDutyMutation'];
  confirmSafeDropMutation: ReturnType<typeof useDutyExecutionActions>['confirmSafeDropMutation'];
}) {
  const [form, setForm] = useState(() => ({
    end_odometer: (parseFloat(String(startOdometer || 0)) + 50).toFixed(2),
    toll_amount: '0.00',
    fuel_amount: '0.00',
    parking_amount: '0.00',
    waiting_minutes: 0,
    notes: '',
  }));
  const [tolls, setTolls] = useState<Array<{ toll_name: string; amount: string }>>([]);
  const [formError, setFormError] = useState('');
  const [completionValues, setCompletionValues] = useState<Record<string, unknown>>(completionData);
  const [tripDone, setTripDone] = useState(() => tripStatus === 'TRIP_COMPLETED');
  const dropAddress = duty.drop_address ?? duty.booking?.drop_address;
  const { escortRequired, safeDropConfirmed } = getDutySafeDropState(duty);
  const [safeDropJustConfirmed, setSafeDropJustConfirmed] = useState(false);
  const shouldFinalizeDuty = Boolean(canCompleteDuty && completeDutyMutation);
  const isSubmitting = completeTripMutation.isPending || Boolean(completeDutyMutation?.isPending);

  const tollRowsTotal = tolls.reduce((sum, row) => {
    const num = parseFloat(row.amount);
    return sum + (Number.isFinite(num) && num > 0 ? num : 0);
  }, 0);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (!tripDone && parseFloat(form.end_odometer) < parseFloat(String(startOdometer))) {
      setFormError(
        `Ending odometer (${form.end_odometer} KM) cannot be less than starting odometer (${startOdometer} KM)`
      );
      return;
    }
    const normalizedTolls = tolls
      .filter((row) => row.toll_name.trim() !== '' || row.amount.trim() !== '')
      .map((row) => ({
        toll_name: row.toll_name.trim(),
        amount: row.amount.trim() || '0',
      }));
    if (normalizedTolls.some((row) => !row.toll_name)) {
      setFormError('Enter a toll name for each toll row.');
      return;
    }
    if (normalizedTolls.some((row) => !Number.isFinite(parseFloat(row.amount)) || parseFloat(row.amount) < 0)) {
      setFormError('Enter a valid non-negative amount for each toll row.');
      return;
    }
    try {
      if (!tripDone) {
        const computedTollAmount = normalizedTolls.length
          ? normalizedTolls.reduce((sum, row) => sum + parseFloat(row.amount), 0).toFixed(2)
          : form.toll_amount;
        await completeTripMutation.mutateAsync({
          tripId,
          req: {
            end_odometer: form.end_odometer,
            end_location: dropAddress ? { address: dropAddress } : {},
            toll_amount: computedTollAmount,
            tolls: normalizedTolls,
            fuel_amount: form.fuel_amount,
            parking_amount: form.parking_amount,
            waiting_minutes: Number(form.waiting_minutes),
            notes: form.notes,
            completion_data: completionValues,
          },
        });
        setTripDone(true);
      }
      if (shouldFinalizeDuty && completeDutyMutation) {
        await completeDutyMutation.mutateAsync(duty.id);
      }
      onClose();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Failed to complete trip');
    }
  };

  return (
    <FormModal
      onClose={onClose}
      size={tripCompletionFields.length > 2 ? 'wide' : 'compact'}
      title={shouldFinalizeDuty ? 'Complete Trip & Finalize Duty' : 'Complete Trip'}
      subtitle={
        <>
          Duty <span className="font-mono text-silver-400 font-semibold">{duty.duty_number}</span>
        </>
      }
      error={formError}
      onSubmit={handleSubmit}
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
            disabled={isSubmitting}
            className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-silver-700 transition disabled:opacity-50"
          >
            {isSubmitting
              ? 'Finalizing...'
              : shouldFinalizeDuty
                ? 'Finalize Trip & Complete Duty'
                : 'Finalize Trip'}
          </button>
        </>
      }
    >
      {escortRequired && !safeDropConfirmed && !safeDropJustConfirmed && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
          <span>Escorted night-shift duty requires Safe Drop confirmation before completing.</span>
          <button
            type="button"
            onClick={async () => {
              try {
                await confirmSafeDropMutation.mutateAsync(duty.id);
                setSafeDropJustConfirmed(true);
                setFormError('');
              } catch (err: unknown) {
                setFormError(err instanceof Error ? err.message : 'Failed to confirm safe drop');
              }
            }}
            disabled={confirmSafeDropMutation.isPending}
            className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-amber-400/40 bg-amber-500/20 px-2.5 py-1.5 font-semibold text-amber-100 hover:bg-amber-500 hover:text-slate-950 transition disabled:opacity-50"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {confirmSafeDropMutation.isPending ? 'Confirming...' : 'Confirm Safe Drop'}
          </button>
        </div>
      )}

      <div>
        <label className="block text-xs font-medium text-slate-400 mb-1">
          Ending Odometer (KM) * (Must be &ge; {startOdometer} KM)
        </label>
        <input
          type="number"
          step="0.01"
          required
          value={form.end_odometer}
          onChange={(e) => setForm({ ...form, end_odometer: e.target.value })}
          className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
        />
      </div>

      <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <label className="block text-xs font-medium text-slate-300">Tolls</label>
            <p className="text-[11px] text-slate-500">
              {tolls.length > 0
                ? `Total: ₹${tollRowsTotal.toFixed(2)} across ${tolls.length} plaza${tolls.length === 1 ? '' : 's'}`
                : 'Add named toll plazas or enter a flat total below.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setTolls((prev) => [...prev, { toll_name: '', amount: '' }])}
            className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20 transition"
          >
            <Plus className="h-3.5 w-3.5" /> Add Toll
          </button>
        </div>

        {tolls.map((row, idx) => (
          <div key={idx} className="grid grid-cols-[1fr_110px_auto] items-center gap-2">
            <input
              type="text"
              placeholder="Toll plaza name (e.g. Kherki Daula)"
              value={row.toll_name}
              onChange={(e) =>
                setTolls((prev) => prev.map((item, i) => (i === idx ? { ...item, toll_name: e.target.value } : item)))
              }
              className="w-full rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
            />
            <input
              type="number"
              step="0.01"
              min="0"
              placeholder="Amount (₹)"
              value={row.amount}
              onChange={(e) =>
                setTolls((prev) => prev.map((item, i) => (i === idx ? { ...item, amount: e.target.value } : item)))
              }
              className="w-full rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setTolls((prev) => prev.filter((_, i) => i !== idx))}
              aria-label={`Remove toll ${idx + 1}`}
              className="rounded-lg border border-slate-800 p-1.5 text-slate-400 hover:border-rose-500/40 hover:text-rose-300 transition"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>

      <div className={tolls.length > 0 ? 'grid grid-cols-2 gap-3' : 'grid grid-cols-3 gap-3'}>
        {tolls.length === 0 && (
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Toll (₹)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={form.toll_amount}
              onChange={(e) => setForm({ ...form, toll_amount: e.target.value })}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
            />
          </div>
        )}
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">Fuel (₹)</label>
          <input
            type="number"
            step="0.01"
            value={form.fuel_amount}
            onChange={(e) => setForm({ ...form, fuel_amount: e.target.value })}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">Parking (₹)</label>
          <input
            type="number"
            step="0.01"
            value={form.parking_amount}
            onChange={(e) => setForm({ ...form, parking_amount: e.target.value })}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
          />
        </div>
      </div>

      <div>
        <label className="block text-xs font-medium text-slate-400 mb-1">Trip Closing Notes</label>
        <textarea
          rows={2}
          placeholder="Gate pass number, POD remarks, delivery signature confirmation..."
          value={form.notes}
          onChange={(e) => setForm({ ...form, notes: e.target.value })}
          className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
        />
      </div>

      {tripCompletionFields.length > 0 && (
        <section className="space-y-3 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.04] p-4">
          <div>
            <h3 className="text-sm font-semibold text-white">Required trip closeout fields</h3>
            <p className="text-xs text-slate-400">Complete these service-specific fields before the trip can be closed.</p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {tripCompletionFields.map((field) => {
              const value = completionValues[field.key];
              const updateValue = (next: unknown) =>
                setCompletionValues((current) => ({ ...current, [field.key]: next }));
              return (
                <div key={field.key}>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    {field.label} <span className="text-rose-300">*</span>
                  </label>
                  {field.type === 'select' ? (
                    <select
                      required
                      value={typeof value === 'string' ? value : ''}
                      onChange={(e) => updateValue(e.target.value)}
                      className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white"
                    >
                      <option value="">Select {field.label.toLowerCase()}...</option>
                      {field.allowed.map((option) => <option key={option} value={option}>{option}</option>)}
                    </select>
                  ) : field.type === 'boolean' ? (
                    <select
                      required
                      value={value === true ? 'true' : value === false ? 'false' : ''}
                      onChange={(e) => updateValue(e.target.value === '' ? undefined : e.target.value === 'true')}
                      className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white"
                    >
                      <option value="">Select yes or no...</option>
                      <option value="true">Yes</option>
                      <option value="false">No</option>
                    </select>
                  ) : (
                    <input
                      required
                      type={field.type}
                      maxLength={field.type === 'text' ? 2000 : undefined}
                      step={field.type === 'number' ? 'any' : undefined}
                      value={typeof value === 'string' || typeof value === 'number' ? String(value) : ''}
                      onChange={(e) => updateValue(e.target.value)}
                      className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white"
                    />
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </FormModal>
  );
}
