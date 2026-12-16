import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Play, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, fetchAllPages } from '../../lib/api';
import { CsvImportProgressOverlay } from '../../components/CsvImportProgressOverlay';
import { FormModal } from '../../components/FormModal';
import type { Customer, OrganisationService, Vehicle } from '../../types';
import { SearchableSelect } from '../../components/SearchableSelect';

interface ShiftRosterItem {
  id: string;
  customer_id: string;
  operating_unit_id?: string | null;
  route_code: string;
  route_name: string;
  booking_type: string;
  shift_label: string;
  shift_time: string;
  duration_minutes: number;
  weekdays: number[];
  pickup_address: string;
  drop_address: string;
  default_vehicle_id?: string | null;
  escort_required: boolean;
  active: boolean;
}

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function RecurringRostersModal({
  isOpen,
  onClose,
  customers,
  canCreateRosters,
  canEditRosters,
  canGenerateBookings,
}: {
  isOpen: boolean;
  onClose: () => void;
  customers: Customer[];
  canCreateRosters: boolean;
  canEditRosters: boolean;
  canGenerateBookings: boolean;
}) {
  const queryClient = useQueryClient();
  const [daysAhead, setDaysAhead] = useState(7);
  const [startDate, setStartDate] = useState(() => {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
    return local.toISOString().split('T')[0];
  });
  const [overrideVehicleId, setOverrideVehicleId] = useState('');
  const [showCsvImport, setShowCsvImport] = useState(false);
  const [csvCustomerId, setCsvCustomerId] = useState('');
  const [csvBookingType, setCsvBookingType] = useState('ETS');
  const [csvText, setCsvText] = useState('');

  const { data: rosters = [], isLoading } = useQuery({
    queryKey: ['rosters'],
    queryFn: () => fetchAllPages<ShiftRosterItem>('/api/v1/rosters?active_only=false', 200, 100),
    enabled: isOpen,
  });

  const { data: csvServices = [] } = useQuery({
    queryKey: ['organisation-services', 'active', csvCustomerId],
    queryFn: () => apiClient<OrganisationService[]>(`/api/v1/services?active_only=true&client_id=${encodeURIComponent(csvCustomerId)}`),
    enabled: isOpen && showCsvImport && Boolean(csvCustomerId),
  });

  const { data: vehicles = [] } = useQuery({
    queryKey: ['vehicles'],
    queryFn: () => apiClient<Vehicle[]>('/api/v1/vehicles'),
    enabled: isOpen,
  });

  const customerNames = new Map(customers.map((c) => [c.id, c.name]));

  const generateMutation = useMutation({
    mutationFn: ({ rosterId, vehicleId }: { rosterId: string; vehicleId?: string }) =>
      apiClient<{ created_count: number; skipped_count: number }>(`/api/v1/rosters/${rosterId}/generate-duties`, {
        method: 'POST',
        body: JSON.stringify({
          start_date: startDate,
          days_ahead: daysAhead,
          ...(vehicleId ? { vehicle_id: vehicleId } : {}),
        }),
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      toast.success(`Generated ${res.created_count} duty/booking(s) (${res.skipped_count} already existed)`);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) =>
      apiClient(`/api/v1/rosters/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rosters'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const csvMutation = useMutation({
    mutationFn: () =>
      apiClient<{ created_rosters: number; updated_rosters: number; total_stops: number }>('/api/v1/rosters/import-csv', {
        method: 'POST',
        body: JSON.stringify({
          customer_id: csvCustomerId,
          csv_text: csvText,
          default_booking_type: csvBookingType || 'ETS',
          update_existing: true,
        }),
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['rosters'] });
      setShowCsvImport(false);
      setCsvText('');
      toast.success(`Imported ${res.created_rosters} new, ${res.updated_rosters} updated roster(s) (${res.total_stops} stops)`);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const handleCsvFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => setCsvText(String(ev.target?.result || ''));
    reader.readAsText(file);
  };

  return (
    <>
    <FormModal
      isOpen={isOpen}
      onClose={onClose}
      locked={csvMutation.isPending}
      size="wide"
      title="Recurring Shift Rosters"
      subtitle="Create rosters from New Booking Request ('Make this a Recurring Roster') or import CSV, then generate daily bookings & duties."
      headerActions={canCreateRosters ? (
        <button
          type="button"
          onClick={() => setShowCsvImport((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
        >
          <Upload className="h-3.5 w-3.5" />
          {showCsvImport ? 'Hide CSV Import' : 'Import Roster CSV'}
        </button>
      ) : undefined}
      footer={
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500"
        >
          Close
        </button>
      }
    >
      {showCsvImport && canCreateRosters && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="mb-1 block text-slate-400">Client *</label>
              <SearchableSelect
                value={csvCustomerId}
                onChange={(e) => setCsvCustomerId(e.target.value)}
                className="w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-2 text-white"
              >
                <option value="">Select client...</option>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </SearchableSelect>
            </div>
            <div>
              <label className="mb-1 block text-slate-400">Default Service Code</label>
              <SearchableSelect
                value={csvBookingType}
                onChange={(e) => setCsvBookingType(e.target.value)}
                className="w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-2 text-white"
              >
                <option value="ETS">ETS</option>
                {csvServices.map((s) => (
                  <option key={s.id} value={s.code}>{s.name} ({s.code})</option>
                ))}
              </SearchableSelect>
            </div>
            <div>
              <label className="mb-1 block text-slate-400">Upload CSV File</label>
              <input type="file" accept=".csv,text/csv" onChange={handleCsvFile} className="w-full text-xs text-slate-300" />
            </div>
          </div>
          <textarea
            rows={4}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            placeholder="route_code,route_name,shift_time,weekdays,stop_type,address,drop_address,employee_name,phone"
            className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 font-mono text-xs text-white"
          />
          <div className="flex justify-end">
            <button
              type="button"
              disabled={!csvCustomerId || csvText.trim().length < 10 || csvMutation.isPending}
              onClick={() => csvMutation.mutate()}
              className="rounded-lg bg-cyan-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              {csvMutation.isPending ? 'Importing...' : 'Run CSV Import'}
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/50 px-3.5 py-2.5 text-xs">
        <span className="text-slate-300">Duty Generation Window:</span>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-white"
          />
          <SearchableSelect
            value={daysAhead}
            onChange={(e) => setDaysAhead(Number(e.target.value))}
            className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-white"
          >
            <option value={1}>1 day</option>
            <option value={7}>7 days</option>
            <option value={14}>14 days</option>
            <option value={30}>30 days</option>
          </SearchableSelect>
          <SearchableSelect
            value={overrideVehicleId}
            onChange={(e) => setOverrideVehicleId(e.target.value)}
            className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-white"
          >
            <option value="">Use roster default vehicle (if set)</option>
            {vehicles.map((v) => (
              <option key={v.id} value={v.id}>
                {v.registration_number} ({v.vehicle_type})
              </option>
            ))}
          </SearchableSelect>
        </div>
      </div>

      {isLoading ? (
        <div className="py-8 text-center text-xs text-slate-400">Loading recurring rosters...</div>
      ) : rosters.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-400">
          <CalendarClock className="mx-auto mb-2 h-7 w-7 text-slate-600" />
          No recurring shift rosters yet. Check &ldquo;Make this a Recurring Roster&rdquo; inside New Booking Request to create one.
        </div>
      ) : (
        <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-950/40">
          {rosters.map((r) => (
            <div key={r.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 text-xs">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-bold text-white">{r.route_code}</span>
                  <span className="text-slate-200 font-medium">{r.route_name}</span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">{r.booking_type}</span>
                  <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-indigo-300">{r.shift_label} ({r.shift_time})</span>
                </div>
                <div className="text-slate-400">
                  {customerNames.get(r.customer_id) || 'Client'} · {r.pickup_address} {'->'} {r.drop_address}
                </div>
                <div className="text-[11px] text-slate-500">
                  Days: {r.weekdays.map((d) => WEEKDAY_LABELS[d] ?? d).join(', ')}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {canEditRosters && <button
                  type="button"
                  onClick={() => toggleMutation.mutate({ id: r.id, active: !r.active })}
                  className={`rounded-lg border px-2.5 py-1 font-semibold ${
                    r.active
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : 'border-slate-700 bg-slate-800 text-slate-400'
                  }`}
                >
                  {r.active ? 'Active' : 'Paused'}
                </button>}
                {canGenerateBookings && <button
                  type="button"
                  disabled={!r.active || generateMutation.isPending || (!r.default_vehicle_id && !overrideVehicleId)}
                  title={!r.default_vehicle_id && !overrideVehicleId ? 'Select a vehicle above to generate duties' : undefined}
                  onClick={() => generateMutation.mutate({ rosterId: r.id, vehicleId: overrideVehicleId || undefined })}
                  className="inline-flex items-center gap-1 rounded-lg bg-navy-600 px-3 py-1 font-semibold text-white hover:bg-navy-500 disabled:opacity-40"
                >
                  <Play className="h-3 w-3" />
                  Generate Duties
                </button>}
              </div>
            </div>
          ))}
        </div>
      )}
    </FormModal>
    <CsvImportProgressOverlay
      active={isOpen && csvMutation.isPending}
      title="Importing Shift Rosters CSV"
      subtitle="Processing roster routes & employee stops"
      stages={[
        'Parsing shift roster CSV rows...',
        'Validating customer, stops, and schedule...',
        'Saving recurring rosters to database...',
      ]}
    />
    </>
  );
}
