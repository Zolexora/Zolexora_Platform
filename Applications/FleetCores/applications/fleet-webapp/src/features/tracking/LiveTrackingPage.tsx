import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ExternalLink,
  LocateFixed,
  MapPin,
  Navigation,
  Plus,
  RefreshCw,
  Search,
  Share2,
  Truck,
  User,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { TripLiveMapCard } from '../../components/TripLiveMapCard';
import { useOpsWebSocket } from '../../hooks/useOpsWebSocket';
import type { DispatchBoardItem, Trip, TripEvent, Vehicle } from '../../types';
import { SearchableSelect } from '../../components/SearchableSelect';

interface DispatchBoardResponse {
  organisation_id: string;
  total_active: number;
  lanes: Record<string, DispatchBoardItem[]>;
}

type FilterMode = 'active' | 'in_transit' | 'all';

const EVENT_TYPE_OPTIONS = [
  { value: 'GPS_PING', label: 'GPS Ping' },
  { value: 'CHECKPOINT', label: 'Checkpoint Passed' },
  { value: 'ARRIVED_PICKUP', label: 'Arrived at Pickup' },
  { value: 'IN_TRANSIT', label: 'In Transit Update' },
  { value: 'DELAY', label: 'Traffic / Operational Delay' },
  { value: 'ARRIVED_DROP', label: 'Arrived at Drop' },
];

function statusPillClass(status: string): string {
  switch (status) {
    case 'IN_PROGRESS':
    case 'IN_TRANSIT':
      return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300';
    case 'STARTED':
    case 'ARRIVED_PICKUP':
    case 'ARRIVED_DROP':
      return 'border-indigo-500/40 bg-indigo-500/15 text-indigo-300';
    case 'TRIP_COMPLETED':
    case 'DUTY_COMPLETED':
      return 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300';
    default:
      return 'border-slate-700 bg-slate-800 text-slate-300';
  }
}

