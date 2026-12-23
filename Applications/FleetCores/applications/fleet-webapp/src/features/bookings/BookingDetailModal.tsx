import type { Dispatch, SetStateAction } from 'react';
import type { UseMutationResult } from '@tanstack/react-query';
import { Ban, Check, Download, FileCheck, MapPin, Plus, X } from 'lucide-react';
import type { MasterSheetResponse } from '../booking-field-schemas/api';
import { downloadBookingsCSV, getRouteAddresses } from './exportBookingsCsv';
import {
  bookingStatusClass,
  getPassengerSummary,
  sourceBadgeClass,
  toLocalDateTimeInput,
} from './bookingHelpers';
import type { Booking, Duty, OrganisationService, Vehicle } from '../../types';

export interface AddDutyFormState {
  vehicle_id: string;
  scheduled_start_time: string;
  scheduled_end_time: string;
}

export interface BookingDetailModalProps {
  selectedBooking: Booking | null;
  setSelectedBooking: Dispatch<SetStateAction<Booking | null>>;
  customerMap: Record<string, string>;
  passengerMasterSheet?: MasterSheetResponse;
  cargoMasterSheet?: MasterSheetResponse;
  passengerExportModes: Record<string, 'MERGED' | 'SEPARATE_ROWS'>;
  exportServices: OrganisationService[];
  exportDutiesByBooking: Record<string, Duty[]>;
  bookingDuties: Duty[];
  isBookingDutiesLoading: boolean;
  dutyVehicles: Vehicle[];
  canEditBookings: boolean;
  guardNameInput: string;
  setGuardNameInput: Dispatch<SetStateAction<string>>;
  guardSaveMsg: string;
  updateGuardMutation: UseMutationResult<Booking, Error, { bookingId: string; guardName: string }>;
  showAddDutyForm: boolean;
  setShowAddDutyForm: Dispatch<SetStateAction<boolean>>;
  addDutyForm: AddDutyFormState;
  setAddDutyForm: Dispatch<SetStateAction<AddDutyFormState>>;
  addDutyMutation: UseMutationResult<Duty, Error, { booking: Booking; form: AddDutyFormState }>;
  openAmendment: (booking: Booking) => void;
  setCancelConfirm: Dispatch<SetStateAction<Booking | null>>;
}

