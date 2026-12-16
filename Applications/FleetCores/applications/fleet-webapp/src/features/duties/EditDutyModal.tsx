import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Plus, Shield, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { BookingCustomFieldsSection } from '../../components/BookingCustomFieldsSection';
import {
  resolveBookingFieldSchema,
  validateCustomFieldValues,
} from '../booking-field-schemas/api';
import type {
  BookingCargoItem,
  BookingPassengerEntry,
  BookingStop,
  Duty,
  Vehicle,
} from '../../types';
import { SearchableSelect } from '../../components/SearchableSelect';

interface Props {
  duty: Duty;
  vehicles: Vehicle[];
  onClose: () => void;
  onUpdated?: (updated: Duty) => void;
}

const inputCls =
  'w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none';
const subInputCls =
  'rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600';

function toLocalDatetimeInput(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function optNum(v: unknown): number | undefined {
  if (v === '' || v === undefined || v === null) return undefined;
  const n = Number(v);
  return Number.isNaN(n) ? undefined : n;
}

function FieldLabel({ label, required }: { label: string; required?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span>{label}</span>
      {required ? (
        <span className="text-amber-400">*</span>
      ) : (
        <span className="rounded bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-normal text-slate-400">
          Optional
        </span>
      )}
    </span>
  );
}

export function EditDutyModal({ duty, vehicles, onClose, onUpdated }: Props) {
  const queryClient = useQueryClient();
  const booking = duty.booking;
  const serviceType = booking?.service_type === 'CARGO' ? 'CARGO' : 'PASSENGER';

  const [formError, setFormError] = useState('');
  const [scheduledStart, setScheduledStart] = useState(() => toLocalDatetimeInput(duty.scheduled_start_time));
  const [scheduledEnd, setScheduledEnd] = useState(() => toLocalDatetimeInput(duty.scheduled_end_time));
  const [supervisorName, setSupervisorName] = useState(duty.supervisor_name ?? '');
  const [supervisorPhone, setSupervisorPhone] = useState(duty.supervisor_phone ?? '');
  const [notes, setNotes] = useState(duty.notes ?? '');

  const [dutyStart, setDutyStart] = useState(() => toLocalDatetimeInput(booking?.duty_start_time));
  const [dutyEnd, setDutyEnd] = useState(() => toLocalDatetimeInput(booking?.duty_end_time));
  const [routeCode, setRouteCode] = useState(booking?.route_info?.route_code ?? '');
  const [routeStartOdo, setRouteStartOdo] = useState(
    booking?.route_info?.start_odometer !== undefined && booking?.route_info?.start_odometer !== null
      ? String(booking.route_info.start_odometer)
      : '',
  );
  const [routeEndOdo, setRouteEndOdo] = useState(
    booking?.route_info?.end_odometer !== undefined && booking?.route_info?.end_odometer !== null
      ? String(booking.route_info.end_odometer)
      : '',
  );
  const [passengers, setPassengers] = useState<BookingPassengerEntry[]>(() => {
    const existing = booking?.route_info?.passengers;
    if (Array.isArray(existing) && existing.length > 0) {
      return existing.map((p) => ({
        ...p,
        actual_pickup_time: toLocalDatetimeInput(p.actual_pickup_time),
        actual_drop_time: toLocalDatetimeInput(p.actual_drop_time),
      }));
    }
    return [{ name: '', gender: '', phone: '', email: '', employee_id: '', boarding_pin: '', pickup_address: booking?.pickup_address ?? '', drop_address: booking?.drop_address ?? '' }];
  });
  const [cargoItems, setCargoItems] = useState<BookingCargoItem[]>(() => {
    const existing = booking?.route_info?.cargo_items;
    if (Array.isArray(existing) && existing.length > 0) {
      return existing.map((c) => ({
        ...c,
        actual_pickup_time: toLocalDatetimeInput(c.actual_pickup_time),
        actual_drop_time: toLocalDatetimeInput(c.actual_drop_time),
      }));
    }
    return [{ material: booking?.cargo_description ?? '', weight_kg: booking?.cargo_weight_kg ?? '', quantity: '', notes: '', pickup_address: booking?.pickup_address ?? '', drop_address: booking?.drop_address ?? '' }];
  });
  const [vReq, setVReq] = useState<Record<string, any>>(() => ({ ...(booking?.vehicle_requirements ?? {}) }));
  const [dReq, setDReq] = useState<Record<string, any>>(() => ({ ...(booking?.driver_requirements ?? {}) }));
  const [stops, setStops] = useState<BookingStop[]>(() => (Array.isArray(booking?.stops) ? booking.stops : []));
  const [opInstructions, setOpInstructions] = useState(booking?.special_instructions ?? '');
  const [ewayNo, setEwayNo] = useState(booking?.eway_bill_number ?? '');
  const [ewayValid, setEwayValid] = useState(() => toLocalDatetimeInput(booking?.eway_bill_valid_until));
  const [escortRequired, setEscortRequired] = useState<boolean>(Boolean(booking?.escort_required));
  const [escortGuard, setEscortGuard] = useState(booking?.escort_guard_name ?? '');
  const [boardingPin, setBoardingPin] = useState(booking?.boarding_pin ?? '');
  const [customValues, setCustomValues] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(booking?.custom_fields ?? {})) {
      if (v !== undefined && v !== null) out[k] = String(v);
    }
    return out;
  });

  useEffect(() => {
    setFormError('');
  }, [duty.id]);

  const { data: resolvedSchema, isLoading: isSchemaLoading } = useQuery({
    queryKey: ['booking-field-schema-resolve', booking?.customer_id, booking?.booking_type],
    queryFn: () => resolveBookingFieldSchema(booking?.customer_id, undefined, booking?.booking_type),
    enabled: Boolean(booking?.customer_id && booking?.booking_type),
  });

  const stdFields = resolvedSchema?.standard_fields ?? {};
  const hasSchema = Boolean(booking && resolvedSchema);
  const isVis = (field: string) => hasSchema && (stdFields[field] ?? 'HIDDEN') !== 'HIDDEN';
  const isReq = (field: string) => hasSchema && stdFields[field] === 'REQUIRED';
  const subVis = (parent: string, subPath: string) =>
    isVis(parent) && (stdFields[subPath] ?? 'OPTIONAL') !== 'HIDDEN';
  const subReq = (parent: string, subPath: string, fallbackReq = false) =>
    isVis(parent) && (stdFields[subPath] ?? (fallbackReq ? 'REQUIRED' : 'OPTIONAL')) === 'REQUIRED';

  const routeFallbackReq = isReq('route_info');
  const isCoreAddr = (f: string) => f === 'pickup_address' || f === 'drop_address';
  const pVis = (f: string) => subVis('route_info', `route_info.passengers[].${f}`);
  const pReq = (f: string) => subReq('route_info', `route_info.passengers[].${f}`, isCoreAddr(f) && routeFallbackReq);
  const cVis = (f: string) => subVis('route_info', `route_info.cargo_items[].${f}`);
  const cReq = (f: string) => subReq('route_info', `route_info.cargo_items[].${f}`, isCoreAddr(f) && routeFallbackReq);
  const sVis = (f: string) => subVis('intermediate_stops', `stops[].${f}`);
  const sReq = (f: string) => subReq('intermediate_stops', `stops[].${f}`);

  const updateMutation = useMutation({
    mutationFn: async () => {
      if (resolvedSchema) {
        const customErr = validateCustomFieldValues(resolvedSchema.custom_fields, customValues);
        if (customErr) throw new Error(customErr);
      }

      const payload: Record<string, any> = {
        scheduled_start_time: new Date(scheduledStart).toISOString(),
        scheduled_end_time: new Date(scheduledEnd).toISOString(),
        supervisor_name: supervisorName.trim() || null,
        supervisor_phone: supervisorPhone.trim() || null,
        notes: notes.trim() || null,
      };

      if (booking) {
        if (isVis('duty_start_time') && dutyStart) payload.duty_start_time = new Date(dutyStart).toISOString();
        if (isVis('duty_end_time')) payload.duty_end_time = dutyEnd ? new Date(dutyEnd).toISOString() : null;
        if (isVis('operational_instructions')) payload.operational_instructions = opInstructions.trim() || null;
        if (serviceType === 'CARGO') {
          if (isVis('eway_bill_number')) payload.eway_bill_number = ewayNo.trim() || null;
          if (isVis('eway_bill_valid_until')) payload.eway_bill_valid_until = ewayValid ? new Date(ewayValid).toISOString() : null;
        }
        if (serviceType === 'PASSENGER') {
          if (isVis('escort_required')) payload.escort_required = escortRequired;
          if (isVis('escort_guard_name')) payload.escort_guard_name = escortGuard.trim() || null;
          if (isVis('boarding_pin')) payload.boarding_pin = boardingPin.trim() || null;
        }

        if (isVis('route_info')) {
          const cleanPassengers = passengers
            .filter((p) => Object.values(p).some((val) => val !== '' && val !== undefined && val !== null))
            .map((p) => ({
              ...(pVis('name') ? { name: (p.name || '').trim() } : {}),
              ...(pVis('gender') && p.gender?.trim() ? { gender: p.gender.trim() } : {}),
              ...(pVis('phone') && p.phone?.trim() ? { phone: p.phone.trim() } : {}),
              ...(pVis('email') && p.email?.trim() ? { email: p.email.trim() } : {}),
              ...(pVis('employee_id') && p.employee_id?.trim() ? { employee_id: p.employee_id.trim() } : {}),
              ...(pVis('boarding_pin') && p.boarding_pin?.trim() ? { boarding_pin: p.boarding_pin.trim() } : {}),
              ...(pVis('pickup_address') && p.pickup_address?.trim() ? { pickup_address: p.pickup_address.trim() } : {}),
              ...(pVis('pickup_lat') && optNum(p.pickup_lat) !== undefined ? { pickup_lat: optNum(p.pickup_lat) } : {}),
              ...(pVis('pickup_lng') && optNum(p.pickup_lng) !== undefined ? { pickup_lng: optNum(p.pickup_lng) } : {}),
              ...(pVis('drop_address') && p.drop_address?.trim() ? { drop_address: p.drop_address.trim() } : {}),
              ...(pVis('drop_lat') && optNum(p.drop_lat) !== undefined ? { drop_lat: optNum(p.drop_lat) } : {}),
              ...(pVis('drop_lng') && optNum(p.drop_lng) !== undefined ? { drop_lng: optNum(p.drop_lng) } : {}),
              ...(pVis('actual_pickup_time') && p.actual_pickup_time?.trim() ? { actual_pickup_time: p.actual_pickup_time.trim() } : {}),
              ...(pVis('actual_drop_time') && p.actual_drop_time?.trim() ? { actual_drop_time: p.actual_drop_time.trim() } : {}),
              ...(pVis('start_odometer') && optNum(p.start_odometer) !== undefined ? { start_odometer: optNum(p.start_odometer) } : {}),
              ...(pVis('end_odometer') && optNum(p.end_odometer) !== undefined ? { end_odometer: optNum(p.end_odometer) } : {}),
            }));
          const cleanCargo = cargoItems
            .filter((c) => Object.values(c).some((val) => val !== '' && val !== undefined && val !== null))
            .map((c) => ({
              ...(cVis('material') ? { material: (c.material || '').trim() } : {}),
              ...(cVis('weight_kg') && optNum(c.weight_kg) !== undefined ? { weight_kg: optNum(c.weight_kg) } : {}),
              ...(cVis('quantity') && optNum(c.quantity) !== undefined ? { quantity: optNum(c.quantity) } : {}),
              ...(cVis('notes') && c.notes?.trim() ? { notes: c.notes.trim() } : {}),
              ...(cVis('pickup_address') && c.pickup_address?.trim() ? { pickup_address: c.pickup_address.trim() } : {}),
              ...(cVis('pickup_lat') && optNum(c.pickup_lat) !== undefined ? { pickup_lat: optNum(c.pickup_lat) } : {}),
              ...(cVis('pickup_lng') && optNum(c.pickup_lng) !== undefined ? { pickup_lng: optNum(c.pickup_lng) } : {}),
              ...(cVis('drop_address') && c.drop_address?.trim() ? { drop_address: c.drop_address.trim() } : {}),
              ...(cVis('drop_lat') && optNum(c.drop_lat) !== undefined ? { drop_lat: optNum(c.drop_lat) } : {}),
              ...(cVis('drop_lng') && optNum(c.drop_lng) !== undefined ? { drop_lng: optNum(c.drop_lng) } : {}),
              ...(cVis('actual_pickup_time') && c.actual_pickup_time?.trim() ? { actual_pickup_time: c.actual_pickup_time.trim() } : {}),
              ...(cVis('actual_drop_time') && c.actual_drop_time?.trim() ? { actual_drop_time: c.actual_drop_time.trim() } : {}),
              ...(cVis('start_odometer') && optNum(c.start_odometer) !== undefined ? { start_odometer: optNum(c.start_odometer) } : {}),
              ...(cVis('end_odometer') && optNum(c.end_odometer) !== undefined ? { end_odometer: optNum(c.end_odometer) } : {}),
            }));
          payload.route_info = {
            ...(subVis('route_info', 'route_info.route_code') && routeCode.trim() ? { route_code: routeCode.trim() } : {}),
            ...(subVis('route_info', 'route_info.start_odometer') && optNum(routeStartOdo) !== undefined ? { start_odometer: optNum(routeStartOdo) } : {}),
            ...(subVis('route_info', 'route_info.end_odometer') && optNum(routeEndOdo) !== undefined ? { end_odometer: optNum(routeEndOdo) } : {}),
            ...(serviceType === 'PASSENGER' ? { passengers: cleanPassengers, count: cleanPassengers.length } : { cargo_items: cleanCargo }),
          };
        }

        if (isVis('vehicle_requirements')) {
          payload.vehicle_requirements = {
            ...(subVis('vehicle_requirements', 'vehicle_requirements.vehicle_type') && vReq.vehicle_type ? { vehicle_type: vReq.vehicle_type } : {}),
            ...(subVis('vehicle_requirements', 'vehicle_requirements.min_capacity') && optNum(vReq.min_capacity) !== undefined ? { min_capacity: optNum(vReq.min_capacity) } : {}),
            ...(subVis('vehicle_requirements', 'vehicle_requirements.body_type') && vReq.body_type ? { body_type: vReq.body_type } : {}),
            ...(subVis('vehicle_requirements', 'vehicle_requirements.vehicle_registration_number') && vReq.vehicle_registration_number?.trim()
              ? { vehicle_registration_number: vReq.vehicle_registration_number.trim() }
              : {}),
            ...(subVis('vehicle_requirements', 'vehicle_requirements.vehicle_owner') && vReq.vehicle_owner?.trim()
              ? { vehicle_owner: vReq.vehicle_owner.trim() }
              : {}),
            ...(subVis('vehicle_requirements', 'vehicle_requirements.ac_required') && vReq.ac_required ? { ac_required: true } : {}),
            ...(subVis('vehicle_requirements', 'vehicle_requirements.notes') && vReq.notes?.trim() ? { notes: vReq.notes.trim() } : {}),
          };
        }

        if (isVis('driver_requirements')) {
          payload.driver_requirements = {
            ...(subVis('driver_requirements', 'driver_requirements.license_class') && dReq.license_class ? { license_class: dReq.license_class } : {}),
            ...(subVis('driver_requirements', 'driver_requirements.language') && dReq.language?.trim() ? { language: dReq.language.trim() } : {}),
            ...(subVis('driver_requirements', 'driver_requirements.uniform_required') && dReq.uniform_required ? { uniform_required: true } : {}),
            ...(subVis('driver_requirements', 'driver_requirements.badge_required') && dReq.badge_required ? { badge_required: true } : {}),
            ...(subVis('driver_requirements', 'driver_requirements.notes') && dReq.notes?.trim() ? { notes: dReq.notes.trim() } : {}),
          };
        }

        if (isVis('intermediate_stops')) {
          payload.stops = stops
            .filter((s) => (sVis('address') ? s.address?.trim().length >= 3 : Boolean(s.contact_name?.trim() || s.contact_phone?.trim() || s.employee_id?.trim())))
            .map((s, idx) => ({
              seq: idx + 1,
              ...(sVis('stop_type') ? { stop_type: s.stop_type || 'PICKUP' } : { stop_type: 'PICKUP' }),
              ...(sVis('address') ? { address: s.address.trim() } : {}),
              ...(sVis('contact_name') ? { contact_name: s.contact_name?.trim() || null } : {}),
              ...(sVis('contact_phone') ? { contact_phone: s.contact_phone?.trim() || null } : {}),
              ...(sVis('employee_id') ? { employee_id: s.employee_id?.trim() || null } : {}),
            }));
        }

        if (resolvedSchema && resolvedSchema.custom_fields.length > 0) {
          payload.custom_fields = customValues;
        }
      }

      return apiClient<Duty>(`/api/v1/duties/${duty.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      queryClient.invalidateQueries({ queryKey: ['dispatch-board'] });
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      toast.success('Duty updated');
      onUpdated?.(updated);
      onClose();
    },
    onError: (err: Error) => setFormError(err.message),
  });

  return (
    <FormModal
      onClose={onClose}
      size="wide"
      title={`Edit Duty ${duty.duty_number}`}
      subtitle={
        booking
          ? `Booking ${booking.booking_number}${booking.customer_name ? ` · ${booking.customer_name}` : ''} — fill optional & editable fields`
          : 'Update duty schedule, supervisor details, and notes'
      }
      error={formError}
      onSubmit={(e) => {
        e.preventDefault();
        setFormError('');
        updateMutation.mutate();
      }}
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
            disabled={updateMutation.isPending || isSchemaLoading}
            className="rounded-xl bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-500 transition disabled:opacity-50"
          >
            {updateMutation.isPending ? 'Saving...' : 'Save Duty Changes'}
          </button>
        </>
      }
    >
      {/* Duty Schedule & Supervisor */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
        <div className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          Duty Schedule, Supervisor &amp; Notes
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Scheduled Start *</label>
            <input type="datetime-local" required value={scheduledStart} onChange={(e) => setScheduledStart(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Scheduled End *</label>
            <input type="datetime-local" required value={scheduledEnd} onChange={(e) => setScheduledEnd(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Supervisor Name</label>
            <input type="text" placeholder="Optional supervisor name" value={supervisorName} onChange={(e) => setSupervisorName(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Supervisor Phone</label>
            <input type="text" placeholder="+91..." value={supervisorPhone} onChange={(e) => setSupervisorPhone(e.target.value)} className={inputCls} />
          </div>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">Duty Notes</label>
          <textarea rows={2} placeholder="Reporting instructions or shift remarks..." value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} />
        </div>
      </div>

      {isSchemaLoading && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-4 text-center text-xs text-slate-400">
          Loading optional and configured service fields…
        </div>
      )}

      {hasSchema && (
        <>
          {/* Schedule, Safety & Compliance */}
          {(isVis('duty_start_time') ||
            isVis('duty_end_time') ||
            isVis('escort_guard_name') ||
            isVis('boarding_pin') ||
            (serviceType === 'PASSENGER' && isVis('escort_required')) ||
            (serviceType === 'CARGO' && (isVis('eway_bill_number') || isVis('eway_bill_valid_until'))) ||
            isVis('operational_instructions')) && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Booking Schedule, Compliance &amp; Instructions
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {isVis('duty_start_time') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1">
                      <FieldLabel label="Duty Start Time" required={isReq('duty_start_time')} />
                    </label>
                    <input type="datetime-local" required={isReq('duty_start_time')} value={dutyStart} onChange={(e) => setDutyStart(e.target.value)} className={inputCls} />
                  </div>
                )}
                {isVis('duty_end_time') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1">
                      <FieldLabel label="Duty End Time" required={isReq('duty_end_time')} />
                    </label>
                    <input type="datetime-local" required={isReq('duty_end_time')} value={dutyEnd} onChange={(e) => setDutyEnd(e.target.value)} className={inputCls} />
                  </div>
                )}
                {serviceType === 'PASSENGER' && isVis('escort_guard_name') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1">
                      <FieldLabel label="Escort Guard Name" required={isReq('escort_guard_name')} />
                    </label>
                    <input type="text" required={isReq('escort_guard_name')} value={escortGuard} onChange={(e) => setEscortGuard(e.target.value)} className={inputCls} />
                  </div>
                )}
                {serviceType === 'PASSENGER' && isVis('boarding_pin') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1">
                      <FieldLabel label="Boarding PIN" required={isReq('boarding_pin')} />
                    </label>
                    <input type="text" maxLength={8} required={isReq('boarding_pin')} value={boardingPin} onChange={(e) => setBoardingPin(e.target.value)} className={`${inputCls} font-mono`} />
                  </div>
                )}
                {serviceType === 'CARGO' && isVis('eway_bill_number') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1">
                      <FieldLabel label="GST e-Way Bill Number" required={isReq('eway_bill_number')} />
                    </label>
                    <input type="text" maxLength={32} required={isReq('eway_bill_number')} value={ewayNo} onChange={(e) => setEwayNo(e.target.value)} className={`${inputCls} font-mono`} />
                  </div>
                )}
                {serviceType === 'CARGO' && isVis('eway_bill_valid_until') && (
                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1">
                      <FieldLabel label="e-Way Bill Valid Until" required={isReq('eway_bill_valid_until')} />
                    </label>
                    <input type="datetime-local" required={isReq('eway_bill_valid_until')} value={ewayValid} onChange={(e) => setEwayValid(e.target.value)} className={inputCls} />
                  </div>
                )}
              </div>
              {serviceType === 'PASSENGER' && isVis('escort_required') && (
                <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                  <input type="checkbox" checked={escortRequired} onChange={(e) => setEscortRequired(e.target.checked)} className="rounded border-slate-700" />
                  <Shield className="h-3.5 w-3.5 text-rose-400" />
                  <span>Escort Guard Required</span>
                </label>
              )}
              {isVis('operational_instructions') && (
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">
                    <FieldLabel label="Operational Instructions" required={isReq('operational_instructions')} />
                  </label>
                  <textarea rows={2} required={isReq('operational_instructions')} value={opInstructions} onChange={(e) => setOpInstructions(e.target.value)} className={inputCls} />
                </div>
              )}
            </div>
          )}

          {/* Route, Passengers / Cargo */}
          {isVis('route_info') && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Route &amp; {serviceType === 'PASSENGER' ? 'Passengers' : 'Cargo Items'}
                </span>
                {serviceType === 'PASSENGER' ? (
                  <button
                    type="button"
                    onClick={() => setPassengers([...passengers, { name: '', gender: '', phone: '', email: '', employee_id: '', boarding_pin: '', pickup_address: '', drop_address: '' }])}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-xs font-semibold text-indigo-300 hover:bg-indigo-500/20"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add Passenger
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setCargoItems([...cargoItems, { material: '', weight_kg: '', quantity: '', notes: '', pickup_address: '', drop_address: '' }])}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-semibold text-amber-300 hover:bg-amber-500/20"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add Cargo Item
                  </button>
                )}
              </div>

              {(subVis('route_info', 'route_info.route_code') ||
                subVis('route_info', 'route_info.start_odometer') ||
                subVis('route_info', 'route_info.end_odometer')) && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {subVis('route_info', 'route_info.route_code') && (
                    <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1">
                        <FieldLabel label="Route Code" required={subReq('route_info', 'route_info.route_code')} />
                      </label>
                      <input type="text" required={subReq('route_info', 'route_info.route_code')} value={routeCode} onChange={(e) => setRouteCode(e.target.value)} className={`${inputCls} font-mono`} />
                    </div>
                  )}
                  {subVis('route_info', 'route_info.start_odometer') && (
                    <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1">
                        <FieldLabel label="Duty Start Odometer (km)" required={subReq('route_info', 'route_info.start_odometer')} />
                      </label>
                      <input type="number" step="any" min={0} required={subReq('route_info', 'route_info.start_odometer')} value={routeStartOdo} onChange={(e) => setRouteStartOdo(e.target.value)} className={`${inputCls} font-mono`} />
                    </div>
                  )}
                  {subVis('route_info', 'route_info.end_odometer') && (
                    <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1">
                        <FieldLabel label="Duty End Odometer (km)" required={subReq('route_info', 'route_info.end_odometer')} />
                      </label>
                      <input type="number" step="any" min={0} required={subReq('route_info', 'route_info.end_odometer')} value={routeEndOdo} onChange={(e) => setRouteEndOdo(e.target.value)} className={`${inputCls} font-mono`} />
                    </div>
                  )}
                </div>
              )}

              {serviceType === 'PASSENGER' ? (
                <div className="space-y-2.5">
                  {passengers.map((p, idx) => (
                    <div key={idx} className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-3 space-y-2">
                      <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <span className="font-mono">Passenger #{idx + 1}</span>
                        {passengers.length > 1 && (
                          <button type="button" onClick={() => setPassengers(passengers.filter((_, i) => i !== idx))} className="text-rose-400 hover:text-rose-300">
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
                        {pVis('name') && <input type="text" required={pReq('name')} placeholder="Passenger name" value={p.name ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)))} className={`md:col-span-3 ${subInputCls}`} />}
                        {pVis('gender') && (
                          <SearchableSelect required={pReq('gender')} value={p.gender ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, gender: e.target.value } : r)))} className={`md:col-span-2 ${subInputCls}`}>
                            <option value="">Gender</option>
                            <option value="FEMALE">Female</option>
                            <option value="MALE">Male</option>
                            <option value="OTHER">Other</option>
                          </SearchableSelect>
                        )}
                        {pVis('phone') && <input type="text" required={pReq('phone')} placeholder="Phone (+91...)" value={p.phone ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, phone: e.target.value } : r)))} className={`md:col-span-3 ${subInputCls}`} />}
                        {pVis('email') && <input type="email" required={pReq('email')} placeholder="Email" value={p.email ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, email: e.target.value } : r)))} className={`md:col-span-2 ${subInputCls}`} />}
                        {pVis('employee_id') && <input type="text" required={pReq('employee_id')} placeholder="Employee ID" value={p.employee_id ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, employee_id: e.target.value } : r)))} className={`md:col-span-2 ${subInputCls}`} />}
                        {pVis('boarding_pin') && <input type="text" maxLength={8} required={pReq('boarding_pin')} placeholder="PIN" value={p.boarding_pin ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, boarding_pin: e.target.value } : r)))} className={`md:col-span-2 font-mono ${subInputCls}`} />}
                        {pVis('pickup_address') && <input type="text" required={idx === 0 && pReq('pickup_address')} placeholder="Pickup address" value={p.pickup_address ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, pickup_address: e.target.value } : r)))} className={`md:col-span-5 ${subInputCls}`} />}
                        {pVis('drop_address') && <input type="text" required={idx === 0 && pReq('drop_address')} placeholder="Drop address" value={p.drop_address ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, drop_address: e.target.value } : r)))} className={`md:col-span-5 ${subInputCls}`} />}
                      </div>
                      {(['pickup_lat', 'pickup_lng', 'drop_lat', 'drop_lng', 'start_odometer', 'end_odometer', 'actual_pickup_time', 'actual_drop_time'] as const).some(pVis) && (
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 pt-1">
                          {pVis('pickup_lat') && <input type="number" step="any" required={pReq('pickup_lat')} placeholder="Pickup lat" value={p.pickup_lat ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, pickup_lat: e.target.value } : r)))} className={subInputCls} />}
                          {pVis('pickup_lng') && <input type="number" step="any" required={pReq('pickup_lng')} placeholder="Pickup lng" value={p.pickup_lng ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, pickup_lng: e.target.value } : r)))} className={subInputCls} />}
                          {pVis('drop_lat') && <input type="number" step="any" required={pReq('drop_lat')} placeholder="Drop lat" value={p.drop_lat ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, drop_lat: e.target.value } : r)))} className={subInputCls} />}
                          {pVis('drop_lng') && <input type="number" step="any" required={pReq('drop_lng')} placeholder="Drop lng" value={p.drop_lng ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, drop_lng: e.target.value } : r)))} className={subInputCls} />}
                          {pVis('start_odometer') && <input type="number" step="any" min={0} required={pReq('start_odometer')} placeholder="Boarding odometer" value={p.start_odometer ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, start_odometer: e.target.value } : r)))} className={subInputCls} />}
                          {pVis('end_odometer') && <input type="number" step="any" min={0} required={pReq('end_odometer')} placeholder="Drop odometer" value={p.end_odometer ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, end_odometer: e.target.value } : r)))} className={subInputCls} />}
                          {pVis('actual_pickup_time') && <input type="datetime-local" required={pReq('actual_pickup_time')} title="Actual pickup time" value={p.actual_pickup_time ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, actual_pickup_time: e.target.value } : r)))} className={subInputCls} />}
                          {pVis('actual_drop_time') && <input type="datetime-local" required={pReq('actual_drop_time')} title="Actual drop time" value={p.actual_drop_time ?? ''} onChange={(e) => setPassengers(passengers.map((r, i) => (i === idx ? { ...r, actual_drop_time: e.target.value } : r)))} className={subInputCls} />}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {cargoItems.map((c, idx) => (
                    <div key={idx} className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-3 space-y-2">
                      <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <span className="font-mono">Cargo Item #{idx + 1}</span>
                        {cargoItems.length > 1 && (
                          <button type="button" onClick={() => setCargoItems(cargoItems.filter((_, i) => i !== idx))} className="text-rose-400 hover:text-rose-300">
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
                        {cVis('material') && <input type="text" required={cReq('material')} placeholder="Material / Description" value={c.material ?? ''} onChange={(e) => setCargoItems(cargoItems.map((r, i) => (i === idx ? { ...r, material: e.target.value } : r)))} className={`md:col-span-4 ${subInputCls}`} />}
                        {cVis('weight_kg') && <input type="number" step="any" required={cReq('weight_kg')} placeholder="Weight (kg)" value={c.weight_kg ?? ''} onChange={(e) => setCargoItems(cargoItems.map((r, i) => (i === idx ? { ...r, weight_kg: e.target.value } : r)))} className={`md:col-span-2 ${subInputCls}`} />}
                        {cVis('quantity') && <input type="number" required={cReq('quantity')} placeholder="Qty / Pkgs" value={c.quantity ?? ''} onChange={(e) => setCargoItems(cargoItems.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r)))} className={`md:col-span-2 ${subInputCls}`} />}
                        {cVis('notes') && <input type="text" required={cReq('notes')} placeholder="Handling notes" value={c.notes ?? ''} onChange={(e) => setCargoItems(cargoItems.map((r, i) => (i === idx ? { ...r, notes: e.target.value } : r)))} className={`md:col-span-4 ${subInputCls}`} />}
                        {cVis('pickup_address') && <input type="text" required={idx === 0 && cReq('pickup_address')} placeholder="Pickup address" value={c.pickup_address ?? ''} onChange={(e) => setCargoItems(cargoItems.map((r, i) => (i === idx ? { ...r, pickup_address: e.target.value } : r)))} className={`md:col-span-6 ${subInputCls}`} />}
                        {cVis('drop_address') && <input type="text" required={idx === 0 && cReq('drop_address')} placeholder="Drop address" value={c.drop_address ?? ''} onChange={(e) => setCargoItems(cargoItems.map((r, i) => (i === idx ? { ...r, drop_address: e.target.value } : r)))} className={`md:col-span-6 ${subInputCls}`} />}
                      </div>
                      {(['pickup_lat', 'pickup_lng', 'drop_lat', 'drop_lng', 'start_odometer', 'end_odometer', 'actual_pickup_time', 'actual_drop_time'] as const).some(cVis) && (
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 pt-1">
                          {cVis('pickup_lat') && <input type="number" step="any" required={cReq('pickup_lat')} placeholder="Pickup lat" value={c.pickup_lat ?? ''} onChange={(e) => setCargoItems(cargoItems.map((r, i) => (i === idx ? { ...r, pickup_lat: e.target.value } : r)))} className={subInputCls} />}
                          {cVis('pickup_lng') && <input type="number" step="any" required={cReq('pickup_lng')} placeholder="Pickup lng" value={c.pickup_lng ?? ''} onChange={(e) => setCargoItems(cargoItems.map((r, i) => (i === idx ? { ...r, pickup_lng: e.target.value } : r)))} className={subInputCls} />}
                          {cVis('drop_lat') && <input type="number" step="any" required={cReq('drop_lat')} placeholder="Drop lat" value={c.drop_lat ?? ''} onChange={(e) => setCargoItems(cargoItems.map((r, i) => (i === idx ? { ...r, drop_lat: e.target.value } : r)))} className={subInputCls} />}
                          {cVis('drop_lng') && <input type="number" step="any" required={cReq('drop_lng')} placeholder="Drop lng" value={c.drop_lng ?? ''} onChange={(e) => setCargoItems(cargoItems.map((r, i) => (i === idx ? { ...r, drop_lng: e.target.value } : r)))} className={subInputCls} />}
                          {cVis('start_odometer') && <input type="number" step="any" min={0} required={cReq('start_odometer')} placeholder="Pickup odometer" value={c.start_odometer ?? ''} onChange={(e) => setCargoItems(cargoItems.map((r, i) => (i === idx ? { ...r, start_odometer: e.target.value } : r)))} className={subInputCls} />}
                          {cVis('end_odometer') && <input type="number" step="any" min={0} required={cReq('end_odometer')} placeholder="Delivery odometer" value={c.end_odometer ?? ''} onChange={(e) => setCargoItems(cargoItems.map((r, i) => (i === idx ? { ...r, end_odometer: e.target.value } : r)))} className={subInputCls} />}
                          {cVis('actual_pickup_time') && <input type="datetime-local" required={cReq('actual_pickup_time')} title="Actual pickup time" value={c.actual_pickup_time ?? ''} onChange={(e) => setCargoItems(cargoItems.map((r, i) => (i === idx ? { ...r, actual_pickup_time: e.target.value } : r)))} className={subInputCls} />}
                          {cVis('actual_drop_time') && <input type="datetime-local" required={cReq('actual_drop_time')} title="Actual drop time" value={c.actual_drop_time ?? ''} onChange={(e) => setCargoItems(cargoItems.map((r, i) => (i === idx ? { ...r, actual_drop_time: e.target.value } : r)))} className={subInputCls} />}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Vehicle & Driver Requirements */}
          {(isVis('vehicle_requirements') || isVis('driver_requirements')) && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              {isVis('vehicle_requirements') && (
                <div className="space-y-2.5">
                  <div className="font-semibold text-slate-300">Vehicle Requirements</div>
                  <div className="grid grid-cols-2 gap-2">
                    {subVis('vehicle_requirements', 'vehicle_requirements.vehicle_type') && (
                      <SearchableSelect
                        required={subReq('vehicle_requirements', 'vehicle_requirements.vehicle_type')}
                        value={vReq.vehicle_type ?? ''}
                        onChange={(e) => setVReq({ ...vReq, vehicle_type: e.target.value })}
                        className={subInputCls}
                      >
                        <option value="">Any Vehicle Type</option>
                        <option value="SEDAN">Sedan</option>
                        <option value="SUV">SUV</option>
                        <option value="TEMPO_TRAVELLER">Tempo Traveller</option>
                        <option value="MINI_BUS">Mini-Bus</option>
                        <option value="BUS">Bus</option>
                        <option value="TRUCK">Truck</option>
                      </SearchableSelect>
                    )}
                    {subVis('vehicle_requirements', 'vehicle_requirements.min_capacity') && (
                      <input
                        type="number"
                        min={1}
                        required={subReq('vehicle_requirements', 'vehicle_requirements.min_capacity')}
                        placeholder="Min Capacity"
                        value={vReq.min_capacity ?? ''}
                        onChange={(e) => setVReq({ ...vReq, min_capacity: e.target.value })}
                        className={subInputCls}
                      />
                    )}
                    {subVis('vehicle_requirements', 'vehicle_requirements.body_type') && (
                      <SearchableSelect
                        required={subReq('vehicle_requirements', 'vehicle_requirements.body_type')}
                        value={vReq.body_type ?? ''}
                        onChange={(e) => setVReq({ ...vReq, body_type: e.target.value })}
                        className={subInputCls}
                      >
                        <option value="">Any Body Type</option>
                        <option value="CLOSED">Closed</option>
                        <option value="OPEN">Open</option>
                        <option value="REFRIGERATED">Refrigerated</option>
                        <option value="FLATBED">Flatbed</option>
                      </SearchableSelect>
                    )}
                    {subVis('vehicle_requirements', 'vehicle_requirements.ac_required') && (
                      <label className="flex items-center gap-2 text-slate-300">
                        <input type="checkbox" checked={Boolean(vReq.ac_required)} onChange={(e) => setVReq({ ...vReq, ac_required: e.target.checked })} />
                        AC Required
                      </label>
                    )}
                    {subVis('vehicle_requirements', 'vehicle_requirements.vehicle_registration_number') && (
                      <SearchableSelect
                        aria-label="Vehicle Registration Number"
                        required={subReq('vehicle_requirements', 'vehicle_requirements.vehicle_registration_number')}
                        value={vReq.vehicle_registration_number ?? ''}
                        onChange={(e) => {
                          const reg = e.target.value;
                          const matched = vehicles.find((v) => v.registration_number === reg);
                          setVReq({
                            ...vReq,
                            vehicle_registration_number: reg,
                            ...(matched && subVis('vehicle_requirements', 'vehicle_requirements.vehicle_owner')
                              ? { vehicle_owner: matched.vendor_name || matched.ownership_type }
                              : {}),
                          });
                        }}
                        className={`${subInputCls} font-mono`}
                      >
                        <option value="">Any Vehicle Reg. Number</option>
                        {vReq.vehicle_registration_number &&
                          !vehicles.some((v) => v.registration_number === vReq.vehicle_registration_number) && (
                            <option value={vReq.vehicle_registration_number}>{vReq.vehicle_registration_number}</option>
                          )}
                        {vehicles
                          .filter((v) => v.status !== 'DECOMMISSIONED')
                          .map((v) => (
                            <option key={v.id} value={v.registration_number}>
                              {v.registration_number} — {v.custom_vehicle_type || v.vehicle_type}
                              {v.vendor_name ? ` (${v.vendor_name})` : ` (${v.ownership_type})`}
                            </option>
                          ))}
                      </SearchableSelect>
                    )}
                    {subVis('vehicle_requirements', 'vehicle_requirements.vehicle_owner') && (
                      <input
                        type="text"
                        required={subReq('vehicle_requirements', 'vehicle_requirements.vehicle_owner')}
                        placeholder="Vehicle Owner"
                        value={vReq.vehicle_owner ?? ''}
                        onChange={(e) => setVReq({ ...vReq, vehicle_owner: e.target.value })}
                        className={subInputCls}
                      />
                    )}
                  </div>
                  {subVis('vehicle_requirements', 'vehicle_requirements.notes') && (
                    <input
                      type="text"
                      required={subReq('vehicle_requirements', 'vehicle_requirements.notes')}
                      placeholder="Vehicle special notes..."
                      value={vReq.notes ?? ''}
                      onChange={(e) => setVReq({ ...vReq, notes: e.target.value })}
                      className={`w-full ${subInputCls}`}
                    />
                  )}
                </div>
              )}

              {isVis('driver_requirements') && (
                <div className="space-y-2.5">
                  <div className="font-semibold text-slate-300">Driver Requirements</div>
                  <div className="grid grid-cols-2 gap-2">
                    {subVis('driver_requirements', 'driver_requirements.license_class') && (
                      <SearchableSelect
                        required={subReq('driver_requirements', 'driver_requirements.license_class')}
                        value={dReq.license_class ?? ''}
                        onChange={(e) => setDReq({ ...dReq, license_class: e.target.value })}
                        className={subInputCls}
                      >
                        <option value="">Any License Class</option>
                        <option value="LMV">LMV</option>
                        <option value="HMV">HMV</option>
                        <option value="HPMV">HPMV</option>
                        <option value="TRANSPORT">Transport</option>
                      </SearchableSelect>
                    )}
                    {subVis('driver_requirements', 'driver_requirements.language') && (
                      <input
                        type="text"
                        required={subReq('driver_requirements', 'driver_requirements.language')}
                        placeholder="Language"
                        value={dReq.language ?? ''}
                        onChange={(e) => setDReq({ ...dReq, language: e.target.value })}
                        className={subInputCls}
                      />
                    )}
                    {subVis('driver_requirements', 'driver_requirements.uniform_required') && (
                      <label className="flex items-center gap-2 text-slate-300">
                        <input type="checkbox" checked={Boolean(dReq.uniform_required)} onChange={(e) => setDReq({ ...dReq, uniform_required: e.target.checked })} />
                        Uniform Required
                      </label>
                    )}
                    {subVis('driver_requirements', 'driver_requirements.badge_required') && (
                      <label className="flex items-center gap-2 text-slate-300">
                        <input type="checkbox" checked={Boolean(dReq.badge_required)} onChange={(e) => setDReq({ ...dReq, badge_required: e.target.checked })} />
                        Badge Required
                      </label>
                    )}
                  </div>
                  {subVis('driver_requirements', 'driver_requirements.notes') && (
                    <input
                      type="text"
                      required={subReq('driver_requirements', 'driver_requirements.notes')}
                      placeholder="Driver special notes..."
                      value={dReq.notes ?? ''}
                      onChange={(e) => setDReq({ ...dReq, notes: e.target.value })}
                      className={`w-full ${subInputCls}`}
                    />
                  )}
                </div>
              )}
            </div>
          )}

          {/* Intermediate Stops */}
          {isVis('intermediate_stops') && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold uppercase tracking-wider text-slate-300">
                  Multi-Stop Waypoints ({stops.length})
                </span>
                <button
                  type="button"
                  onClick={() => setStops([...stops, { seq: stops.length + 1, stop_type: 'PICKUP', address: '', contact_name: '', contact_phone: '', employee_id: '' }])}
                  className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 font-semibold text-cyan-300 hover:bg-cyan-500/20"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Stop
                </button>
              </div>
              {stops.map((st, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                  <span className="col-span-1 font-mono text-slate-400">#{idx + 1}</span>
                  {sVis('stop_type') && (
                    <SearchableSelect required={sReq('stop_type')} value={st.stop_type} onChange={(e) => setStops(stops.map((r, i) => (i === idx ? { ...r, stop_type: e.target.value as 'PICKUP' | 'DROP' } : r)))} className={`col-span-2 ${subInputCls}`}>
                      <option value="PICKUP">PICKUP</option>
                      <option value="DROP">DROP</option>
                    </SearchableSelect>
                  )}
                  {sVis('address') && (
                    <input type="text" required={sReq('address')} placeholder="Stop Address *" value={st.address} onChange={(e) => setStops(stops.map((r, i) => (i === idx ? { ...r, address: e.target.value } : r)))} className={`col-span-3 ${subInputCls}`} />
                  )}
                  {sVis('contact_name') && (
                    <input type="text" required={sReq('contact_name')} placeholder="Contact Name" value={st.contact_name ?? ''} onChange={(e) => setStops(stops.map((r, i) => (i === idx ? { ...r, contact_name: e.target.value } : r)))} className={`col-span-2 ${subInputCls}`} />
                  )}
                  {sVis('contact_phone') && (
                    <input type="text" required={sReq('contact_phone')} placeholder="Phone" value={st.contact_phone ?? ''} onChange={(e) => setStops(stops.map((r, i) => (i === idx ? { ...r, contact_phone: e.target.value } : r)))} className={`col-span-2 ${subInputCls}`} />
                  )}
                  {sVis('employee_id') && (
                    <input type="text" required={sReq('employee_id')} placeholder="Emp ID" value={st.employee_id ?? ''} onChange={(e) => setStops(stops.map((r, i) => (i === idx ? { ...r, employee_id: e.target.value } : r)))} className={`col-span-1 ${subInputCls}`} />
                  )}
                  <button type="button" onClick={() => setStops(stops.filter((_, i) => i !== idx))} className="col-span-1 flex justify-center text-rose-400 hover:text-rose-300">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Custom Booking Fields (Optional + Required + Calculated preview) */}
          <BookingCustomFieldsSection
            schema={resolvedSchema}
            values={customValues}
            onChange={setCustomValues}
            requiredOnly={false}
            bookingContext={{
              duty_start_time: dutyStart,
              duty_end_time: dutyEnd,
              route_info: { route_code: routeCode, start_odometer: routeStartOdo, end_odometer: routeEndOdo, passengers, cargo_items: cargoItems },
              vehicle_requirements: vReq,
              driver_requirements: dReq,
            }}
          />
        </>
      )}

      {!booking && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300">
          <AlertCircle className="h-4 w-4 shrink-0" />
          Linked booking details were not loaded; only duty schedule and notes can be edited.
        </div>
      )}
    </FormModal>
  );
}
