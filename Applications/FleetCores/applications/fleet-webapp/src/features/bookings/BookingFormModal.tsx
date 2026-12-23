import type { Dispatch, SetStateAction } from 'react';
import type { UseMutationResult } from '@tanstack/react-query';
import { CalendarClock, ChevronDown, ChevronUp, Plus, Shield, Trash2 } from 'lucide-react';
import { BookingCustomFieldsSection } from '../../components/BookingCustomFieldsSection';
import { FormModal } from '../../components/FormModal';
import { SearchableSelect } from '../../components/SearchableSelect';
import type { ServiceConfig } from '../../lib/serviceConfig';
import {
  validateCustomFieldValues,
  type ResolvedBookingFieldSchema,
} from '../booking-field-schemas/api';
import type { BookingRateCardOption } from './bookingHelpers';
import type {
  Booking,
  BookingCargoItem,
  BookingCreate,
  BookingPassengerEntry,
  BookingStop,
  BookingType,
  Customer,
  Driver,
  OrganisationService,
  Vehicle,
} from '../../types';

export interface RosterFieldsState {
  route_code: string;
  route_name: string;
  shift_label: string;
  shift_time: string;
  weekdays: number[];
  default_driver_id: string;
  default_vehicle_id: string;
}

export interface BookingFormModalProps {
  isRequestModalOpen: boolean;
  isCreateSetupOpen: boolean;
  isCreateMode: boolean;
  amendingBooking: Booking | null;
  closeCreationFlow: () => void;
  requestForm: BookingCreate;
  setRequestForm: Dispatch<SetStateAction<BookingCreate>>;
  requestCustomValues: Record<string, string>;
  setRequestCustomValues: Dispatch<SetStateAction<Record<string, string>>>;
  formError: string;
  setFormError: Dispatch<SetStateAction<string>>;
  createRequestMutation: UseMutationResult<unknown, Error, BookingCreate>;
  customers?: Customer[];
  orgServices: OrganisationService[];
  rosterDrivers: Driver[];
  rosterVehicles: Vehicle[];
  serviceConfig: ServiceConfig;
  canCreateRosters: boolean;
  isRecurringRoster: boolean;
  setIsRecurringRoster: Dispatch<SetStateAction<boolean>>;
  rosterFields: RosterFieldsState;
  setRosterFields: Dispatch<SetStateAction<RosterFieldsState>>;
  hasServiceSelection: boolean;
  isRateCardsLoading: boolean;
  isSchemaLoading: boolean;
  selectableRateCardVersions: BookingRateCardOption[];
  resolvedRequestSchema?: ResolvedBookingFieldSchema;
  passengers: BookingPassengerEntry[];
  cargoItems: BookingCargoItem[];
  formStops: BookingStop[];
  updatePassengers: (next: BookingPassengerEntry[]) => void;
  updatePassenger: (index: number, changes: Partial<BookingPassengerEntry>) => void;
  updateCargoItems: (next: BookingCargoItem[]) => void;
  updateStops: (next: BookingStop[]) => void;
  nightShiftAuto: boolean;
  escortChecked: boolean;
  showRequirements: boolean;
  setShowRequirements: Dispatch<SetStateAction<boolean>>;
  showStops: boolean;
  setShowStops: Dispatch<SetStateAction<boolean>>;
  effectiveShowRequirements: boolean;
  effectiveShowStops: boolean;
  hasVisibleRouteSection: boolean;
  hasVisiblePaxFields: boolean;
  hasVisibleCargoFields: boolean;
  hasVisibleVehicleSubFields: boolean;
  hasVisibleDriverSubFields: boolean;
  hasVisibleStopsSubFields: boolean;
  isStandardFieldVisible: (field: string) => boolean;
  isStandardFieldRequired: (field: string) => boolean;
  isSubFieldVisible: (parentField: string, subPath: string, fallbackRequired?: boolean) => boolean;
  isSubFieldRequired: (parentField: string, subPath: string, fallbackRequired?: boolean) => boolean;
  pVis: (f: string) => boolean;
  pReq: (f: string, fallback?: boolean) => boolean;
  cVis: (f: string) => boolean;
  cReq: (f: string, fallback?: boolean) => boolean;
  sVis: (f: string) => boolean;
  sReq: (f: string) => boolean;
}