export function LiveTrackingPage() {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const vehicleIdParam = searchParams.get('vehicleId');
  const tripIdParam = searchParams.get('tripId');

  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('active');
  const [selectedTripId, setSelectedTripId] = useState<string>(tripIdParam || '');

  // Log GPS / Milestone Ping Modal state
  const [isPingOpen, setIsPingOpen] = useState(false);
  const [pingType, setPingType] = useState('GPS_PING');
  const [pingLat, setPingLat] = useState('');
  const [pingLng, setPingLng] = useState('');
  const [pingNotes, setPingNotes] = useState('');
  const [pingError, setPingError] = useState('');

  const [wsPollInterval, setWsPollInterval] = useState<number | false>(15_000);

  const { data: boardData, refetch: refetchBoard, isFetching: boardFetching } = useQuery({
    queryKey: ['dispatch-board'],
    queryFn: () => apiClient<DispatchBoardResponse>('/api/v1/dispatch/board'),
    refetchInterval: wsPollInterval,
  });

  const { data: trips = [], refetch: refetchTrips, isFetching: tripsFetching } = useQuery({
    queryKey: ['trips', 'tracking', filterMode],
    queryFn: () =>
      apiClient<Trip[]>(
        filterMode === 'all' ? '/api/v1/trips?limit=500' : '/api/v1/trips?status=IN_TRANSIT&limit=500',
      ),
    refetchInterval: wsPollInterval,
  });

  const { data: vehicles = [] } = useQuery({
    queryKey: ['vehicles'],
    queryFn: () => apiClient<Vehicle[]>('/api/v1/vehicles'),
  });

  const dutyById = useMemo(() => {
    const map = new Map<string, DispatchBoardItem>();
    if (!boardData?.lanes) return map;
    Object.values(boardData.lanes).forEach((laneItems) => {
      laneItems.forEach((d) => map.set(d.id, d));
    });
    return map;
  }, [boardData]);

  const vehicleById = useMemo(() => {
    const map = new Map<string, Vehicle>();
    vehicles.forEach((v) => map.set(v.id, v));
    return map;
  }, [vehicles]);

  const enrichedTrips = useMemo(() => {
    return trips.map((trip) => ({
      trip,
      duty: dutyById.get(trip.duty_id),
      vehicle: vehicleById.get(trip.vehicle_id),
    }));
  }, [trips, dutyById, vehicleById]);

  const filteredTrips = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enrichedTrips.filter(({ trip, duty, vehicle }) => {
      if (filterMode === 'in_transit' && trip.status !== 'IN_TRANSIT') return false;
      if (filterMode === 'active' && (trip.status === 'TRIP_COMPLETED' || trip.status === 'CANCELLED')) return false;
      if (!q) return true;
      return [
        trip.trip_number,
        duty?.duty_number,
        duty?.booking_number,
        duty?.customer_name,
        duty?.driver_name,
        duty?.vehicle_registration,
        vehicle?.registration_number,
        vehicle?.gps_device_id,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [enrichedTrips, filterMode, search]);

  useEffect(() => {
    if (tripIdParam && trips.some((t) => t.id === tripIdParam)) {
      setSelectedTripId(tripIdParam);
      return;
    }
    if (vehicleIdParam) {
      const match = trips.find((t) => t.vehicle_id === vehicleIdParam && t.status === 'IN_TRANSIT')
        || trips.find((t) => t.vehicle_id === vehicleIdParam);
      if (match) {
        setSelectedTripId(match.id);
        return;
      }
    }
    if (!selectedTripId && filteredTrips.length > 0) {
      setSelectedTripId(filteredTrips[0].trip.id);
    } else if (selectedTripId && !trips.some((t) => t.id === selectedTripId) && filteredTrips.length > 0) {
      setSelectedTripId(filteredTrips[0].trip.id);
    }
  }, [tripIdParam, vehicleIdParam, trips, filteredTrips, selectedTripId]);

  const selected = useMemo(
    () => enrichedTrips.find((item) => item.trip.id === selectedTripId) || filteredTrips[0] || null,
    [enrichedTrips, filteredTrips, selectedTripId],
  );

  const { wsConnected } = useOpsWebSocket({
    invalidateKeys: [['dispatch-board'], ['trips'], ['trip-events']],
  });

  useEffect(() => {
    setWsPollInterval(wsConnected ? false : 15_000);
  }, [wsConnected]);

  const pingMutation = useMutation({
    mutationFn: () => {
      if (!selected) throw new Error('No trip selected');
      const lat = pingLat.trim() ? Number(pingLat) : undefined;
      const lng = pingLng.trim() ? Number(pingLng) : undefined;
      if (lat !== undefined && (Number.isNaN(lat) || lat < -90 || lat > 90)) {
        throw new Error('Latitude must be between -90 and 90');
      }
      if (lng !== undefined && (Number.isNaN(lng) || lng < -180 || lng > 180)) {
        throw new Error('Longitude must be between -180 and 180');
      }
      return apiClient<TripEvent>(`/api/v1/trips/${selected.trip.id}/events`, {
        method: 'POST',
        body: JSON.stringify({
          event_type: pingType,
          latitude: lat,
          longitude: lng,
          notes: pingNotes.trim() || undefined,
        }),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['trip-events', selected?.trip.id] });
      toast.success('Tracking event logged');
      setIsPingOpen(false);
      setPingNotes('');
      setPingError('');
    },
    onError: (err: unknown) => {
      setPingError(err instanceof Error ? err.message : 'Failed to log tracking event');
    },
  });

  const handleShareLink = async (tripId: string, openTab = false) => {
    try {
      const res = await apiClient<{ share_token: string }>(`/api/v1/trips/${tripId}/share-link`, {
        method: 'POST',
      });
      const url = `${window.location.origin}/t/${res.share_token}`;
      if (openTab) {
        window.open(url, '_blank', 'noopener,noreferrer');
        return;
      }
      await navigator.clipboard?.writeText(url);
      toast.success('Public live tracking link copied to clipboard');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Unable to generate tracking link');
    }
  };

  const fillBrowserLocation = () => {
    if (!navigator.geolocation) {
      setPingError('Browser geolocation is unavailable in this session');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPingLat(pos.coords.latitude.toFixed(6));
        setPingLng(pos.coords.longitude.toFixed(6));
        setPingError('');
      },
      (geoErr) => {
        setPingError(geoErr.message || 'Unable to read current coordinates');
      },
    );
  };

  const inTransitCount = trips.filter((t) => t.status === 'IN_TRANSIT').length;
  const completedCount = trips.filter((t) => t.status === 'TRIP_COMPLETED').length;
  const gpsFittedCount = vehicles.filter((v) => Boolean(v.gps_device_id?.trim())).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2.5">
            <Navigation className="h-6 w-6 text-cyan-400" />
            Live GPS &amp; Trip Tracking
          </h1>
          <p className="text-sm text-slate-400">
            Real-time trip coordinates, GPS breadcrumb trail, and shareable public tracking links.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <div
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${
              wsConnected
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-slate-700 bg-slate-800 text-slate-400'
            }`}
          >
            <span className={`h-2 w-2 rounded-full ${wsConnected ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
            {wsConnected ? 'WebSocket Live' : 'REST Polling (10s)'}
          </div>
          <button
            type="button"
            onClick={() => {
              refetchBoard();
              refetchTrips();
              if (selected) {
                queryClient.invalidateQueries({ queryKey: ['trip-events', selected.trip.id] });
              }
            }}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-semibold text-slate-200 hover:bg-slate-700 transition"
          >
            <RefreshCw className={`h-4 w-4 ${boardFetching || tripsFetching ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Live In Transit</p>
          <p className="mt-2 text-2xl font-bold text-emerald-400">{inTransitCount}</p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Total Tracked Trips</p>
          <p className="mt-2 text-2xl font-bold text-white">{trips.length}</p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-400">GPS-Equipped Fleet</p>
          <p className="mt-2 text-2xl font-bold text-cyan-400">
            {gpsFittedCount} <span className="text-xs font-normal text-slate-400">/ {vehicles.length}</span>
          </p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Completed Trips</p>
          <p className="mt-2 text-2xl font-bold text-slate-200">{completedCount}</p>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2 flex-1 max-w-md">
          <Search className="h-4 w-4 text-slate-500" />
          <input
            type="text"
            placeholder="Search trip #, duty #, vehicle, driver, or GPS ID..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none"
          />
        </div>
        <div className="flex items-center gap-2">
          {([
            { id: 'active', label: 'Active Trips' },
            { id: 'in_transit', label: 'In Transit Only' },
            { id: 'all', label: 'All History' },
          ] as { id: FilterMode; label: string }[]).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterMode(tab.id)}
              className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                filterMode === tab.id
                  ? 'bg-navy-600 text-white'
                  : 'border border-slate-800 bg-slate-900/60 text-slate-400 hover:bg-slate-800 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Master-Detail View */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Trip List */}
        <div className="lg:col-span-5 space-y-3 max-h-[680px] overflow-y-auto pr-1">
          {filteredTrips.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-8 text-center text-sm text-slate-400">
              No trips match this filter. Start a trip from the Dispatch Board to track live GPS pings here.
            </div>
          ) : (
            filteredTrips.map(({ trip, duty, vehicle }) => {
              const isSelected = selected?.trip.id === trip.id;
              return (
                <div
                  key={trip.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedTripId(trip.id)}
                  onKeyDown={(e) => e.key === 'Enter' && setSelectedTripId(trip.id)}
                  className={`cursor-pointer rounded-2xl border p-4 transition space-y-2.5 ${
                    isSelected
                      ? 'border-cyan-500 bg-slate-900 shadow-lg'
                      : 'border-slate-800 bg-slate-900/60 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm font-bold text-white">{trip.trip_number}</span>
                        {duty?.duty_number && (
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                            {duty.duty_number}
                          </span>
                        )}
                      </div>
                      {duty?.customer_name && (
                        <p className="text-xs text-slate-400 mt-0.5">{duty.customer_name}</p>
                      )}
                    </div>
                    <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${statusPillClass(trip.status)}`}>
                      {trip.status.replace(/_/g, ' ')}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300">
                    <span className="inline-flex items-center gap-1 font-mono">
                      <Truck className="h-3.5 w-3.5 text-slate-400" />
                      {vehicle?.registration_number || duty?.vehicle_registration || 'Vehicle'}
                    </span>
                    {vehicle?.gps_device_id && (
                      <span className="inline-flex items-center gap-1 rounded bg-cyan-500/10 border border-cyan-500/20 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                        GPS: {vehicle.gps_device_id}
                      </span>
                    )}
                    {duty?.driver_name && (
                      <span className="inline-flex items-center gap-1">
                        <User className="h-3.5 w-3.5 text-slate-400" />
                        {duty.driver_name}
                      </span>
                    )}
                  </div>

                  {(duty?.pickup_address || duty?.drop_address) && (
                    <div className="flex items-start gap-1.5 text-xs text-slate-400">
                      <MapPin className="h-3.5 w-3.5 text-slate-500 mt-0.5 shrink-0" />
                      <span className="line-clamp-1">
                        {duty.pickup_address || 'Pickup'} → {duty.drop_address || 'Drop'}
                      </span>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Right: Live Map & GPS Timeline */}
        <div className="lg:col-span-7">
          {!selected ? (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-12 text-center text-sm text-slate-400">
              Select a trip on the left to inspect its live map coordinates and GPS event trail.
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 overflow-hidden">
              {/* Inspector Header */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 p-5">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-mono text-lg font-bold text-white">{selected.trip.trip_number}</h2>
                    <span className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${statusPillClass(selected.trip.status)}`}>
                      {selected.trip.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-1">
                    {selected.vehicle?.registration_number || selected.duty?.vehicle_registration || 'Assigned Vehicle'}
                    {selected.vehicle?.gps_device_id ? ` · Tracker ${selected.vehicle.gps_device_id}` : ' · Mobile App GPS'}
                    {selected.duty?.driver_name ? ` · ${selected.duty.driver_name}` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleShareLink(selected.trip.id, false)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    Copy Live Link
                  </button>
                  <button
                    type="button"
                    onClick={() => handleShareLink(selected.trip.id, true)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Public View
                  </button>
                  {selected.trip.status === 'IN_TRANSIT' && (
                    <button
                      type="button"
                      onClick={() => {
                        setPingError('');
                        setIsPingOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-navy-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-navy-500 transition"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Log GPS Ping
                    </button>
                  )}
                </div>
              </div>

              <div className="p-5">
                <TripLiveMapCard
                  tripId={selected.trip.id}
                  tripNumber={selected.trip.trip_number}
                  refetchIntervalMs={wsConnected ? false : 10_000}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Log GPS / Milestone Modal */}
      <FormModal
        isOpen={isPingOpen && Boolean(selected)}
        onClose={() => setIsPingOpen(false)}
        size="compact"
        title="Log GPS / Milestone Ping"
        subtitle={selected ? `Trip ${selected.trip.trip_number}` : undefined}
        error={pingError}
        onSubmit={(e) => {
          e.preventDefault();
          pingMutation.mutate();
        }}
        footer={
          <>
            <button
              type="button"
              onClick={() => setIsPingOpen(false)}
              className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={pingMutation.isPending}
              className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition"
            >
              {pingMutation.isPending ? 'Recording...' : 'Record Event'}
            </button>
          </>
        }
      >
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">Event Type</label>
          <SearchableSelect
            value={pingType}
            onChange={(e) => setPingType(e.target.value)}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
          >
            {EVENT_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </SearchableSelect>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-400">Coordinates (optional for milestones)</span>
          <button
            type="button"
            onClick={fillBrowserLocation}
            className="inline-flex items-center gap-1 text-xs font-medium text-cyan-400 hover:underline"
          >
            <LocateFixed className="h-3.5 w-3.5" />
            Use Current Location
          </button>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Latitude</label>
            <input
              type="number"
              step="any"
              placeholder="e.g. 19.076090"
              value={pingLat}
              onChange={(e) => setPingLat(e.target.value)}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-sm text-white focus:border-navy-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Longitude</label>
            <input
              type="number"
              step="any"
              placeholder="e.g. 72.877426"
              value={pingLng}
              onChange={(e) => setPingLng(e.target.value)}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-sm text-white focus:border-navy-500 focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">Notes</label>
          <textarea
            rows={2}
            placeholder="Checkpoint name, toll plaza, or dispatch remark..."
            value={pingNotes}
            onChange={(e) => setPingNotes(e.target.value)}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
          />
        </div>
      </FormModal>
    </div>
  );
}
