import { useEffect, useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  RefreshCw,
  Truck,
  User,
  MapPin,
  Gauge,
  CheckCircle2,
  Navigation,
  X,
  AlertCircle,
  FileCheck2,
  Search,
  Clock,
  Inbox,
  Send,
  Share2,
  ShieldCheck,
  Loader2,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../../lib/api';
import { useOpsWebSocket } from '../../hooks/useOpsWebSocket';
import { useAuth } from '../auth/useAuth';
import {
  CompleteTripModal,
  StartTripModal,
  getDutySafeDropState,
  useDutyExecutionActions,
} from '../duties/TripExecutionModals';
import type {
  DispatchBoardItem,
  DutyLifecycleStatus,
  Trip,
} from '../../types';

interface StageColumnConfig {
  key: DutyLifecycleStatus;
  label: string;
  dotClass: string;
  barClass: string;
  badgeClass: string;
  headerBgClass: string;
}

const STATUS_COLUMNS: StageColumnConfig[] = [
  {
    key: 'ALLOCATED',
    label: 'Allocated',
    dotClass: 'bg-amber-400',
    barClass: 'bg-amber-400/80',
    badgeClass: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
    headerBgClass: 'bg-amber-500/[0.04]',
  },
  {
    key: 'DISPATCHED',
    label: 'Dispatched',
    dotClass: 'bg-cyan-400',
    barClass: 'bg-cyan-400/80',
    badgeClass: 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300',
    headerBgClass: 'bg-cyan-500/[0.04]',
  },
  {
    key: 'STARTED',
    label: 'Started (En Route)',
    dotClass: 'bg-sky-400',
    barClass: 'bg-sky-400/80',
    badgeClass: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
    headerBgClass: 'bg-sky-500/[0.04]',
  },
  {
    key: 'ARRIVED_PICKUP',
    label: 'At Pickup',
    dotClass: 'bg-indigo-400',
    barClass: 'bg-indigo-400/80',
    badgeClass: 'border-indigo-500/30 bg-indigo-500/10 text-indigo-300',
    headerBgClass: 'bg-indigo-500/[0.04]',
  },
  {
    key: 'IN_TRANSIT',
    label: 'In Transit',
    dotClass: 'bg-emerald-400',
    barClass: 'bg-emerald-400/80',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
    headerBgClass: 'bg-emerald-500/[0.04]',
  },
  {
    key: 'ARRIVED_DROP',
    label: 'At Destination',
    dotClass: 'bg-blue-400',
    barClass: 'bg-blue-400/80',
    badgeClass: 'border-blue-500/30 bg-blue-500/10 text-blue-300',
    headerBgClass: 'bg-blue-500/[0.04]',
  },
  {
    key: 'DUTY_COMPLETED',
    label: 'Completed',
    dotClass: 'bg-teal-400',
    barClass: 'bg-teal-400/80',
    badgeClass: 'border-teal-500/30 bg-teal-500/10 text-teal-300',
    headerBgClass: 'bg-teal-500/[0.04]',
  },
];

function formatShortSchedule(iso?: string): string {
  if (!iso) return 'Schedule TBD';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Schedule TBD';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const BOOKING_TYPE_META: Record<string, { emoji: string; label: string; cls: string }> = {
  ETS:        { emoji: '🧑‍💼', label: 'ETS',     cls: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300' },
  PASSENGER:  { emoji: '👥',   label: 'PAX',     cls: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300' },
  SHUTTLE:    { emoji: '🚐',   label: 'Shuttle', cls: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300' },
  CORPORATE:  { emoji: '🏢',   label: 'Corp Cab',cls: 'border-blue-500/40 bg-blue-500/10 text-blue-300' },
  AIRPORT:    { emoji: '✈️',   label: 'Airport', cls: 'border-purple-500/40 bg-purple-500/10 text-purple-300' },
  SPOT:       { emoji: '🚕',   label: 'Spot',    cls: 'border-amber-500/40 bg-amber-500/10 text-amber-300' },
};

function bookingTypeBadge(type?: string | null) {
  if (!type) return null;
  const meta = BOOKING_TYPE_META[type] ?? { emoji: '📋', label: type, cls: 'border-slate-700 bg-slate-800 text-slate-300' };
  return { ...meta };
}

/** Plays a short 880 Hz beep — used for SOS alerts. No external library. */
function playSOSBeep() {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = 880;
    osc.type = 'square';
    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.6);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.6);
  } catch {
    // Ignore in envs where AudioContext is blocked
  }
}

interface DispatchBoardResponse {
  organisation_id: string;
  total_active: number;
  lanes: Partial<Record<DutyLifecycleStatus, DispatchBoardItem[]>>;
}

export function DispatchPage() {
  const queryClient = useQueryClient();
  const { isCommander, hasPermission } = useAuth();
  const canCompleteDuties = isCommander || hasPermission('operations', 'duties', 'complete');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStage, setSelectedStage] = useState<DutyLifecycleStatus | 'ALL'>('ALL');
  const [hideEmptyColumns, setHideEmptyColumns] = useState(false);
  const [liveAlert, setLiveAlert] = useState<string | null>(null);
  const [startTripModalDuty, setStartTripModalDuty] = useState<DispatchBoardItem | null>(null);
  const [completeTripModalDuty, setCompleteTripModalDuty] = useState<DispatchBoardItem | null>(null);
  const [selectedAllocatedIds, setSelectedAllocatedIds] = useState<string[]>([]);
  const [selectedCompletionIds, setSelectedCompletionIds] = useState<string[]>([]);

  const [wsPollInterval, setWsPollInterval] = useState<number | false>(15000);

  // Query dispatch board items (backend returns `{ organisation_id, total_active, lanes }`)
  const { data: boardData, refetch, isFetching } = useQuery({
    queryKey: ['dispatch-board'],
    queryFn: () => apiClient<DispatchBoardResponse | DispatchBoardItem[]>('/api/v1/dispatch/board'),
    refetchInterval: wsPollInterval, // Disabled when WebSocket is connected
  });

  // Query current trips to find trip for complete modal
  const { data: trips, isLoading: isTripsLoading } = useQuery({
    queryKey: ['trips'],
    queryFn: () => apiClient<Trip[]>('/api/v1/trips?limit=1000'),
  });

  // Real-time WebSocket connection to /ws/ops/{org_id}
  const { wsConnected } = useOpsWebSocket({
    invalidateKeys: [['dispatch-board'], ['duties'], ['trips'], ['trip-events']],
    onEvent: (msg) => {
      const data = msg.data || {};
      if (msg.event === 'trip.exception') {
        const isSos = data.event_type === 'SOS_EMERGENCY';
        if (isSos) playSOSBeep();
        const text = isSos
          ? `🆘 EMERGENCY SOS on ${String(data.trip_number || 'active trip')}`
          : `⚠️ Trip exception (${String(data.event_type || 'ALERT')}) on ${String(data.trip_number || 'trip')}`;
        setLiveAlert(text);
        toast.error(text);
      } else if (msg.event === 'fastag.toll_synced' && data.duplicate_flag) {
        const text = `🚨 Duplicate FASTag toll detected at ${String(data.plaza_name || 'toll plaza')}`;
        setLiveAlert(text);
        toast.error(text);
      } else if (msg.event === 'duty.safe_drop_confirmed') {
        toast.success('🏠 Night-shift safe drop confirmed');
      } else if (msg.event === 'duty.passenger_alert') {
        toast.success(`📩 Boarding PIN dispatched for ${String(data.duty_number || 'duty')}`);
      }
    },
  });

  useEffect(() => {
    setWsPollInterval(wsConnected ? false : 15000);
  }, [wsConnected]);

  // Milestone Mutations
  const dispatchDutyMutation = useMutation({
    mutationFn: (dutyId: string) =>
      apiClient(`/api/v1/duties/${dutyId}/dispatch`, { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dispatch-board'] });
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      toast.success('Duty dispatched');
    },
    onError: (err: Error) => toast.error(`Failed to dispatch: ${err.message}`),
  });

  const bulkDispatchMutation = useMutation({
    mutationFn: (dutyIds: string[]) =>
      apiClient<{
        dispatched_count: number;
        skipped_count: number;
        duty_ids: string[];
        skipped_reasons?: string[];
      }>('/api/v1/duties/bulk-dispatch', {
        method: 'POST',
        body: JSON.stringify({ duty_ids: dutyIds }),
      }),
    onSuccess: (res) => {
      setSelectedAllocatedIds([]);
      queryClient.invalidateQueries({ queryKey: ['dispatch-board'] });
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      if (res.skipped_count > 0) {
        toast.warning(
          `Dispatched ${res.dispatched_count} dut${res.dispatched_count === 1 ? 'y' : 'ies'}; skipped ${res.skipped_count}.`,
          { description: res.skipped_reasons?.slice(0, 3).join(' • ') },
        );
      } else {
        toast.success(`Dispatched ${res.dispatched_count} dut${res.dispatched_count === 1 ? 'y' : 'ies'}`);
      }
    },
    onError: (err: Error) => toast.error(`Bulk dispatch failed: ${err.message}`),
  });

  const bulkCompleteMutation = useMutation({
    mutationFn: (dutyIds: string[]) =>
      apiClient<{
        completed_count: number;
        skipped_count: number;
        duty_ids: string[];
        skipped_reasons: string[];
      }>('/api/v1/duties/bulk-complete', {
        method: 'POST',
        body: JSON.stringify({ duty_ids: dutyIds }),
      }),
    onSuccess: (res) => {
      setSelectedCompletionIds([]);
      queryClient.invalidateQueries({ queryKey: ['dispatch-board'] });
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      if (res.skipped_count) {
        toast.warning(`Completed ${res.completed_count}; skipped ${res.skipped_count}.`, {
          description: res.skipped_reasons?.slice(0, 3).join(' • '),
        });
      } else {
        toast.success(`Completed ${res.completed_count} duties`);
      }
    },
    onError: (err: Error) => toast.error(`Bulk completion failed: ${err.message}`),
  });

  const {
    arrivePickupMutation,
    startTransitMutation,
    arriveDropMutation,
    completeDutyMutation,
    confirmSafeDropMutation,
    startTripMutation,
    completeTripMutation,
  } = useDutyExecutionActions();

  const sendPassengerAlert = async (dutyId: string) => {
    try {
      const res = await apiClient<{
        message_text: string;
        recipients: Array<{ wa_url?: string | null }>;
      }>(`/api/v1/duties/${dutyId}/notify-passengers`, {
        method: 'POST',
        body: JSON.stringify({ public_origin: window.location.origin }),
      });
      await navigator.clipboard?.writeText(res.message_text);
      const waUrl = res.recipients?.[0]?.wa_url;
      toast.success('Boarding PIN & cab details copied', {
        ...(waUrl
          ? { action: { label: 'WhatsApp', onClick: () => window.open(waUrl, '_blank', 'noopener') } }
          : {}),
      });
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to notify passenger');
    }
  };

  const columnItemsMap = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const result = {} as Record<DutyLifecycleStatus, DispatchBoardItem[]>;
    for (const col of STATUS_COLUMNS) {
      const raw = Array.isArray(boardData)
        ? boardData.filter((item) => item.status === col.key)
        : boardData?.lanes?.[col.key] ?? [];
      result[col.key] = query
        ? raw.filter((d) =>
            [d.duty_number, d.booking_number, d.customer_name, d.driver_name, d.vehicle_registration, d.pickup_address, d.drop_address, d.notes]
              .some((v) => v?.toLowerCase().includes(query))
          )
        : raw;
    }
    return result;
  }, [boardData, searchQuery]);

  const totalDutiesCount = useMemo(
    () => STATUS_COLUMNS.reduce((acc, col) => acc + columnItemsMap[col.key].length, 0),
    [columnItemsMap]
  );

  const isBoardDutyDispatchable = (d: DispatchBoardItem) =>
    Boolean(d.driver_id && d.vehicle_id && (d.status === 'ASSIGNED' || d.status === 'ACCEPTED'));
  const readyAllocatedItems = (columnItemsMap.ALLOCATED ?? []).filter(isBoardDutyDispatchable);
  const selectedAllocatedSet = new Set(selectedAllocatedIds);
  const selectedReadyAllocatedIds = readyAllocatedItems
    .filter((d) => selectedAllocatedSet.has(d.id))
    .map((d) => d.id);
  const readyCompletionItems = !isTripsLoading ? (columnItemsMap.ARRIVED_DROP ?? []).filter((duty) => {
    const hasTrip = trips?.some((trip) => trip.duty_id === duty.id);
    const { escortRequired, safeDropConfirmed } = getDutySafeDropState(duty);
    return !hasTrip && (!escortRequired || safeDropConfirmed);
  }) : [];
  const selectedCompletionSet = new Set(selectedCompletionIds);
  const selectedReadyCompletionIds = readyCompletionItems
    .filter((duty) => selectedCompletionSet.has(duty.id))
    .map((duty) => duty.id);
  const toggleCompletionSelection = (id: string) =>
    setSelectedCompletionIds((prev) => (prev.includes(id) ? prev.filter((value) => value !== id) : [...prev, id]));
  const toggleAllocatedSelection = (id: string) =>
    setSelectedAllocatedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const visibleColumns = STATUS_COLUMNS.filter((col) => {
    if (selectedStage !== 'ALL' && col.key !== selectedStage) return false;
    if (hideEmptyColumns && columnItemsMap[col.key].length === 0) return false;
    return true;
  });

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Live Dispatch Tower</h1>
          <p className="text-sm text-slate-400">
            Real-time stage orchestration, driver telemetry, and trip milestone control.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => refetch()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs font-medium text-slate-300 hover:border-slate-700 hover:text-white transition"
            title="Refresh Board"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin text-cyan-400' : ''}`} />
            Refresh
          </button>
          <div
            className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold ${
              wsConnected
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-slate-700/70 bg-slate-900/60 text-slate-400'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                wsConnected ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'
              }`}
            />
            {wsConnected ? 'WebSocket Live' : 'REST Polling (15s)'}
          </div>
        </div>
      </div>

      {/* Live Exception / SOS Banner */}
      {liveAlert && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-xs font-semibold text-rose-200">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-rose-400 shrink-0" />
            <span>{liveAlert}</span>
          </div>
          <button type="button" onClick={() => setLiveAlert(null)} className="text-rose-300 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Pipeline Summary & Controls Toolbar */}
      <div className="rounded-2xl border border-slate-800/90 bg-slate-900/50 p-3 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          {/* Search */}
          <div className="relative flex-1 max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter by duty #, driver, vehicle, route..."
              className="w-full rounded-xl border border-slate-800 bg-slate-950/80 py-2 pl-9 pr-8 text-xs text-white placeholder-slate-500 focus:border-cyan-500/50 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white"
                aria-label="Clear filter"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setHideEmptyColumns((v) => !v)}
            className={`self-start lg:self-auto rounded-xl border px-3 py-2 text-xs font-medium transition ${
              hideEmptyColumns
                ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300'
                : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200'
            }`}
          >
            {hideEmptyColumns ? 'Showing Active Stages Only' : 'Hide Empty Stages'}
          </button>
        </div>

        {/* Stage Pills */}
        <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
          <button
            type="button"
            onClick={() => setSelectedStage('ALL')}
            className={`inline-flex shrink-0 items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
              selectedStage === 'ALL'
                ? 'border-slate-600 bg-slate-800 text-white'
                : 'border-slate-800/80 bg-slate-950/50 text-slate-400 hover:text-slate-200'
            }`}
          >
            <span>All Stages</span>
            <span className="rounded-md bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
              {totalDutiesCount}
            </span>
          </button>

          {STATUS_COLUMNS.map((col) => {
            const count = columnItemsMap[col.key].length;
            const active = selectedStage === col.key;
            return (
              <button
                key={col.key}
                type="button"
                onClick={() => setSelectedStage(active ? 'ALL' : col.key)}
                className={`inline-flex shrink-0 items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? col.badgeClass
                    : 'border-slate-800/80 bg-slate-950/50 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${col.dotClass}`} />
                <span>{col.label}</span>
                <span className="rounded-md bg-slate-900/90 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Kanban Stages Horizontal Track */}
      {visibleColumns.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 py-16 text-center">
          <Inbox className="h-9 w-9 text-slate-600 mb-3" />
          <p className="text-sm font-semibold text-slate-300">No active duties match your filter</p>
          <p className="mt-1 text-xs text-slate-500">
            Try clearing the search query or showing empty stages.
          </p>
        </div>
      ) : (
        <div
          className={
            selectedStage !== 'ALL'
              ? 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4'
              : 'flex gap-4 overflow-x-auto pb-4 items-start'
          }
        >
          {visibleColumns.map((col) => {
            const itemsInCol = columnItemsMap[col.key];
            return (
              <section
                key={col.key}
                className={`flex flex-col overflow-hidden rounded-2xl border border-slate-800/90 bg-slate-900/45 shadow-lg ${
                  selectedStage !== 'ALL'
                    ? 'col-span-full'
                    : 'w-[292px] min-w-[292px] 2xl:flex-1 2xl:min-w-[260px] shrink-0 max-h-[calc(100vh-300px)] min-h-[340px]'
                }`}
              >
                {/* Accent Strip */}
                <div className={`h-1 w-full ${col.barClass}`} />

                {/* Column Header */}
                <div className={`flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-800/80 ${col.headerBgClass}`}>
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${col.dotClass}`} />
                    <h2 className="truncate text-xs font-bold uppercase tracking-wider text-slate-100">
                      {col.label}
                    </h2>
                  </div>
                  <span className={`shrink-0 rounded-full border px-2.5 py-0.5 font-mono text-xs font-bold ${col.badgeClass}`}>
                    {itemsInCol.length}
                  </span>
                </div>

                {col.key === 'ALLOCATED' && readyAllocatedItems.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/60 px-3 py-2 text-[11px]">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={bulkDispatchMutation.isPending}
                        onClick={() =>
                          setSelectedAllocatedIds(
                            readyAllocatedItems.every((d) => selectedAllocatedSet.has(d.id))
                              ? []
                              : readyAllocatedItems.map((d) => d.id),
                          )
                        }
                        className="rounded-md border border-slate-700 bg-slate-800/80 px-2 py-1 font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                      >
                        {readyAllocatedItems.every((d) => selectedAllocatedSet.has(d.id))
                          ? `Deselect (${readyAllocatedItems.length})`
                          : `Select Ready (${readyAllocatedItems.length})`}
                      </button>
                      {selectedReadyAllocatedIds.length > 0 && (
                        <button
                          type="button"
                          disabled={bulkDispatchMutation.isPending}
                          onClick={() => setSelectedAllocatedIds([])}
                          className="text-slate-400 hover:text-white"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    {selectedReadyAllocatedIds.length > 0 && (
                      <button
                        type="button"
                        disabled={bulkDispatchMutation.isPending}
                        onClick={() => bulkDispatchMutation.mutate(selectedReadyAllocatedIds)}
                        className="inline-flex items-center gap-1 rounded-md bg-cyan-600 px-2.5 py-1 font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                      >
                        {bulkDispatchMutation.isPending ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Send className="h-3 w-3" />
                        )}
                        Dispatch ({selectedReadyAllocatedIds.length})
                      </button>
                    )}
                  </div>
                )}

                {col.key === 'ARRIVED_DROP' && canCompleteDuties && readyCompletionItems.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/60 px-3 py-2 text-[11px]">
                    <button
                      type="button"
                      disabled={bulkCompleteMutation.isPending}
                      onClick={() => setSelectedCompletionIds(
                        readyCompletionItems.every((duty) => selectedCompletionSet.has(duty.id))
                          ? []
                          : readyCompletionItems.map((duty) => duty.id),
                      )}
                      className="rounded-md border border-slate-700 bg-slate-800/80 px-2 py-1 font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                    >
                      {readyCompletionItems.every((duty) => selectedCompletionSet.has(duty.id))
                        ? `Deselect (${readyCompletionItems.length})`
                        : `Select Ready (${readyCompletionItems.length})`}
                    </button>
                    {selectedReadyCompletionIds.length > 0 && (
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => setSelectedCompletionIds([])} className="text-slate-400 hover:text-white">Clear</button>
                        <button
                          type="button"
                          disabled={bulkCompleteMutation.isPending}
                          onClick={() => {
                            if (window.confirm(`Mark ${selectedReadyCompletionIds.length} duties complete without trip closeout details?`)) {
                              bulkCompleteMutation.mutate(selectedReadyCompletionIds);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                        >
                          {bulkCompleteMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />}
                          Complete ({selectedReadyCompletionIds.length})
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Column Cards */}
                <div
                  className={
                    selectedStage !== 'ALL'
                      ? 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 p-3.5'
                      : 'flex-1 overflow-y-auto p-3 space-y-3'
                  }
                >
                  {itemsInCol.length === 0 ? (
                    <div className="col-span-full flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800/80 bg-slate-950/30 py-10 px-4 text-center">
                      <span className="text-xs font-medium text-slate-500">No duties in {col.label}</span>
                    </div>
                  ) : (
                    itemsInCol.map((duty) => (
                      <article
                        key={duty.id}
                        className={`rounded-xl border bg-slate-950/80 p-3.5 shadow-sm hover:border-slate-600/80 transition space-y-3 ${
                          col.key === 'ALLOCATED' && selectedAllocatedSet.has(duty.id)
                            ? 'border-cyan-500/60 ring-1 ring-cyan-500/30'
                            : col.key === 'ARRIVED_DROP' && selectedCompletionSet.has(duty.id)
                              ? 'border-blue-500/60 ring-1 ring-blue-500/30'
                            : 'border-slate-800/90'
                        }`}
                      >
                        {/* Top Row: Duty # & Schedule */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2 min-w-0">
                            {col.key === 'ALLOCATED' && (
                              <input
                                type="checkbox"
                                aria-label={`Select duty ${duty.duty_number} for dispatch`}
                                disabled={!isBoardDutyDispatchable(duty)}
                                checked={selectedAllocatedSet.has(duty.id)}
                                onChange={() => toggleAllocatedSelection(duty.id)}
                                className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-slate-700 bg-slate-900 disabled:opacity-30"
                              />
                            )}
                            {canCompleteDuties && col.key === 'ARRIVED_DROP' && (
                              <input
                                type="checkbox"
                                aria-label={`Select duty ${duty.duty_number} for completion`}
                                disabled={!readyCompletionItems.some((item) => item.id === duty.id)}
                                checked={selectedCompletionSet.has(duty.id)}
                                onChange={() => toggleCompletionSelection(duty.id)}
                                className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-slate-700 bg-slate-900 disabled:opacity-30"
                              />
                            )}
                            <div className="min-w-0">
                              <span className="block truncate font-mono text-xs font-bold text-white">
                                {duty.duty_number}
                              </span>
                              {duty.booking_number && (
                                <span className="text-[11px] font-mono text-slate-400">
                                  {duty.booking_number}
                                </span>
                              )}
                            </div>
                          </div>
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-800 bg-slate-900 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                            <Clock className="h-3 w-3 text-slate-400" />
                            {formatShortSchedule(duty.scheduled_start_time)}
                          </span>
                        </div>

                        {duty.customer_name && (
                          <div className="truncate text-xs font-semibold text-slate-200">
                            {duty.customer_name}
                          </div>
                        )}

                        {/* People-transport meta row */}
                        {(duty.booking_type || duty.passenger_count || duty.shift_label || duty.escort_required) && (() => {
                          const badge = bookingTypeBadge(duty.booking_type);
                          return (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {badge && (
                                <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${badge.cls}`}>
                                  {badge.emoji} {badge.label}
                                </span>
                              )}
                              {duty.passenger_count != null && duty.passenger_count > 0 && (
                                <span className="inline-flex items-center gap-1 rounded-md border border-teal-500/30 bg-teal-500/10 px-2 py-0.5 text-[10px] font-semibold text-teal-300">
                                  👤 {duty.passenger_count}
                                </span>
                              )}
                              {duty.shift_label && (
                                <span className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/60 px-2 py-0.5 text-[10px] text-slate-400 truncate max-w-[120px]">
                                  🕐 {duty.shift_label}
                                </span>
                              )}
                              {Boolean(duty.booking?.escort_required ?? duty.escort_required) && (
                                <span
                                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                                    duty.booking?.safe_drop_confirmed_at ?? duty.safe_drop_confirmed_at
                                      ? 'border-teal-500/40 bg-teal-500/10 text-teal-300'
                                      : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                                  }`}
                                >
                                  {duty.booking?.safe_drop_confirmed_at ?? duty.safe_drop_confirmed_at
                                    ? '✓ Safe Drop Confirmed'
                                    : '🛡️ Escort · Safe Drop Pending'}
                                </span>
                              )}
                            </div>
                          );
                        })()}

                        {/* Driver & Vehicle */}
                        <div className="grid grid-cols-1 gap-1.5 text-xs">
                          <div className="flex items-center gap-2 rounded-lg bg-slate-900/70 px-2.5 py-1.5">
                            <User className={`h-3.5 w-3.5 shrink-0 ${duty.driver_name || duty.driver_id ? 'text-cyan-400' : 'text-slate-500'}`} />
                            <span className="truncate text-slate-300">
                              {duty.driver_name || duty.driver_zolexora_id || (duty.driver_id ? `Driver ${duty.driver_id.slice(0, 6)}` : 'Driver unassigned')}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 rounded-lg bg-slate-900/70 px-2.5 py-1.5">
                            <Truck className={`h-3.5 w-3.5 shrink-0 ${duty.vehicle_registration || duty.vehicle_id ? 'text-amber-400' : 'text-slate-500'}`} />
                            <span className="truncate text-slate-300">
                              {duty.vehicle_registration || (duty.vehicle_id ? `Vehicle ${duty.vehicle_id.slice(0, 6)}` : 'Vehicle unassigned')}
                            </span>
                          </div>
                        </div>

                        {/* Route or Notes */}
                        {(duty.pickup_address || duty.drop_address) ? (
                          <div className="rounded-lg border border-slate-800/70 bg-slate-900/40 p-2.5 text-[11px] space-y-1.5">
                            {duty.pickup_address && (
                              <div className="flex items-start gap-1.5 text-slate-300">
                                <MapPin className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                                <span className="line-clamp-1">{duty.pickup_address}</span>
                              </div>
                            )}
                            {duty.drop_address && (
                              <div className="flex items-start gap-1.5 text-slate-400">
                                <Navigation className="h-3.5 w-3.5 text-blue-400 shrink-0 mt-0.5" />
                                <span className="line-clamp-1">{duty.drop_address}</span>
                              </div>
                            )}
                          </div>
                        ) : duty.notes ? (
                          <p className="rounded-lg border border-slate-800/70 bg-slate-900/40 px-2.5 py-2 text-[11px] text-slate-400 line-clamp-2">
                            {duty.notes}
                          </p>
                        ) : null}

                        {/* Booking custom fields (read-only) */}
                        {duty.booking?.custom_fields && Object.keys(duty.booking.custom_fields).length > 0 && (
                          <div className="rounded-lg border border-slate-800/70 bg-slate-900/40 px-2.5 py-2 space-y-0.5">
                            {duty.booking.schema_name && (
                              <div className="text-[10px] font-mono text-indigo-400 mb-1">[{duty.booking.schema_name}]</div>
                            )}
                            {Object.entries(duty.booking.custom_fields).map(([k, v]) => (
                              <div key={k} className="flex items-center gap-1.5 text-[11px]">
                                <span className="text-slate-500 shrink-0">{k}:</span>
                                <span className="text-slate-300 font-mono truncate">{String(v)}</span>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* Milestone Advance Controls */}
                        <div className="pt-2 border-t border-slate-800/80">
                          {col.key === 'ALLOCATED' && (
                            isBoardDutyDispatchable(duty) ? (
                              <button
                                type="button"
                                onClick={() => dispatchDutyMutation.mutate(duty.id)}
                                disabled={dispatchDutyMutation.isPending || bulkDispatchMutation.isPending}
                                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500/15 border border-cyan-500/30 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500 hover:text-slate-950 transition disabled:opacity-50"
                              >
                                <Send className="h-3.5 w-3.5" />
                                Dispatch Duty
                              </button>
                            ) : (
                              <div className="flex items-center justify-center rounded-lg border border-amber-500/20 bg-amber-500/5 py-1.5 text-[11px] font-medium text-amber-300">
                                Ready for Dispatch ({duty.status})
                              </div>
                            )
                          )}

                          {duty.status === 'DISPATCHED' && (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setStartTripModalDuty(duty)}
                                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-500/15 border border-indigo-500/30 py-2 text-xs font-semibold text-indigo-200 hover:bg-indigo-500 hover:text-white transition"
                              >
                                <Gauge className="h-3.5 w-3.5" />
                                Start Duty
                              </button>
                              {duty.service_type !== 'CARGO' && (
                                <button
                                  type="button"
                                  title="Send Boarding PIN to Passenger"
                                  onClick={() => sendPassengerAlert(duty.id)}
                                  className="inline-flex items-center justify-center rounded-lg border border-teal-500/30 bg-teal-500/15 px-2.5 py-2 text-teal-200 hover:bg-teal-500 hover:text-slate-950 transition"
                                >
                                  <Send className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          )}

                          {duty.status === 'STARTED' && (() => {
                            const matchingTrip = trips?.find((t) => t.duty_id === duty.id);
                            return (
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => arrivePickupMutation.mutate(duty.id)}
                                  disabled={arrivePickupMutation.isPending}
                                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500/15 border border-cyan-500/30 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500 hover:text-slate-950 transition"
                                >
                                  <MapPin className="h-3.5 w-3.5" />
                                  Arrived Pickup
                                </button>
                                {duty.service_type !== 'CARGO' && (
                                  <button
                                    type="button"
                                    title="Send Boarding PIN to Passenger"
                                    onClick={() => sendPassengerAlert(duty.id)}
                                    className="inline-flex items-center justify-center rounded-lg border border-teal-500/30 bg-teal-500/15 px-2.5 py-2 text-teal-200 hover:bg-teal-500 hover:text-slate-950 transition"
                                  >
                                    <Send className="h-3.5 w-3.5" />
                                  </button>
                                )}
                                {matchingTrip && (
                                  <button
                                    type="button"
                                    title="Copy Public Live Tracking Link"
                                    onClick={async () => {
                                      try {
                                        const res = await apiClient<{ share_token: string }>(
                                          `/api/v1/trips/${matchingTrip.id}/share-link`,
                                          { method: 'POST' },
                                        );
                                        const url = `${window.location.origin}/t/${res.share_token}`;
                                        await navigator.clipboard?.writeText(url);
                                        toast.success('Live tracking link copied to clipboard');
                                      } catch (e: unknown) {
                                        toast.error(e instanceof Error ? e.message : 'Failed to create share link');
                                      }
                                    }}
                                    className="inline-flex items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-500/15 px-2.5 py-2 text-indigo-200 hover:bg-indigo-500 hover:text-white transition"
                                  >
                                    <Share2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            );
                          })()}

                          {duty.status === 'ARRIVED_PICKUP' && (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => startTransitMutation.mutate(duty.id)}
                                disabled={startTransitMutation.isPending}
                                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500 hover:text-slate-950 transition"
                              >
                                <Navigation className="h-3.5 w-3.5" />
                                Start Transit
                              </button>
                              {duty.service_type !== 'CARGO' && (
                                <button
                                  type="button"
                                  title="Send Boarding PIN to Passenger"
                                  onClick={() => sendPassengerAlert(duty.id)}
                                  className="inline-flex items-center justify-center rounded-lg border border-teal-500/30 bg-teal-500/15 px-2.5 py-2 text-teal-200 hover:bg-teal-500 hover:text-slate-950 transition"
                                >
                                  <Send className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          )}

                          {duty.status === 'IN_TRANSIT' && (() => {
                            const matchingTrip = trips?.find((t) => t.duty_id === duty.id);
                            const { escortRequired, safeDropConfirmed } = getDutySafeDropState(duty);
                            return (
                              <div className="space-y-2">
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => arriveDropMutation.mutate(duty.id)}
                                    disabled={arriveDropMutation.isPending}
                                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500 hover:text-slate-950 transition"
                                  >
                                    <Navigation className="h-3.5 w-3.5" />
                                    Arrived Drop
                                  </button>
                                  {duty.service_type !== 'CARGO' && (
                                    <button
                                      type="button"
                                      title="Send Boarding PIN & Tracking Link"
                                      onClick={() => sendPassengerAlert(duty.id)}
                                      className="inline-flex items-center justify-center rounded-lg border border-teal-500/30 bg-teal-500/15 px-2.5 py-2 text-teal-200 hover:bg-teal-500 hover:text-slate-950 transition"
                                    >
                                      <Send className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                  {matchingTrip && (
                                    <button
                                      type="button"
                                      title="Copy Public Live Tracking Link"
                                      onClick={async () => {
                                        try {
                                          const res = await apiClient<{ share_token: string }>(
                                            `/api/v1/trips/${matchingTrip.id}/share-link`,
                                            { method: 'POST' },
                                          );
                                          const url = `${window.location.origin}/t/${res.share_token}`;
                                          await navigator.clipboard?.writeText(url);
                                          toast.success('Live tracking link copied to clipboard');
                                        } catch (e: unknown) {
                                          toast.error(e instanceof Error ? e.message : 'Failed to create share link');
                                        }
                                      }}
                                      className="inline-flex items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-500/15 px-2.5 py-2 text-indigo-200 hover:bg-indigo-500 hover:text-white transition"
                                    >
                                      <Share2 className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                </div>
                                {escortRequired && !safeDropConfirmed && (
                                  <button
                                    type="button"
                                    onClick={() => confirmSafeDropMutation.mutate(duty.id)}
                                    disabled={confirmSafeDropMutation.isPending}
                                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-500/15 border border-amber-500/30 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500 hover:text-slate-950 transition disabled:opacity-50"
                                  >
                                    <ShieldCheck className="h-3.5 w-3.5" />
                                    {confirmSafeDropMutation.isPending ? 'Confirming...' : 'Confirm Safe Drop'}
                                  </button>
                                )}
                              </div>
                            );
                          })()}

                          {duty.status === 'ARRIVED_DROP' && (() => {
                            const matchingTrip = trips?.find((t) => t.duty_id === duty.id);
                            const { escortRequired, safeDropConfirmed } = getDutySafeDropState(duty);
                            return (
                              <div className="space-y-2">
                                {escortRequired && !safeDropConfirmed && (
                                  <button
                                    type="button"
                                    onClick={() => confirmSafeDropMutation.mutate(duty.id)}
                                    disabled={confirmSafeDropMutation.isPending}
                                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-500/15 border border-amber-500/30 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500 hover:text-slate-950 transition disabled:opacity-50"
                                  >
                                    <ShieldCheck className="h-3.5 w-3.5" />
                                    {confirmSafeDropMutation.isPending ? 'Confirming...' : 'Confirm Safe Drop (Required)'}
                                  </button>
                                )}
                                {matchingTrip ? (
                                  <button
                                    type="button"
                                    onClick={() => setCompleteTripModalDuty(duty)}
                                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-500/15 border border-blue-500/30 py-2 text-xs font-semibold text-blue-200 hover:bg-blue-500 hover:text-white transition"
                                  >
                                    <FileCheck2 className="h-3.5 w-3.5" />
                                    Complete Trip & Duty
                                  </button>
                                ) : canCompleteDuties && !isTripsLoading && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (window.confirm(`Mark ${duty.duty_number} complete without trip closeout details?`)) {
                                        completeDutyMutation.mutate(duty.id);
                                      }
                                    }}
                                    disabled={completeDutyMutation.isPending}
                                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-500/15 border border-blue-500/30 py-2 text-xs font-semibold text-blue-200 hover:bg-blue-500 hover:text-white transition disabled:opacity-50"
                                  >
                                    <FileCheck2 className="h-3.5 w-3.5" />
                                    {completeDutyMutation.isPending ? 'Completing...' : 'Complete Duty'}
                                  </button>
                                )}
                              </div>
                            );
                          })()}

                          {duty.status === 'DUTY_COMPLETED' && (
                            <div className="flex items-center justify-center gap-1.5 rounded-lg bg-teal-500/10 border border-teal-500/20 py-1.5 text-[11px] font-semibold text-teal-300">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Billing Ready Record
                            </div>
                          )}
                        </div>
                      </article>
                    ))
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {startTripModalDuty && (
        <StartTripModal
          duty={startTripModalDuty}
          onClose={() => setStartTripModalDuty(null)}
          startTripMutation={startTripMutation}
        />
      )}

      {completeTripModalDuty && (() => {
        const matchingTrip = trips?.find((t) => t.duty_id === completeTripModalDuty.id);
        if (!matchingTrip) return null;
        return (
          <CompleteTripModal
            duty={completeTripModalDuty}
            tripId={matchingTrip.id}
            startOdometer={matchingTrip.start_odometer}
            onClose={() => setCompleteTripModalDuty(null)}
            completeTripMutation={completeTripMutation}
            confirmSafeDropMutation={confirmSafeDropMutation}
          />
        );
      })()}
    </div>
  );
}