export function BookingFormModal({
  isRequestModalOpen,
  isCreateSetupOpen,
  isCreateMode,
  amendingBooking,
  closeCreationFlow,
  requestForm,
  setRequestForm,
  requestCustomValues,
  setRequestCustomValues,
  formError,
  setFormError,
  createRequestMutation,
  customers,
  orgServices,
  rosterDrivers,
  rosterVehicles,
  serviceConfig,
  canCreateRosters,
  isRecurringRoster,
  setIsRecurringRoster,
  rosterFields,
  setRosterFields,
  hasServiceSelection,
  isRateCardsLoading,
  isSchemaLoading,
  selectableRateCardVersions,
  resolvedRequestSchema,
  passengers,
  cargoItems,
  formStops,
  updatePassengers,
  updatePassenger,
  updateCargoItems,
  updateStops,
  nightShiftAuto,
  escortChecked,
  showRequirements,
  setShowRequirements,
  showStops,
  setShowStops,
  effectiveShowRequirements,
  effectiveShowStops,
  hasVisibleRouteSection,
  hasVisiblePaxFields,
  hasVisibleCargoFields,
  hasVisibleVehicleSubFields,
  hasVisibleDriverSubFields,
  hasVisibleStopsSubFields,
  isStandardFieldVisible,
  isStandardFieldRequired,
  isSubFieldVisible,
  isSubFieldRequired,
  pVis,
  pReq,
  cVis,
  cReq,
  sVis,
  sReq,
}: BookingFormModalProps) {
  return (
      <FormModal
        isOpen={isRequestModalOpen && !isCreateSetupOpen}
        onClose={closeCreationFlow}
        size="wide"
        title={amendingBooking ? 'Create Booking Amendment' : 'Create Booking'}
        subtitle={
          amendingBooking
            ? `Edit the new revision of ${amendingBooking.booking_number}. The original remains unchanged until this draft is confirmed.`
            : 'Select client, service, and journey details.'
        }
        error={formError}
        onSubmit={(e) => {
          e.preventDefault();
          if (resolvedRequestSchema?.custom_fields?.length) {
            const err = validateCustomFieldValues(
              resolvedRequestSchema.custom_fields,
              requestCustomValues
            );
            if (err) {
              setFormError(err);
              return;
            }
          }
          createRequestMutation.mutate(requestForm);
        }}
        footer={
          <>
            <button
              type="button"
              onClick={closeCreationFlow}
              className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={createRequestMutation.isPending || !hasServiceSelection}
              className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-600 transition disabled:opacity-50"
            >
              {createRequestMutation.isPending ? 'Creating...' : isRecurringRoster ? 'Create Recurring Roster' : amendingBooking ? 'Create Amendment Draft' : 'Create Booking'}
            </button>
          </>
        }
      >
              {/* Customer & Service */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">Customer Zolexora ID *</label>
                  <SearchableSelect
                    required
                    value={requestForm.customer_id}
                    onChange={(e) => {
                      setRequestForm({ ...requestForm, customer_id: e.target.value, booking_type: '', rate_card_version_id: undefined });
                      setRequestCustomValues({});
                    }}
                    className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
                  >
                    <option value="">Select a customer...</option>
                    {customers?.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.zolexora_id || c.client_code || c.id} — {c.name}{c.gstin ? ` (${c.gstin})` : ''}
                      </option>
                    ))}
                  </SearchableSelect>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-medium text-slate-400">Booking Type (Our Services) *</label>
                    {requestForm.booking_type && (
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-silver-300">
                        {requestForm.service_type}
                      </span>
                    )}
                  </div>
                  <SearchableSelect
                    required
                    value={requestForm.booking_type}
                    onChange={(e) => {
                      const code = e.target.value;
                      const match = orgServices.find((s) => s.code === code);
                      setRequestForm({
                        ...requestForm,
                        booking_type: code as BookingType,
                        service_type: match ? match.service_category : requestForm.service_type,
                        rate_card_version_id: undefined,
                      });
                      setRequestCustomValues({});
                    }}
                    className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
                  >
                    {orgServices.length === 0 ? (
                      <option value="">No services added yet</option>
                    ) : (
                      <>
                        <option value="">Select a service...</option>
                        {orgServices
                          .filter((s) =>
                            (serviceConfig.passenger && s.service_category === 'PASSENGER') ||
                            (serviceConfig.cargo && s.service_category === 'CARGO')
                          )
                          .map((s) => (
                            <option key={s.id} value={s.code}>
                              {s.name}
                            </option>
                          ))}
                      </>
                    )}
                  </SearchableSelect>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">Rate-card version (optional)</label>
                  <SearchableSelect
                    value={requestForm.rate_card_version_id ?? ''}
                    disabled={!requestForm.customer_id || !requestForm.booking_type || isRateCardsLoading}
                    onChange={(e) => setRequestForm({
                      ...requestForm,
                      rate_card_version_id: e.target.value || undefined,
                    })}
                    className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <option value="">
                      {isRateCardsLoading ? 'Loading rate cards...' : 'Auto-select active rate card on confirm (optional)'}
                    </option>
                    {selectableRateCardVersions.map((version) => (
                      <option key={version.id} value={version.id}>
                        {version.cardName} · v{version.version_number} · {version.currency}
                      </option>
                    ))}
                  </SearchableSelect>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {requestForm.customer_id && requestForm.booking_type && !isRateCardsLoading && selectableRateCardVersions.length === 0
                      ? 'No active paired rate-card version is available for this client and service.'
                      : 'Optional: auto-resolved from client and service when confirmed if left blank.'}
                  </p>
                </div>
              </div>

              {!hasServiceSelection && (
                <div className="rounded-xl border border-dashed border-slate-700 bg-slate-950/60 px-4 py-6 text-center text-xs text-slate-400">
                  Select a <span className="font-semibold text-white">Customer / Client</span> and{' '}
                  <span className="font-semibold text-white">Service</span> above to load the booking fields configured for that service.
                </div>
              )}

              {hasServiceSelection && isSchemaLoading && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-4 text-center text-xs text-slate-400">
                  Loading fields configured for this service…
                </div>
              )}

              {/* Booking fields appear ONLY after selecting a service */}
              {hasServiceSelection && !isSchemaLoading && (
                <>
              {/* R4 + R5 + R6: Multi-Passenger OR Multi-Cargo Details */}
              {hasVisibleRouteSection && (
                <div className="space-y-3">
                  {(isSubFieldVisible('route_info', 'route_info.route_code') ||
                    isSubFieldVisible('route_info', 'route_info.start_odometer') ||
                    isSubFieldVisible('route_info', 'route_info.end_odometer')) && (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    {isSubFieldVisible('route_info', 'route_info.route_code') && (
                    <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1">
                        Route Code {isSubFieldRequired('route_info', 'route_info.route_code') ? '*' : '(optional)'}
                      </label>
                      <input
                        type="text"
                        required={isSubFieldRequired('route_info', 'route_info.route_code')}
                        placeholder="e.g. RT-BLR-01"
                        value={requestForm.route_info?.route_code ?? ''}
                        onChange={(e) =>
                          setRequestForm({ ...requestForm, route_info: { ...requestForm.route_info, route_code: e.target.value } })
                        }
                        className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono text-xs text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
                      />
                    </div>
                    )}
                    {isSubFieldVisible('route_info', 'route_info.start_odometer') && (
                    <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1">
                        Duty Start Odometer (km) {isSubFieldRequired('route_info', 'route_info.start_odometer') ? '*' : ''}
                      </label>
                      <input
                        type="number"
                        step="any"
                        min={0}
                        required={isSubFieldRequired('route_info', 'route_info.start_odometer')}
                        placeholder="e.g. 42150"
                        value={requestForm.route_info?.start_odometer ?? ''}
                        onChange={(e) =>
                          setRequestForm({ ...requestForm, route_info: { ...requestForm.route_info, start_odometer: e.target.value } })
                        }
                        className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono text-xs text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
                      />
                    </div>
                    )}
                    {isSubFieldVisible('route_info', 'route_info.end_odometer') && (
                    <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1">
                        Duty End Odometer (km) {isSubFieldRequired('route_info', 'route_info.end_odometer') ? '*' : ''}
                      </label>
                      <input
                        type="number"
                        step="any"
                        min={0}
                        required={isSubFieldRequired('route_info', 'route_info.end_odometer')}
                        placeholder="e.g. 42210"
                        value={requestForm.route_info?.end_odometer ?? ''}
                        onChange={(e) =>
                          setRequestForm({ ...requestForm, route_info: { ...requestForm.route_info, end_odometer: e.target.value } })
                        }
                        className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono text-xs text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
                      />
                    </div>
                    )}
                  </div>
                  )}

                  {requestForm.service_type === 'PASSENGER' ? (
                    hasVisiblePaxFields ? (
                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
                            Passenger Details
                          </span>
                          <span className="rounded-full bg-indigo-500/15 border border-indigo-500/30 px-2 py-0.5 text-[11px] font-semibold text-indigo-300">
                            Headcount: {passengers.length} (auto)
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => updatePassengers([...passengers, {
                            name: '', gender: '', phone: '', email: '', employee_id: '', boarding_pin: '', pickup_address: '', drop_address: '',
                          }])}
                          className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-xs font-semibold text-indigo-300 hover:bg-indigo-500/20"
                        >
                          <Plus className="h-3.5 w-3.5" /> Add Passenger
                        </button>
                      </div>
                      <div className="space-y-2">
                        {passengers.map((p, idx) => (
                          <div key={idx} className="rounded-lg border border-slate-800 bg-slate-900/40 p-3 space-y-2">
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-xs font-semibold text-slate-300">Passenger {idx + 1}</span>
                              <button
                                type="button"
                                disabled={passengers.length <= 1}
                                onClick={() => updatePassengers(passengers.filter((_, i) => i !== idx))}
                                className="text-rose-400 hover:text-rose-300 disabled:opacity-30"
                                aria-label={`Remove passenger ${idx + 1}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                            <div className="grid grid-cols-1 gap-2 md:grid-cols-12">
                              {pVis('name') && <input type="text" required={pReq('name')} placeholder="Passenger name" value={p.name ?? ''} onChange={(e) => updatePassenger(idx, { name: e.target.value })} className="md:col-span-3 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600" />}
                              {pVis('gender') && (
                                <SearchableSelect aria-label={`Passenger ${idx + 1} gender`} required={pReq('gender')} value={p.gender ?? ''} onChange={(e) => updatePassenger(idx, { gender: e.target.value })} className="md:col-span-2 rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5 text-xs text-white">
                                  <option value="">Gender</option>
                                  <option value="FEMALE">Female</option>
                                  <option value="MALE">Male</option>
                                  <option value="OTHER">Other</option>
                                </SearchableSelect>
                              )}
                              {pVis('phone') && <input type="text" required={pReq('phone')} placeholder="Phone (+91...)" value={p.phone ?? ''} onChange={(e) => updatePassenger(idx, { phone: e.target.value })} className="md:col-span-3 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600" />}
                              {pVis('email') && <input type="email" required={pReq('email')} placeholder="Email (optional)" value={p.email ?? ''} onChange={(e) => updatePassenger(idx, { email: e.target.value })} className="md:col-span-2 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600" />}
                              {pVis('employee_id') && <input type="text" required={pReq('employee_id')} placeholder="Employee ID" value={p.employee_id ?? ''} onChange={(e) => updatePassenger(idx, { employee_id: e.target.value })} className="md:col-span-2 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600" />}
                              {pVis('boarding_pin') && <input type="text" required={pReq('boarding_pin')} maxLength={8} placeholder="PIN (auto)" value={p.boarding_pin ?? ''} onChange={(e) => updatePassenger(idx, { boarding_pin: e.target.value })} className="md:col-span-2 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white placeholder-slate-600" />}
                              {pVis('pickup_address') && <input type="text" required={idx === 0 && pReq('pickup_address', isStandardFieldRequired('route_info'))} placeholder="Pickup address" value={p.pickup_address ?? ''} onChange={(e) => updatePassenger(idx, { pickup_address: e.target.value })} className="md:col-span-5 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600" />}
                              {pVis('drop_address') && <input type="text" required={idx === 0 && pReq('drop_address', isStandardFieldRequired('route_info'))} placeholder="Drop / destination" value={p.drop_address ?? ''} onChange={(e) => updatePassenger(idx, { drop_address: e.target.value })} className="md:col-span-5 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600" />}
                            </div>
                            {(['pickup_lat', 'pickup_lng', 'drop_lat', 'drop_lng', 'start_odometer', 'end_odometer', 'actual_pickup_time', 'actual_drop_time'] as const).some(pVis) && (
                              <details className="pt-1">
                                <summary className="cursor-pointer text-[11px] text-slate-400 hover:text-cyan-300">
                                  GPS coordinates, odometer &amp; actual pickup/drop timestamps
                                </summary>
                                <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
                                  {pVis('pickup_lat') && <input type="number" step="any" required={pReq('pickup_lat')} placeholder="Pickup lat" value={p.pickup_lat ?? ''} onChange={(e) => updatePassenger(idx, { pickup_lat: e.target.value })} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white placeholder-slate-600" />}
                                  {pVis('pickup_lng') && <input type="number" step="any" required={pReq('pickup_lng')} placeholder="Pickup lng" value={p.pickup_lng ?? ''} onChange={(e) => updatePassenger(idx, { pickup_lng: e.target.value })} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white placeholder-slate-600" />}
                                  {pVis('drop_lat') && <input type="number" step="any" required={pReq('drop_lat')} placeholder="Drop lat" value={p.drop_lat ?? ''} onChange={(e) => updatePassenger(idx, { drop_lat: e.target.value })} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white placeholder-slate-600" />}
                                  {pVis('drop_lng') && <input type="number" step="any" required={pReq('drop_lng')} placeholder="Drop lng" value={p.drop_lng ?? ''} onChange={(e) => updatePassenger(idx, { drop_lng: e.target.value })} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white placeholder-slate-600" />}
                                  {pVis('start_odometer') && <input type="number" step="any" min={0} required={pReq('start_odometer')} placeholder="Boarding odometer (km)" value={p.start_odometer ?? ''} onChange={(e) => updatePassenger(idx, { start_odometer: e.target.value })} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white placeholder-slate-600" />}
                                  {pVis('end_odometer') && <input type="number" step="any" min={0} required={pReq('end_odometer')} placeholder="Drop odometer (km)" value={p.end_odometer ?? ''} onChange={(e) => updatePassenger(idx, { end_odometer: e.target.value })} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white placeholder-slate-600" />}
                                  {pVis('actual_pickup_time') && <input type="datetime-local" required={pReq('actual_pickup_time')} title="Actual pickup time" value={p.actual_pickup_time ?? ''} onChange={(e) => updatePassenger(idx, { actual_pickup_time: e.target.value })} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white" />}
                                  {pVis('actual_drop_time') && <input type="datetime-local" required={pReq('actual_drop_time')} title="Actual drop time" value={p.actual_drop_time ?? ''} onChange={(e) => updatePassenger(idx, { actual_drop_time: e.target.value })} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white" />}
                                </div>
                              </details>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                    ) : null
                  ) : hasVisibleCargoFields ? (
                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                            Cargo Items
                          </span>
                          <span className="rounded-full bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                            Total: {cargoItems.reduce((acc, c) => acc + (Number(c.weight_kg) || 0), 0)} kg
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => updateCargoItems([...cargoItems, { material: '', weight_kg: '', quantity: '', notes: '', pickup_address: '', drop_address: '' }])}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-semibold text-amber-300 hover:bg-amber-500/20"
                        >
                          <Plus className="h-3.5 w-3.5" /> Add Cargo Item
                        </button>
                      </div>
                      <div className="space-y-2">
                        {cargoItems.map((c, idx) => (
                          <div key={idx} className="rounded-lg border border-slate-800 bg-slate-900/40 p-3 space-y-2">
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-xs font-semibold text-slate-300">Cargo Item {idx + 1}</span>
                              <button
                                type="button"
                                disabled={cargoItems.length <= 1}
                                onClick={() => updateCargoItems(cargoItems.filter((_, i) => i !== idx))}
                                className="text-rose-400 hover:text-rose-300 disabled:opacity-30"
                                aria-label={`Remove cargo item ${idx + 1}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                            <div className="grid grid-cols-1 gap-2 md:grid-cols-12">
                              {cVis('material') && (
                                <input
                                  type="text"
                                  required={cReq('material')}
                                  placeholder="Material / Description"
                                  value={c.material ?? ''}
                                  onChange={(e) =>
                                    updateCargoItems(cargoItems.map((row, i) => (i === idx ? { ...row, material: e.target.value } : row)))
                                  }
                                  className="md:col-span-4 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600"
                                />
                              )}
                              {cVis('weight_kg') && (
                                <input
                                  type="number"
                                  required={cReq('weight_kg')}
                                  placeholder="Weight (kg)"
                                  value={c.weight_kg ?? ''}
                                  onChange={(e) =>
                                    updateCargoItems(cargoItems.map((row, i) => (i === idx ? { ...row, weight_kg: e.target.value } : row)))
                                  }
                                  className="md:col-span-2 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600"
                                />
                              )}
                              {cVis('quantity') && (
                                <input
                                  type="number"
                                  required={cReq('quantity')}
                                  placeholder="Qty / Pkgs"
                                  value={c.quantity ?? ''}
                                  onChange={(e) =>
                                    updateCargoItems(cargoItems.map((row, i) => (i === idx ? { ...row, quantity: e.target.value } : row)))
                                  }
                                  className="md:col-span-2 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600"
                                />
                              )}
                              {cVis('notes') && (
                                <input
                                  type="text"
                                  required={cReq('notes')}
                                  placeholder="Handling notes"
                                  value={c.notes ?? ''}
                                  onChange={(e) =>
                                    updateCargoItems(cargoItems.map((row, i) => (i === idx ? { ...row, notes: e.target.value } : row)))
                                  }
                                  className="md:col-span-4 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600"
                                />
                              )}
                              {cVis('pickup_address') && (
                                <input
                                  type="text"
                                  required={idx === 0 && cReq('pickup_address', isStandardFieldRequired('route_info'))}
                                  placeholder="Pickup address"
                                  value={c.pickup_address ?? ''}
                                  onChange={(e) =>
                                    updateCargoItems(cargoItems.map((row, i) => (i === idx ? { ...row, pickup_address: e.target.value } : row)))
                                  }
                                  className="md:col-span-6 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600"
                                />
                              )}
                              {cVis('drop_address') && (
                                <input
                                  type="text"
                                  required={idx === 0 && cReq('drop_address', isStandardFieldRequired('route_info'))}
                                  placeholder="Drop / destination"
                                  value={c.drop_address ?? ''}
                                  onChange={(e) =>
                                    updateCargoItems(cargoItems.map((row, i) => (i === idx ? { ...row, drop_address: e.target.value } : row)))
                                  }
                                  className="md:col-span-6 rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600"
                                />
                              )}
                            </div>
                            {(['pickup_lat', 'pickup_lng', 'drop_lat', 'drop_lng', 'start_odometer', 'end_odometer', 'actual_pickup_time', 'actual_drop_time'] as const).some(cVis) && (
                              <details className="pt-1">
                                <summary className="cursor-pointer text-[11px] text-slate-400 hover:text-cyan-300">
                                  GPS coordinates, odometer &amp; actual pickup/drop timestamps
                                </summary>
                                <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
                                  {cVis('pickup_lat') && <input type="number" step="any" required={cReq('pickup_lat')} placeholder="Pickup lat" value={c.pickup_lat ?? ''} onChange={(e) => updateCargoItems(cargoItems.map((row, i) => (i === idx ? { ...row, pickup_lat: e.target.value } : row)))} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white placeholder-slate-600" />}
                                  {cVis('pickup_lng') && <input type="number" step="any" required={cReq('pickup_lng')} placeholder="Pickup lng" value={c.pickup_lng ?? ''} onChange={(e) => updateCargoItems(cargoItems.map((row, i) => (i === idx ? { ...row, pickup_lng: e.target.value } : row)))} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white placeholder-slate-600" />}
                                  {cVis('drop_lat') && <input type="number" step="any" required={cReq('drop_lat')} placeholder="Drop lat" value={c.drop_lat ?? ''} onChange={(e) => updateCargoItems(cargoItems.map((row, i) => (i === idx ? { ...row, drop_lat: e.target.value } : row)))} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white placeholder-slate-600" />}
                                  {cVis('drop_lng') && <input type="number" step="any" required={cReq('drop_lng')} placeholder="Drop lng" value={c.drop_lng ?? ''} onChange={(e) => updateCargoItems(cargoItems.map((row, i) => (i === idx ? { ...row, drop_lng: e.target.value } : row)))} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white placeholder-slate-600" />}
                                  {cVis('start_odometer') && <input type="number" step="any" min={0} required={cReq('start_odometer')} placeholder="Pickup odometer (km)" value={c.start_odometer ?? ''} onChange={(e) => updateCargoItems(cargoItems.map((row, i) => (i === idx ? { ...row, start_odometer: e.target.value } : row)))} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white placeholder-slate-600" />}
                                  {cVis('end_odometer') && <input type="number" step="any" min={0} required={cReq('end_odometer')} placeholder="Delivery odometer (km)" value={c.end_odometer ?? ''} onChange={(e) => updateCargoItems(cargoItems.map((row, i) => (i === idx ? { ...row, end_odometer: e.target.value } : row)))} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white placeholder-slate-600" />}
                                  {cVis('actual_pickup_time') && <input type="datetime-local" required={cReq('actual_pickup_time')} title="Actual pickup time" value={c.actual_pickup_time ?? ''} onChange={(e) => updateCargoItems(cargoItems.map((row, i) => (i === idx ? { ...row, actual_pickup_time: e.target.value } : row)))} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white" />}
                                  {cVis('actual_drop_time') && <input type="datetime-local" required={cReq('actual_drop_time')} title="Actual drop time" value={c.actual_drop_time ?? ''} onChange={(e) => updateCargoItems(cargoItems.map((row, i) => (i === idx ? { ...row, actual_drop_time: e.target.value } : row)))} className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-white" />}
                                </div>
                              </details>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              )}

              {/* Make this a Recurring Roster toggle + Schedule */}
              {(isStandardFieldVisible('duty_start_time') || isStandardFieldVisible('duty_end_time') || hasVisibleRouteSection) && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                {canCreateRosters && hasVisibleRouteSection && (
                <label className="flex items-center gap-2 text-xs font-semibold text-indigo-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isRecurringRoster}
                    onChange={(e) => setIsRecurringRoster(e.target.checked)}
                    className="rounded border-slate-700"
                  />
                  <CalendarClock className="h-4 w-4" />
                  Make this a Recurring Roster
                </label>
                )}

                {isRecurringRoster ? (
                  <div className="space-y-3 pt-1">
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-xs text-slate-400 mb-1">Route Code *</label>
                        <input
                          required
                          placeholder="ETS-BLR-01"
                          value={rosterFields.route_code}
                          onChange={(e) => setRosterFields({ ...rosterFields, route_code: e.target.value })}
                          className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-slate-400 mb-1">Route Name *</label>
                        <input
                          required
                          placeholder="Whitefield Morning Login"
                          value={rosterFields.route_name}
                          onChange={(e) => setRosterFields({ ...rosterFields, route_name: e.target.value })}
                          className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-slate-400 mb-1">Shift Label *</label>
                        <input
                          required
                          placeholder="Morning Login 09:00"
                          value={rosterFields.shift_label}
                          onChange={(e) => setRosterFields({ ...rosterFields, shift_label: e.target.value })}
                          className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-slate-400 mb-1">Shift Time (24h) *</label>
                        <input
                          required
                          placeholder="09:00"
                          value={rosterFields.shift_time}
                          onChange={(e) => setRosterFields({ ...rosterFields, shift_time: e.target.value })}
                          className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                      <div>
                        <label className="block text-xs text-slate-400 mb-1">Operating Days</label>
                        <div className="flex flex-wrap gap-1">
                          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((lbl, idx) => (
                            <button
                              key={lbl}
                              type="button"
                              onClick={() =>
                                setRosterFields((prev) => ({
                                  ...prev,
                                  weekdays: prev.weekdays.includes(idx)
                                    ? prev.weekdays.filter((d) => d !== idx)
                                    : [...prev.weekdays, idx].sort(),
                                }))
                              }
                              className={`rounded-lg px-2 py-1 text-[11px] font-semibold border ${
                                rosterFields.weekdays.includes(idx)
                                  ? 'border-indigo-500 bg-indigo-600/20 text-indigo-300'
                                  : 'border-slate-700 bg-slate-950 text-slate-400'
                              }`}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs text-slate-400 mb-1">Default Driver</label>
                        <SearchableSelect
                          value={rosterFields.default_driver_id}
                          onChange={(e) => setRosterFields({ ...rosterFields, default_driver_id: e.target.value })}
                          className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white"
                        >
                          <option value="">Unassigned</option>
                          {rosterDrivers.map((d) => (
                            <option key={d.id} value={d.id}>{d.full_name}</option>
                          ))}
                        </SearchableSelect>
                      </div>
                      <div>
                        <label className="block text-xs text-slate-400 mb-1">Default Cab / Vehicle *</label>
                        <SearchableSelect
                          required={isRecurringRoster}
                          value={rosterFields.default_vehicle_id}
                          onChange={(e) => setRosterFields({ ...rosterFields, default_vehicle_id: e.target.value })}
                          className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white"
                        >
                          <option value="">Select a vehicle...</option>
                          {rosterVehicles.map((v) => (
                            <option key={v.id} value={v.id}>{v.registration_number}</option>
                          ))}
                        </SearchableSelect>
                      </div>
                    </div>
                  </div>
                ) : (isStandardFieldVisible('duty_start_time') || isStandardFieldVisible('duty_end_time')) ? (
                  <div className="grid grid-cols-2 gap-4">
                    {isStandardFieldVisible('duty_start_time') && <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1">
                        Duty Start Time {isStandardFieldRequired('duty_start_time') ? '*' : ''}
                      </label>
                      <input
                        type="datetime-local"
                        required={isStandardFieldRequired('duty_start_time')}
                        value={requestForm.duty_start_time ?? ''}
                        onChange={(e) => setRequestForm({ ...requestForm, duty_start_time: e.target.value })}
                        className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
                      />
                    </div>}
                    {isStandardFieldVisible('duty_end_time') && <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1">
                        Duty End Time {isStandardFieldRequired('duty_end_time') ? '*' : ''}
                      </label>
                      <input
                        type="datetime-local"
                        required={isStandardFieldRequired('duty_end_time')}
                        value={requestForm.duty_end_time ?? ''}
                        onChange={(e) => setRequestForm({ ...requestForm, duty_end_time: e.target.value })}
                        className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
                      />
                    </div>}
                  </div>
                ) : null}
              </div>
              )}

              {(isStandardFieldVisible('escort_guard_name') || isStandardFieldVisible('boarding_pin')) && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {isStandardFieldVisible('escort_guard_name') && (
                    <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1">
                        Escort Guard Name {isStandardFieldRequired('escort_guard_name') ? '*' : ''}
                      </label>
                      <input
                        type="text"
                        required={isStandardFieldRequired('escort_guard_name')}
                        placeholder="Assigned escort guard name"
                        value={requestForm.escort_guard_name ?? ''}
                        onChange={(e) => setRequestForm({ ...requestForm, escort_guard_name: e.target.value })}
                        className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
                      />
                    </div>
                  )}
                  {isStandardFieldVisible('boarding_pin') && (
                    <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1">
                        Boarding PIN {isStandardFieldRequired('boarding_pin') ? '*' : ''}
                      </label>
                      <input
                        type="text"
                        maxLength={8}
                        required={isStandardFieldRequired('boarding_pin')}
                        placeholder="4-8 digit boarding PIN"
                        value={requestForm.boarding_pin ?? ''}
                        onChange={(e) => setRequestForm({ ...requestForm, boarding_pin: e.target.value })}
                        className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* R9: Escort toggle (PASSENGER only) */}
              {requestForm.service_type === 'PASSENGER' && isStandardFieldVisible('escort_required') && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-2.5 text-xs">
                  <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={escortChecked}
                      onChange={(e) => setRequestForm({ ...requestForm, escort_required: e.target.checked })}
                      className="rounded border-slate-700"
                    />
                    <Shield className="h-3.5 w-3.5 text-rose-400" />
                    <span className="font-medium">Escort Guard Required</span>
                  </label>
                  {nightShiftAuto && (
                    <span className="text-[11px] text-amber-300">
                      Auto-set (IST night shift 20:00–06:00)
                    </span>
                  )}
                </div>
              )}

              {/* R8: Cargo Compliance (CARGO only) */}
              {requestForm.service_type === 'CARGO' && (isStandardFieldVisible('eway_bill_number') || isStandardFieldVisible('eway_bill_valid_until')) && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-cyan-300">
                    Cargo Compliance (e-Way Bill)
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    {isStandardFieldVisible('eway_bill_number') && <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1">GST e-Way Bill Number</label>
                      <input
                        type="text"
                        required={isStandardFieldRequired('eway_bill_number')}
                        maxLength={32}
                        placeholder="12-digit NIC e-Way Bill number"
                        value={requestForm.eway_bill_number ?? ''}
                        onChange={(e) => setRequestForm({ ...requestForm, eway_bill_number: e.target.value })}
                        className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono text-sm text-white placeholder-slate-600"
                      />
                    </div>}
                    {isStandardFieldVisible('eway_bill_valid_until') && <div>
                      <label className="block text-xs font-medium text-slate-400 mb-1">Valid Until</label>
                      <input
                        type="datetime-local"
                        required={isStandardFieldRequired('eway_bill_valid_until')}
                        value={requestForm.eway_bill_valid_until ?? ''}
                        onChange={(e) => setRequestForm({ ...requestForm, eway_bill_valid_until: e.target.value })}
                        className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-sm text-white"
                      />
                    </div>}
                  </div>
                </div>
              )}

              {/* R7: Vehicle & Driver Requirements (Collapsible) */}
              {(hasVisibleVehicleSubFields || hasVisibleDriverSubFields) && <div className="rounded-xl border border-slate-800 bg-slate-950/60">
                <button
                  type="button"
                  onClick={() => setShowRequirements(!showRequirements)}
                  className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-slate-300 hover:text-white"
                >
                  <span>Vehicle &amp; Driver Requirements</span>
                  {effectiveShowRequirements ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                </button>
                {effectiveShowRequirements && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 border-t border-slate-800 p-4 text-xs">
                    {/* Vehicle Requirements */}
                    {hasVisibleVehicleSubFields && <div className="space-y-2.5">
                      <div className="font-semibold text-slate-300">Vehicle Specifications</div>
                      <div className="grid grid-cols-2 gap-2">
                        {isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.vehicle_type') && (
                        <SearchableSelect
                          required={isSubFieldRequired('vehicle_requirements', 'vehicle_requirements.vehicle_type')}
                          value={requestForm.vehicle_requirements?.vehicle_type ?? ''}
                          onChange={(e) =>
                            setRequestForm({
                              ...requestForm,
                              vehicle_requirements: { ...requestForm.vehicle_requirements, vehicle_type: e.target.value },
                            })
                          }
                          className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-white"
                        >
                          <option value="">{isSubFieldRequired('vehicle_requirements', 'vehicle_requirements.vehicle_type') ? 'Select Vehicle Type *' : 'Any Vehicle Type'}</option>
                          <option value="SEDAN">Sedan</option>
                          <option value="SUV">SUV</option>
                          <option value="TEMPO_TRAVELLER">Tempo Traveller</option>
                          <option value="MINI_BUS">Mini-Bus</option>
                          <option value="BUS">Bus</option>
                          <option value="TRUCK">Truck</option>
                        </SearchableSelect>
                        )}
                        {isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.min_capacity') && (
                        <input
                          type="number"
                          min={1}
                          required={isSubFieldRequired('vehicle_requirements', 'vehicle_requirements.min_capacity')}
                          placeholder={isSubFieldRequired('vehicle_requirements', 'vehicle_requirements.min_capacity') ? 'Min Capacity *' : 'Min Capacity'}
                          value={requestForm.vehicle_requirements?.min_capacity ?? ''}
                          onChange={(e) =>
                            setRequestForm({
                              ...requestForm,
                              vehicle_requirements: { ...requestForm.vehicle_requirements, min_capacity: e.target.value },
                            })
                          }
                          className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-white placeholder-slate-600"
                        />
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-2 items-center">
                        {isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.body_type') && (
                        <SearchableSelect
                          required={isSubFieldRequired('vehicle_requirements', 'vehicle_requirements.body_type')}
                          value={requestForm.vehicle_requirements?.body_type ?? ''}
                          onChange={(e) =>
                            setRequestForm({
                              ...requestForm,
                              vehicle_requirements: { ...requestForm.vehicle_requirements, body_type: e.target.value },
                            })
                          }
                          className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-white"
                        >
                          <option value="">{isSubFieldRequired('vehicle_requirements', 'vehicle_requirements.body_type') ? 'Select Body Type *' : 'Any Body Type'}</option>
                          <option value="CLOSED">Closed</option>
                          <option value="OPEN">Open</option>
                          <option value="REFRIGERATED">Refrigerated</option>
                          <option value="FLATBED">Flatbed</option>
                        </SearchableSelect>
                        )}
                        {isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.ac_required') && (
                        <label className="flex items-center gap-2 text-slate-300">
                          <input
                            type="checkbox"
                            required={isSubFieldRequired('vehicle_requirements', 'vehicle_requirements.ac_required')}
                            checked={Boolean(requestForm.vehicle_requirements?.ac_required)}
                            onChange={(e) =>
                              setRequestForm({
                                ...requestForm,
                                vehicle_requirements: { ...requestForm.vehicle_requirements, ac_required: e.target.checked },
                              })
                            }
                          />
                          AC Required {isSubFieldRequired('vehicle_requirements', 'vehicle_requirements.ac_required') ? '*' : ''}
                        </label>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.vehicle_registration_number') && (
                        <SearchableSelect
                          aria-label="Vehicle Registration Number"
                          required={isSubFieldRequired('vehicle_requirements', 'vehicle_requirements.vehicle_registration_number')}
                          value={requestForm.vehicle_requirements?.vehicle_registration_number ?? ''}
                          onChange={(e) => {
                            const reg = e.target.value;
                            const matched = rosterVehicles.find((v) => v.registration_number === reg);
                            setRequestForm({
                              ...requestForm,
                              vehicle_requirements: {
                                ...requestForm.vehicle_requirements,
                                vehicle_registration_number: reg,
                                ...(matched && isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.vehicle_owner')
                                  ? { vehicle_owner: matched.vendor_name || matched.ownership_type }
                                  : {}),
                              },
                            });
                          }}
                          className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-white"
                        >
                          <option value="">
                            {isSubFieldRequired('vehicle_requirements', 'vehicle_requirements.vehicle_registration_number')
                              ? 'Select Vehicle Reg. Number *'
                              : 'Any Vehicle Reg. Number'}
                          </option>
                          {requestForm.vehicle_requirements?.vehicle_registration_number &&
                            !rosterVehicles.some(
                              (v) => v.registration_number === requestForm.vehicle_requirements?.vehicle_registration_number,
                            ) && (
                              <option value={requestForm.vehicle_requirements.vehicle_registration_number}>
                                {requestForm.vehicle_requirements.vehicle_registration_number}
                              </option>
                            )}
                          {rosterVehicles
                            .filter((v) => v.status !== 'DECOMMISSIONED')
                            .map((v) => (
                              <option key={v.id} value={v.registration_number}>
                                {v.registration_number} — {v.vehicle_type}
                                {v.vendor_name ? ` (${v.vendor_name})` : ` (${v.ownership_type})`}
                              </option>
                            ))}
                        </SearchableSelect>
                        )}
                        {isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.vehicle_owner') && (
                        <input
                          type="text"
                          required={isSubFieldRequired('vehicle_requirements', 'vehicle_requirements.vehicle_owner')}
                          placeholder={isSubFieldRequired('vehicle_requirements', 'vehicle_requirements.vehicle_owner') ? 'Vehicle Owner *' : 'Vehicle Owner (Own / Vendor / Client)'}
                          value={requestForm.vehicle_requirements?.vehicle_owner ?? ''}
                          onChange={(e) =>
                            setRequestForm({
                              ...requestForm,
                              vehicle_requirements: { ...requestForm.vehicle_requirements, vehicle_owner: e.target.value },
                            })
                          }
                          className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-white placeholder-slate-600"
                        />
                        )}
                      </div>
                      {isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.notes') && (
                      <input
                        type="text"
                        required={isSubFieldRequired('vehicle_requirements', 'vehicle_requirements.notes')}
                        placeholder={isSubFieldRequired('vehicle_requirements', 'vehicle_requirements.notes') ? 'Vehicle special notes *' : 'Vehicle special notes...'}
                        value={requestForm.vehicle_requirements?.notes ?? ''}
                        onChange={(e) =>
                          setRequestForm({
                            ...requestForm,
                            vehicle_requirements: { ...requestForm.vehicle_requirements, notes: e.target.value },
                          })
                        }
                        className="w-full rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-white placeholder-slate-600"
                      />
                      )}
                    </div>}

                    {/* Driver Requirements */}
                    {hasVisibleDriverSubFields && <div className="space-y-2.5">
                      <div className="font-semibold text-slate-300">Driver Specifications</div>
                      <div className="grid grid-cols-2 gap-2">
                        {isSubFieldVisible('driver_requirements', 'driver_requirements.license_class') && (
                        <SearchableSelect
                          required={isSubFieldRequired('driver_requirements', 'driver_requirements.license_class')}
                          value={requestForm.driver_requirements?.license_class ?? ''}
                          onChange={(e) =>
                            setRequestForm({
                              ...requestForm,
                              driver_requirements: { ...requestForm.driver_requirements, license_class: e.target.value },
                            })
                          }
                          className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-white"
                        >
                          <option value="">{isSubFieldRequired('driver_requirements', 'driver_requirements.license_class') ? 'Select License Class *' : 'Any License Class'}</option>
                          <option value="LMV">LMV</option>
                          <option value="HMV">HMV</option>
                          <option value="HPMV">HPMV</option>
                          <option value="TRANSPORT">Transport</option>
                        </SearchableSelect>
                        )}
                        {isSubFieldVisible('driver_requirements', 'driver_requirements.language') && (
                        <input
                          type="text"
                          required={isSubFieldRequired('driver_requirements', 'driver_requirements.language')}
                          placeholder={isSubFieldRequired('driver_requirements', 'driver_requirements.language') ? 'Language *' : 'Language (e.g. Hindi/English)'}
                          value={requestForm.driver_requirements?.language ?? ''}
                          onChange={(e) =>
                            setRequestForm({
                              ...requestForm,
                              driver_requirements: { ...requestForm.driver_requirements, language: e.target.value },
                            })
                          }
                          className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-white placeholder-slate-600"
                        />
                        )}
                      </div>
                      <div className="flex items-center gap-4">
                        {isSubFieldVisible('driver_requirements', 'driver_requirements.uniform_required') && (
                        <label className="flex items-center gap-2 text-slate-300">
                          <input
                            type="checkbox"
                            required={isSubFieldRequired('driver_requirements', 'driver_requirements.uniform_required')}
                            checked={Boolean(requestForm.driver_requirements?.uniform_required)}
                            onChange={(e) =>
                              setRequestForm({
                                ...requestForm,
                                driver_requirements: { ...requestForm.driver_requirements, uniform_required: e.target.checked },
                              })
                            }
                          />
                          Uniform Required {isSubFieldRequired('driver_requirements', 'driver_requirements.uniform_required') ? '*' : ''}
                        </label>
                        )}
                        {isSubFieldVisible('driver_requirements', 'driver_requirements.badge_required') && (
                        <label className="flex items-center gap-2 text-slate-300">
                          <input
                            type="checkbox"
                            required={isSubFieldRequired('driver_requirements', 'driver_requirements.badge_required')}
                            checked={Boolean(requestForm.driver_requirements?.badge_required)}
                            onChange={(e) =>
                              setRequestForm({
                                ...requestForm,
                                driver_requirements: { ...requestForm.driver_requirements, badge_required: e.target.checked },
                              })
                            }
                          />
                          Badge Required {isSubFieldRequired('driver_requirements', 'driver_requirements.badge_required') ? '*' : ''}
                        </label>
                        )}
                      </div>
                      {isSubFieldVisible('driver_requirements', 'driver_requirements.notes') && (
                      <input
                        type="text"
                        required={isSubFieldRequired('driver_requirements', 'driver_requirements.notes')}
                        placeholder={isSubFieldRequired('driver_requirements', 'driver_requirements.notes') ? 'Driver special notes *' : 'Driver special notes...'}
                        value={requestForm.driver_requirements?.notes ?? ''}
                        onChange={(e) =>
                          setRequestForm({
                            ...requestForm,
                            driver_requirements: { ...requestForm.driver_requirements, notes: e.target.value },
                          })
                        }
                        className="w-full rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-white placeholder-slate-600"
                      />
                      )}
                    </div>}
                  </div>
                )}
              </div>}

              {/* R10: Multi-Stop Waypoints (Collapsible) */}
              {hasVisibleStopsSubFields && <div className="rounded-xl border border-slate-800 bg-slate-950/60">
                <button
                  type="button"
                  onClick={() => setShowStops(!showStops)}
                  className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-slate-300 hover:text-white"
                >
                  <span>Multi-Stop Waypoints ({formStops.length})</span>
                  {effectiveShowStops ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                </button>
                {effectiveShowStops && (
                  <div className="border-t border-slate-800 p-4 space-y-2.5 text-xs">
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() =>
                          updateStops([
                            ...formStops,
                            { seq: formStops.length + 1, stop_type: 'PICKUP', address: '', contact_name: '', contact_phone: '', employee_id: '' },
                          ])
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 font-semibold text-cyan-300 hover:bg-cyan-500/20"
                      >
                        <Plus className="h-3.5 w-3.5" /> Add Stop
                      </button>
                    </div>
                    {formStops.length === 0 ? (
                      <p className="text-slate-500">No intermediate stops added.</p>
                    ) : (
                      formStops.map((st, idx) => (
                        <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                          <span className="col-span-1 font-mono text-slate-400">#{idx + 1}</span>
                          {sVis('stop_type') && (
                            <SearchableSelect
                              required={sReq('stop_type')}
                              value={st.stop_type}
                              onChange={(e) =>
                                updateStops(formStops.map((row, i) => (i === idx ? { ...row, stop_type: e.target.value as 'PICKUP' | 'DROP' } : row)))
                              }
                              className="col-span-2 rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5 text-white"
                            >
                              <option value="PICKUP">PICKUP</option>
                              <option value="DROP">DROP</option>
                            </SearchableSelect>
                          )}
                          {sVis('address') && (
                            <input
                              type="text"
                              required={sReq('address')}
                              placeholder="Stop Address *"
                              value={st.address}
                              onChange={(e) =>
                                updateStops(formStops.map((row, i) => (i === idx ? { ...row, address: e.target.value } : row)))
                              }
                              className="col-span-3 rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5 text-white placeholder-slate-600"
                            />
                          )}
                          {sVis('contact_name') && (
                            <input
                              type="text"
                              required={sReq('contact_name')}
                              placeholder="Contact Name"
                              value={st.contact_name ?? ''}
                              onChange={(e) =>
                                updateStops(formStops.map((row, i) => (i === idx ? { ...row, contact_name: e.target.value } : row)))
                              }
                              className="col-span-2 rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5 text-white placeholder-slate-600"
                            />
                          )}
                          {sVis('contact_phone') && (
                            <input
                              type="text"
                              required={sReq('contact_phone')}
                              placeholder="Phone"
                              value={st.contact_phone ?? ''}
                              onChange={(e) =>
                                updateStops(formStops.map((row, i) => (i === idx ? { ...row, contact_phone: e.target.value } : row)))
                              }
                              className="col-span-2 rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5 text-white placeholder-slate-600"
                            />
                          )}
                          {sVis('employee_id') && (
                            <input
                              type="text"
                              required={sReq('employee_id')}
                              placeholder="Emp ID"
                              value={st.employee_id ?? ''}
                              onChange={(e) =>
                                updateStops(formStops.map((row, i) => (i === idx ? { ...row, employee_id: e.target.value } : row)))
                              }
                              className="col-span-1 rounded-lg border border-slate-800 bg-slate-950 px-2 py-1.5 text-white placeholder-slate-600"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() => updateStops(formStops.filter((_, i) => i !== idx))}
                            className="col-span-1 flex justify-center text-rose-400 hover:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>}

              {/* Operational instructions */}
              {isStandardFieldVisible('operational_instructions') && <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">Operational Instructions</label>
                <textarea
                  rows={2}
                  required={isStandardFieldRequired('operational_instructions')}
                  placeholder="Escort required, gate pass details, fragile cargo..."
                  value={requestForm.operational_instructions ?? ''}
                  onChange={(e) => setRequestForm({ ...requestForm, operational_instructions: e.target.value })}
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
                />
              </div>}

              <BookingCustomFieldsSection
                schema={resolvedRequestSchema}
                values={requestCustomValues}
                onChange={setRequestCustomValues}
                requiredOnly={isCreateMode}
              />
                </>
              )}
      </FormModal>
  );
}