export function BookingDetailModal({
  selectedBooking,
  setSelectedBooking,
  customerMap,
  passengerMasterSheet,
  cargoMasterSheet,
  passengerExportModes,
  exportServices,
  exportDutiesByBooking,
  bookingDuties,
  isBookingDutiesLoading,
  dutyVehicles,
  canEditBookings,
  guardNameInput,
  setGuardNameInput,
  guardSaveMsg,
  updateGuardMutation,
  showAddDutyForm,
  setShowAddDutyForm,
  addDutyForm,
  setAddDutyForm,
  addDutyMutation,
  openAmendment,
  setCancelConfirm,
}: BookingDetailModalProps) {
  return (
    <>
      {selectedBooking && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 overflow-y-auto">
          <div className="w-full max-w-3xl rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl space-y-4 my-8 max-h-[92vh] overflow-y-auto">
            {/* Header */}
            <div className="flex items-start justify-between border-b border-slate-800 pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-bold text-white font-mono">{selectedBooking.booking_number}</h2>
                  <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${bookingStatusClass(selectedBooking.status)}`}>
                    {selectedBooking.status}
                  </span>
                  <span
                    className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-semibold ${sourceBadgeClass(selectedBooking.source)}`}
                    title="System-populated creation source"
                  >
                    Source: {selectedBooking.source}
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-400">
                  {customerMap[selectedBooking.customer_id] || selectedBooking.customer_id}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() =>
                    downloadBookingsCSV(
                      [selectedBooking],
                      customerMap,
                      { PASSENGER: passengerMasterSheet, CARGO: cargoMasterSheet },
                      `booking_${selectedBooking.booking_number}.csv`,
                      passengerExportModes,
                      exportServices.find((service) => service.code === selectedBooking.booking_type),
                      exportDutiesByBooking,
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-700 transition"
                  title="Download CSV"
                >
                  <Download className="h-3.5 w-3.5" />
                  CSV
                </button>
                <button onClick={() => setSelectedBooking(null)} className="text-slate-400 hover:text-white">
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                  {/* Route */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Route Info</h3>
                    {selectedBooking.route_info?.route_code && (
                      <div>
                        <div className="text-[11px] text-slate-500">Route Code</div>
                        <div className="text-cyan-300 font-mono text-xs">{selectedBooking.route_info.route_code}</div>
                      </div>
                    )}
                    <div>
                      <div className="text-[11px] text-slate-500">Primary Pickup</div>
                      <div className="text-white text-xs">{getRouteAddresses(selectedBooking).pickup || '—'}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500">Primary Drop / Destination</div>
                      <div className="text-white text-xs">{getRouteAddresses(selectedBooking).drop || '—'}</div>
                    </div>
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <div>
                        <div className="text-[11px] text-slate-500">Duty Start Time</div>
                        <div className="text-white text-xs">{new Date(selectedBooking.duty_start_time).toLocaleString('en-IN')}</div>
                      </div>
                      {selectedBooking.duty_end_time && (
                        <div>
                          <div className="text-[11px] text-slate-500">Duty End Time</div>
                          <div className="text-white text-xs">{new Date(selectedBooking.duty_end_time).toLocaleString('en-IN')}</div>
                        </div>
                      )}
                    </div>
                    {(selectedBooking.route_info?.start_odometer != null || selectedBooking.route_info?.end_odometer != null) && (
                      <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-800/70">
                        <div>
                          <div className="text-[11px] text-slate-500">Duty Start Odometer</div>
                          <div className="text-white font-mono text-xs">
                            {selectedBooking.route_info?.start_odometer != null ? `${selectedBooking.route_info.start_odometer} km` : '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500">Duty End Odometer</div>
                          <div className="text-white font-mono text-xs">
                            {selectedBooking.route_info?.end_odometer != null ? `${selectedBooking.route_info.end_odometer} km` : '—'}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Trip & Safety Info */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Trip &amp; Safety</h3>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <div className="text-[11px] text-slate-500">Booking Type</div>
                        <div className="text-white text-xs font-semibold">{selectedBooking.booking_type}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Service Type</div>
                        <div className="text-white text-xs font-semibold">{selectedBooking.service_type}</div>
                      </div>
                    </div>

                    {selectedBooking.service_type === 'PASSENGER' && (
                      <div className="space-y-2 pt-1 border-t border-slate-800/80">
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <div className="text-[11px] text-slate-500">Boarding PIN (auto)</div>
                            <div className="text-indigo-300 font-mono text-sm font-bold">
                              {selectedBooking.boarding_pin || '—'}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-slate-500">Escort Required</div>
                            <div className={`text-xs font-semibold ${selectedBooking.escort_required ? 'text-rose-400' : 'text-slate-400'}`}>
                              {selectedBooking.escort_required ? '🛡 Yes' : 'No'}
                            </div>
                          </div>
                        </div>
                        {/* Ops editable escort guard name */}
                        {canEditBookings && <div>
                          <label className="block text-[11px] text-slate-500 mb-1">Escort Guard Name (Ops)</label>
                          <div className="flex gap-1.5">
                            <input
                              type="text"
                              value={guardNameInput}
                              onChange={(e) => setGuardNameInput(e.target.value)}
                              placeholder="Assign guard name..."
                              className="flex-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-xs text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={updateGuardMutation.isPending}
                              onClick={() => updateGuardMutation.mutate({ bookingId: selectedBooking.id, guardName: guardNameInput })}
                              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:bg-navy-600 hover:text-white transition"
                            >
                              <Check className="h-3 w-3" />
                              Save
                            </button>
                          </div>
                          {guardSaveMsg && <div className="mt-0.5 text-[10px] text-emerald-400">{guardSaveMsg}</div>}
                        </div>}
                        {/* Read-only Safe Drop confirmed by driver */}
                        <div>
                          <div className="text-[11px] text-slate-500">Safe Drop Confirmation (Driver App)</div>
                          <div className="text-xs text-slate-300">
                            {selectedBooking.safe_drop_confirmed_at
                              ? `Confirmed at ${new Date(selectedBooking.safe_drop_confirmed_at).toLocaleString('en-IN')}`
                              : 'Pending driver confirmation'}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Cargo Compliance in detail */}
                    {selectedBooking.service_type === 'CARGO' && (selectedBooking.eway_bill_number || selectedBooking.eway_bill_valid_until) && (
                      <div className="pt-2 border-t border-slate-800/80 space-y-1">
                        <div className="text-[11px] text-slate-500">Cargo Compliance (e-Way Bill)</div>
                        <div className="text-white font-mono text-xs">{selectedBooking.eway_bill_number || '—'}</div>
                        {selectedBooking.eway_bill_valid_until && (
                          <div className="text-[11px] text-slate-400">
                            Valid until: {new Date(selectedBooking.eway_bill_valid_until).toLocaleString('en-IN')}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Passenger list or Cargo items */}
                {selectedBooking.service_type === 'PASSENGER' && (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Passengers</h3>
                      <span className="rounded-full bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-300">
                        Headcount: {getPassengerSummary(selectedBooking).count}
                      </span>
                    </div>
                    {Array.isArray(selectedBooking.route_info?.passengers) && selectedBooking.route_info.passengers.length > 0 ? (
                      <div className="divide-y divide-slate-800/60">
                        {selectedBooking.route_info.passengers.map((p, idx) => (
                          <div key={idx} className="py-1.5 text-xs space-y-1">
                            <div className="flex flex-wrap items-center justify-between">
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-slate-500">#{idx + 1}</span>
                                <span className="font-medium text-white">{p.name || 'Unnamed'}</span>
                                {p.gender && <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">{p.gender}</span>}
                                {p.employee_id && <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">{p.employee_id}</span>}
                              </div>
                              <div className="flex items-center gap-2 text-slate-400">
                                {p.phone && <span>{p.phone}</span>}
                                {p.boarding_pin && <span className="font-mono text-indigo-300">PIN {p.boarding_pin}</span>}
                              </div>
                            </div>
                            {(p.pickup_address || p.drop_address) && (
                              <div className="pl-5 text-[11px] text-slate-400">
                                {p.pickup_address || '—'} → {p.drop_address || '—'}
                              </div>
                            )}
                            {(p.actual_pickup_time || p.actual_drop_time || p.start_odometer != null || p.end_odometer != null) && (
                              <div className="pl-5 text-[10px] text-slate-500 space-x-2">
                                {p.actual_pickup_time && <span>Actual pickup: {new Date(p.actual_pickup_time).toLocaleString('en-IN')}</span>}
                                {p.actual_drop_time && <span>· Actual drop: {new Date(p.actual_drop_time).toLocaleString('en-IN')}</span>}
                                {(p.start_odometer != null || p.end_odometer != null) && (
                                  <span className="font-mono">
                                    · Odo: {p.start_odometer ?? '—'} → {p.end_odometer ?? '—'} km
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="text-xs text-slate-500">No passenger entries recorded.</div>
                    )}
                  </div>
                )}

                {selectedBooking.service_type === 'CARGO' && (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Cargo Items</h3>
                    {Array.isArray(selectedBooking.route_info?.cargo_items) && selectedBooking.route_info.cargo_items.length > 0 ? (
                      <div className="divide-y divide-slate-800/60">
                        {selectedBooking.route_info.cargo_items.map((c, idx) => (
                          <div key={idx} className="py-1.5 text-xs space-y-1">
                            <div className="flex items-center justify-between">
                              <div>
                                <span className="font-medium text-white">{c.material}</span>
                                {c.notes && <span className="ml-2 text-slate-400">({c.notes})</span>}
                              </div>
                              <div className="text-slate-300 font-mono">
                                {c.quantity ? `${c.quantity} pcs · ` : ''}{c.weight_kg ? `${c.weight_kg} kg` : ''}
                              </div>
                            </div>
                            {(c.pickup_address || c.drop_address) && (
                              <div className="text-[11px] text-slate-400">
                                {c.pickup_address || '—'} → {c.drop_address || '—'}
                              </div>
                            )}
                            {(c.actual_pickup_time || c.actual_drop_time || c.start_odometer != null || c.end_odometer != null) && (
                              <div className="text-[10px] text-slate-500 space-x-2">
                                {c.actual_pickup_time && <span>Actual pickup: {new Date(c.actual_pickup_time).toLocaleString('en-IN')}</span>}
                                {c.actual_drop_time && <span>· Actual drop: {new Date(c.actual_drop_time).toLocaleString('en-IN')}</span>}
                                {(c.start_odometer != null || c.end_odometer != null) && (
                                  <span className="font-mono">
                                    · Odo: {c.start_odometer ?? '—'} → {c.end_odometer ?? '—'} km
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (selectedBooking.route_info?.material || selectedBooking.route_info?.weight_kg) ? (
                      <div className="text-xs text-white">
                        {selectedBooking.route_info.material}
                        {selectedBooking.route_info.weight_kg ? ` · ${selectedBooking.route_info.weight_kg} kg` : ''}
                      </div>
                    ) : (
                      <div className="text-xs text-slate-500">No cargo items recorded.</div>
                    )}
                  </div>
                )}

                <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Assigned Duties</h3>
                      <p className="mt-1 text-[11px] text-slate-500">Each duty can have its own driver, vehicle, and schedule.</p>
                    </div>
                    {selectedBooking.status === 'CONFIRMED' && (
                      <button
                        type="button"
                        onClick={() => {
                          setAddDutyForm({
                            vehicle_id: '',
                            scheduled_start_time: toLocalDateTimeInput(selectedBooking.duty_start_time),
                            scheduled_end_time: toLocalDateTimeInput(selectedBooking.duty_end_time),
                          });
                          setShowAddDutyForm((current) => !current);
                        }}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20"
                      >
                        <Plus className="h-3.5 w-3.5" /> Add Duty
                      </button>
                    )}
                  </div>

                  {isBookingDutiesLoading ? (
                    <p className="text-xs text-slate-500">Loading duties…</p>
                  ) : bookingDuties.length ? (
                    <div className="space-y-2">
                      {bookingDuties.map((duty) => (
                        <div key={duty.id} className="grid grid-cols-1 gap-2 rounded-lg border border-slate-800/80 bg-slate-900/70 p-3 sm:grid-cols-4 sm:items-center">
                          <div>
                            <div className="font-mono text-xs text-white">{duty.duty_number}</div>
                            <div className="text-[10px] text-slate-500">{duty.status.replace(/_/g, ' ')}</div>
                          </div>
                          <div className="text-xs text-slate-300">{duty.driver?.full_name || 'Driver not assigned'}</div>
                          <div className="text-xs text-slate-300">{duty.vehicle?.registration_number || 'Vehicle not assigned'}</div>
                          <div className="text-[11px] text-slate-400">
                            {new Date(duty.scheduled_start_time).toLocaleString('en-IN')} – {new Date(duty.scheduled_end_time).toLocaleString('en-IN')}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500">No duties are linked to this booking yet.</p>
                  )}

                  {showAddDutyForm && selectedBooking.status === 'CONFIRMED' && (
                    <form
                      className="grid grid-cols-1 gap-3 border-t border-slate-800 pt-3 sm:grid-cols-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        addDutyMutation.mutate({ booking: selectedBooking, form: addDutyForm });
                      }}
                    >
                      <label className="space-y-1 text-[11px] text-slate-400 sm:col-span-2">
                        Vehicle
                        <select required value={addDutyForm.vehicle_id} onChange={(event) => setAddDutyForm({ ...addDutyForm, vehicle_id: event.target.value })} className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-white">
                          <option value="">Select vehicle</option>
                          {dutyVehicles.filter((vehicle) => vehicle.status !== 'DECOMMISSIONED').map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.registration_number} · {vehicle.make || vehicle.vehicle_type}</option>)}
                        </select>
                        <span className="block text-[10px] text-slate-500">Driver is auto-assigned from Vehicle–Driver Pairing for the scheduled start time.</span>
                      </label>
                      <label className="space-y-1 text-[11px] text-slate-400">
                        Scheduled start
                        <input required type="datetime-local" value={addDutyForm.scheduled_start_time} onChange={(event) => setAddDutyForm({ ...addDutyForm, scheduled_start_time: event.target.value })} className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-white" />
                      </label>
                      <label className="space-y-1 text-[11px] text-slate-400">
                        Scheduled end
                        <input required type="datetime-local" min={addDutyForm.scheduled_start_time || undefined} value={addDutyForm.scheduled_end_time} onChange={(event) => setAddDutyForm({ ...addDutyForm, scheduled_end_time: event.target.value })} className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-white" />
                      </label>
                      <div className="flex justify-end gap-2 sm:col-span-2">
                        <button type="button" onClick={() => setShowAddDutyForm(false)} className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800">Cancel</button>
                        <button type="submit" disabled={addDutyMutation.isPending} className="rounded-lg bg-cyan-700 px-3 py-2 text-xs font-semibold text-white hover:bg-cyan-600 disabled:opacity-50">
                          {addDutyMutation.isPending ? 'Creating…' : 'Create Duty'}
                        </button>
                      </div>
                    </form>
                  )}
                  {selectedBooking.status !== 'CONFIRMED' && (
                    <p className="text-[11px] text-slate-500">Additional duties can be added while the booking is confirmed and before it moves into progress.</p>
                  )}
                </section>

                {/* Vehicle & Driver Requirements */}
                {(Object.keys(selectedBooking.vehicle_requirements || {}).length > 0 ||
                  Object.keys(selectedBooking.driver_requirements || {}).length > 0) && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                    {Object.keys(selectedBooking.vehicle_requirements || {}).length > 0 && (
                      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-1.5">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Vehicle Requirements</h3>
                        {Object.entries(selectedBooking.vehicle_requirements).map(([k, v]) => (
                          <div key={k} className="flex justify-between">
                            <span className="text-slate-400 capitalize">{k.replace(/_/g, ' ')}</span>
                            <span className="text-white font-medium">{String(v)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {Object.keys(selectedBooking.driver_requirements || {}).length > 0 && (
                      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-1.5">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Driver Requirements</h3>
                        {Object.entries(selectedBooking.driver_requirements).map(([k, v]) => (
                          <div key={k} className="flex justify-between">
                            <span className="text-slate-400 capitalize">{k.replace(/_/g, ' ')}</span>
                            <span className="text-white font-medium">{String(v)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Multi-Stop Timeline */}
                {(selectedBooking.stops?.length || 0) > 0 && (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                      <MapPin className="h-3.5 w-3.5 text-cyan-400" />
                      Multi-Stop Waypoints ({selectedBooking.stops!.length})
                    </h3>
                    <div className="space-y-2">
                      {selectedBooking.stops!.map((st) => (
                        <div key={st.seq} className="flex items-start justify-between gap-3 rounded-lg border border-slate-800/80 bg-slate-900/50 p-2.5 text-xs">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-slate-500">#{st.seq}</span>
                              <span className={`font-semibold ${st.stop_type === 'PICKUP' ? 'text-emerald-400' : 'text-blue-400'}`}>
                                {st.stop_type}
                              </span>
                              <span className="text-white font-medium">{st.address}</span>
                            </div>
                            {(st.contact_name || st.contact_phone || st.employee_id) && (
                              <div className="text-[11px] text-slate-400">
                                {st.contact_name}{st.employee_id ? ` (${st.employee_id})` : ''}{st.contact_phone ? ` · ${st.contact_phone}` : ''}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {st.boarding_pin && (
                              <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300">
                                PIN {st.boarding_pin}
                              </span>
                            )}
                            <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                              {st.status || 'PENDING'}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Custom fields */}
                {selectedBooking.custom_fields && Object.keys(selectedBooking.custom_fields).length > 0 && (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">Custom Fields</span>
                      {selectedBooking.schema_name && (
                        <span className="text-[11px] text-cyan-400">{selectedBooking.schema_name}</span>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      {Object.entries(selectedBooking.custom_fields).map(([k, v]) => (
                        <div key={k}>
                          <span className="text-slate-400">{k}: </span>
                          <span className="text-white font-medium">{String(v)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex justify-end gap-3 pt-3 border-t border-slate-800">
                  {selectedBooking.status === 'CONFIRMED' && canEditBookings && (
                    <button
                      onClick={() => openAmendment(selectedBooking)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2 text-sm font-medium text-amber-300 hover:bg-amber-500/20 transition"
                    >
                      <FileCheck className="h-4 w-4" />
                      Amend
                    </button>
                  )}
                  {selectedBooking.status !== 'COMPLETED' && selectedBooking.status !== 'CANCELLED' && (
                    <button
                      onClick={() => { setCancelConfirm(selectedBooking); setSelectedBooking(null); }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-sm font-medium text-rose-400 hover:bg-rose-500/20 transition"
                    >
                      <Ban className="h-4 w-4" />
                      Cancel
                    </button>
                  )}
                  <button
                    onClick={() => setSelectedBooking(null)}
                    className="rounded-lg bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-600 transition"
                  >
                    Close
                  </button>
                </div>
          </div>
        </div>
      )}

    </>
  );
}
