import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Gauge, Navigation, Pencil, Radio, Search, Truck, WifiOff } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { RowActionsMenu } from '../../components/RowActionsMenu';
import type { DispatchBoardItem, Trip, Vehicle } from '../../types';

type GpsFilter = 'all' | 'fitted' | 'missing';

interface DispatchBoardResponse {
  lanes: Record<string, DispatchBoardItem[]>;
}

export function GpsDevicesPage() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<GpsFilter>('all');

  const [editingVehicle, setEditingVehicle] = useState<Vehicle | null>(null);
  const [gpsDeviceId, setGpsDeviceId] = useState('');
  const [fastagId, setFastagId] = useState('');
  const [formError, setFormError] = useState('');

  const { data: vehicles = [], isLoading } = useQuery({
    queryKey: ['vehicles'],
    queryFn: () => apiClient<Vehicle[]>('/api/v1/vehicles'),
  });

  const { data: boardData } = useQuery({
    queryKey: ['dispatch-board'],
    queryFn: () => apiClient<DispatchBoardResponse>('/api/v1/dispatch/board'),
  });

  const { data: trips = [] } = useQuery({
    queryKey: ['trips', 'tracking'],
    queryFn: () => apiClient<Trip[]>('/api/v1/trips?limit=100'),
  });

  const activeDutyByVehicle = useMemo(() => {
    const map = new Map<string, DispatchBoardItem>();
    if (!boardData?.lanes) return map;
    Object.values(boardData.lanes).forEach((items) => {
      items.forEach((duty) => {
        if (duty.vehicle_id && duty.status !== 'DUTY_COMPLETED') {
          map.set(duty.vehicle_id, duty);
        }
      });
    });
    return map;
  }, [boardData]);

  const activeTripByVehicle = useMemo(() => {
    const map = new Map<string, Trip>();
    trips.forEach((t) => {
      if (!map.has(t.vehicle_id) || t.status === 'IN_TRANSIT') {
        map.set(t.vehicle_id, t);
      }
    });
    return map;
  }, [trips]);

  const updateMutation = useMutation({
    mutationFn: ({ id, gps_device_id, fastag_id }: { id: string; gps_device_id?: string; fastag_id?: string }) =>
      apiClient<Vehicle>(`/api/v1/vehicles/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          gps_device_id: gps_device_id || '',
          fastag_id: fastag_id || '',
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vehicles'] });
      toast.success('GPS & FASTag configuration saved');
      setEditingVehicle(null);
      setFormError('');
    },
    onError: (err: unknown) => {
      setFormError(err instanceof Error ? err.message : 'Failed to update GPS configuration');
    },
  });

  const openEdit = (v: Vehicle) => {
    setEditingVehicle(v);
    setGpsDeviceId(v.gps_device_id || '');
    setFastagId(v.fastag_id || '');
    setFormError('');
  };

  const filteredVehicles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return vehicles.filter((v) => {
      const hasGps = Boolean(v.gps_device_id?.trim());
      if (filter === 'fitted' && !hasGps) return false;
      if (filter === 'missing' && hasGps) return false;
      if (!q) return true;
      return [v.registration_number, v.gps_device_id, v.fastag_id, v.make, v.model, v.vehicle_type]
        .filter(Boolean)
        .some((val) => String(val).toLowerCase().includes(q));
    });
  }, [vehicles, filter, search]);

  const fittedCount = vehicles.filter((v) => Boolean(v.gps_device_id?.trim())).length;
  const missingCount = vehicles.length - fittedCount;
  const onTripCount = vehicles.filter((v) => activeTripByVehicle.get(v.id)?.status === 'IN_TRANSIT').length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2.5">
            <Radio className="h-6 w-6 text-cyan-400" />
            GPS Devices &amp; Telemetry
          </h1>
          <p className="text-sm text-slate-400">
            Manage vehicle GPS tracker IMEIs, FASTag IDs, and active tracking status across your fleet.
          </p>
        </div>
        <Link
          to="/tracking/live"
          className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-500 transition"
        >
          <Navigation className="h-4 w-4" />
          Open Live Map
        </Link>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Total Fleet</p>
          <p className="mt-2 text-2xl font-bold text-white">{vehicles.length}</p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-400">GPS Fitted</p>
          <p className="mt-2 text-2xl font-bold text-emerald-400">{fittedCount}</p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Missing GPS Hardware</p>
          <p className="mt-2 text-2xl font-bold text-amber-400">{missingCount}</p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Active On Trip</p>
          <p className="mt-2 text-2xl font-bold text-cyan-400">{onTripCount}</p>
        </div>
      </div>

      {/* Search & Filter */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2 flex-1 max-w-md">
          <Search className="h-4 w-4 text-slate-500" />
          <input
            type="text"
            placeholder="Search registration #, GPS IMEI, FASTag, or make..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none"
          />
        </div>
        <div className="flex items-center gap-2">
          {([
            { id: 'all', label: 'All Vehicles' },
            { id: 'fitted', label: 'GPS Fitted' },
            { id: 'missing', label: 'Missing GPS' },
          ] as { id: GpsFilter; label: string }[]).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                filter === tab.id
                  ? 'bg-navy-600 text-white'
                  : 'border border-slate-800 bg-slate-900/60 text-slate-400 hover:bg-slate-800 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/40">
        <table className="w-full text-left text-sm text-slate-300">
          <thead className="bg-slate-800/80 text-xs uppercase text-slate-400">
            <tr>
              <th className="px-5 py-4 font-semibold">Vehicle</th>
              <th className="px-5 py-4 font-semibold">GPS Device IMEI / ID</th>
              <th className="px-5 py-4 font-semibold">FASTag ID</th>
              <th className="px-5 py-4 font-semibold">Live Trip / Duty</th>
              <th className="px-5 py-4 font-semibold">Odometer</th>
              <th className="px-5 py-4 font-semibold text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {isLoading ? (
              <tr>
                <td colSpan={6} className="px-5 py-8 text-center text-xs text-slate-400">
                  Loading fleet telemetry...
                </td>
              </tr>
            ) : filteredVehicles.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-5 py-10 text-center text-xs text-slate-400">
                  No vehicles match the current GPS filter.
                </td>
              </tr>
            ) : (
              filteredVehicles.map((v) => {
                const activeDuty = activeDutyByVehicle.get(v.id);
                const latestTrip = activeTripByVehicle.get(v.id);
                const hasGps = Boolean(v.gps_device_id?.trim());
                return (
                  <tr key={v.id} className="hover:bg-slate-800/30 transition">
                    <td className="px-5 py-4">
                      <div className="flex items-center gap-2 font-mono font-bold text-white">
                        <Truck className="h-4 w-4 text-slate-400" />
                        {v.registration_number}
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">
                        {v.custom_vehicle_type || v.vehicle_type.replace(/_/g, ' ')}
                        {v.make ? ` · ${v.make} ${v.model || ''}` : ''}
                      </div>
                    </td>
                    <td className="px-5 py-4">
                      {hasGps ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-xs font-semibold text-emerald-300">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {v.gps_device_id}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-300">
                          <WifiOff className="h-3.5 w-3.5" />
                          Not Fitted
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-4 font-mono text-xs text-slate-300">
                      {v.fastag_id || <span className="text-slate-500">—</span>}
                    </td>
                    <td className="px-5 py-4 text-xs">
                      {latestTrip ? (
                        <Link
                          to={`/tracking/live?tripId=${latestTrip.id}`}
                          className="inline-flex items-center gap-1.5 font-mono font-semibold text-cyan-400 hover:underline"
                        >
                          <Navigation className="h-3.5 w-3.5" />
                          {latestTrip.trip_number} ({latestTrip.status.replace(/_/g, ' ')})
                        </Link>
                      ) : activeDuty ? (
                        <span className="font-mono text-slate-300">
                          {activeDuty.duty_number} ({activeDuty.status})
                        </span>
                      ) : (
                        <span className="text-slate-500">{v.status}</span>
                      )}
                    </td>
                    <td className="px-5 py-4 font-mono text-xs text-slate-300">
                      <span className="inline-flex items-center gap-1">
                        <Gauge className="h-3.5 w-3.5 text-slate-400" />
                        {Number(v.odometer_km || 0).toLocaleString('en-IN')} km
                      </span>
                    </td>
                    <td className="px-5 py-4 text-right">
                      <RowActionsMenu
                        items={[
                          {
                            key: 'configure',
                            label: 'Configure GPS & FASTag',
                            icon: <Pencil className="h-3.5 w-3.5" />,
                            onClick: () => openEdit(v),
                          },
                        ]}
                      />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Configure GPS Modal */}
      <FormModal
        isOpen={Boolean(editingVehicle)}
        onClose={() => setEditingVehicle(null)}
        size="compact"
        title="Configure GPS & FASTag"
        subtitle={editingVehicle ? `${editingVehicle.registration_number} · ${editingVehicle.vehicle_type.replace(/_/g, ' ')}` : undefined}
        error={formError}
        onSubmit={(e) => {
          e.preventDefault();
          if (!editingVehicle) return;
          updateMutation.mutate({
            id: editingVehicle.id,
            gps_device_id: gpsDeviceId.trim().toUpperCase(),
            fastag_id: fastagId.trim().toUpperCase(),
          });
        }}
        footer={
          <>
            <button
              type="button"
              onClick={() => setEditingVehicle(null)}
              className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={updateMutation.isPending}
              className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition"
            >
              {updateMutation.isPending ? 'Saving...' : 'Save Hardware IDs'}
            </button>
          </>
        }
      >
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">GPS Device IMEI / Tracker ID</label>
          <input
            type="text"
            placeholder="e.g. GPS-TRACK-9988"
            value={gpsDeviceId}
            onChange={(e) => setGpsDeviceId(e.target.value.toUpperCase())}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">FASTag ID / Barcode</label>
          <input
            type="text"
            placeholder="e.g. 34161FA123456"
            value={fastagId}
            onChange={(e) => setFastagId(e.target.value.toUpperCase())}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
          />
        </div>
      </FormModal>
    </div>
  );
}
