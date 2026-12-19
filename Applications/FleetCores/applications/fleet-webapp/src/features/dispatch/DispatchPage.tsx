import { useEffect, useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  RefreshCw,
  ChevronDown,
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
  filtered_total: number;
  page_count: number;
  status_counts: Partial<Record<DutyLifecycleStatus | 'ASSIGNED' | 'ACCEPTED' | 'DRIVER_ACCEPTANCE_PENDING', number>>;
  lanes: Partial<Record<DutyLifecycleStatus, DispatchBoardItem[]>>;
}

const DISPATCH_BOARD_PAGE_SIZE = 200;

async function fetchDispatchBoard(skip: number, search: string, stage: 'ALL' | DutyLifecycleStatus): Promise<DispatchBoardResponse> {
  const params = new URLSearchParams({ skip: String(skip), limit: String(DISPATCH_BOARD_PAGE_SIZE) });
  if (search.trim()) params.set('search', search.trim());
  if (stage !== 'ALL') params.set('stage', stage);
  return apiClient<DispatchBoardResponse>(`/api/v1/dispatch/board?${params.toString()}`);
}

export function DispatchPage() {
  const queryClient = useQueryClient();
  const { isCommander, hasPermission } = useAuth();
  const canAssignDuties = isCommander || hasPermission('operations', 'dispatch', 'assign');
  const canCompleteDuties = isCommander || hasPermission('operations', 'duties', 'complete');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStage, setSelectedStage] = useState<DutyLifecycleStatus | 'ALL'>('ALL');
  const [expandedStages, setExpandedStages] = useState<Set<DutyLifecycleStatus>>(() => new Set());
  const [hideEmptyColumns, setHideEmptyColumns] = useState(false);
  const [liveAlert, setLiveAlert] = useState<string | null>(null);
  const [startTripModalDuty, setStartTripModalDuty] = useState<DispatchBoardItem | null>(null);
  const [completeTripModalDuty, setCompleteTripModalDuty] = useState<DispatchBoardItem | null>(null);
  const [selectedAllocatedIds, setSelectedAllocatedIds] = useState<string[]>([]);
  const [selectedCompletionIds, setSelectedCompletionIds] = useState<string[]>([]);
  const [isCompletionSectionOpen, setIsCompletionSectionOpen] = useState(false);
  const [dispatchSkip, setDispatchSkip] = useState(0);

  const [wsPollInterval, setWsPollInterval] = useState<number | false>(15000);

  // Query dispatch board items (backend returns `{ organisation_id, total_active, lanes }`)
  const { data: boardData, refetch, isFetching } = useQuery({
    queryKey: ['dispatch-board', dispatchSkip, searchQuery, selectedStage],
    queryFn: () => fetchDispatchBoard(dispatchSkip, searchQuery, selectedStage),
    refetchInterval: wsPollInterval, // Disabled when WebSocket is connected
  });

  // Query current trips to find trip for complete modal (backend caps limit at 500)
  const { data: trips, isLoading: isTripsLoading } = useQuery({
    queryKey: ['trips'],
    queryFn: async () => {
      const pageSize = 500;
      const first = await apiClient<Trip[]>(`/api/v1/trips?limit=${pageSize}&offset=0`);
      if (first.length < pageSize) return first;
      const second = await apiClient<Trip[]>(`/api/v1/trips?limit=${pageSize}&offset=${pageSize}`);
      return [...first, ...second];
    },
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
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      queryClient.invalidateQueries({ queryKey: ['trips'] });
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
  }, [boardData]);

  const totalDutiesCount = useMemo(
    () => boardData?.total_active ?? 0,
    [boardData?.total_active]
  );
  const dutyCountForStage = (stage: DutyLifecycleStatus) => stage === 'ALLOCATED'
    ? (boardData?.status_counts.ASSIGNED ?? 0)
      + (boardData?.status_counts.ACCEPTED ?? 0)
      + (boardData?.status_counts.DRIVER_ACCEPTANCE_PENDING ?? 0)
    : boardData?.status_counts[stage] ?? 0;

  const isBoardDutyDispatchable = (d: DispatchBoardItem) =>
    Boolean(d.driver_id && d.vehicle_id && (d.status === 'ASSIGNED' || d.status === 'ACCEPTED'));
  const readyAllocatedItems = (columnItemsMap.ALLOCATED ?? []).filter(isBoardDutyDispatchable);
  const selectedAllocatedSet = new Set(selectedAllocatedIds);
  const selectedReadyAllocatedIds = readyAllocatedItems
    .filter((d) => selectedAllocatedSet.has(d.id))
    .map((d) => d.id);
  const completionCandidates = [
    ...(columnItemsMap.DISPATCHED ?? []),
    ...(columnItemsMap.ARRIVED_DROP ?? []),
  ];
  const readyCompletionItems = !isTripsLoading ? completionCandidates.filter((duty) => {
    const matchingTrip = trips?.find((trip) => trip.duty_id === duty.id);
    const hasPendingTrip = Boolean(matchingTrip && matchingTrip.status !== 'TRIP_COMPLETED');
    const { escortRequired, safeDropConfirmed } = getDutySafeDropState(duty);
    return !hasPendingTrip && (!escortRequired || safeDropConfirmed);
  }) : [];
  const selectedCompletionSet = new Set(selectedCompletionIds);
  const selectedReadyCompletionIds = readyCompletionItems
    .filter((duty) => selectedCompletionSet.has(duty.id))
    .map((duty) => duty.id);
  const toggleCompletionSelection = (id: string) =>
    setSelectedCompletionIds((prev) => (prev.includes(id) ? prev.filter((value) => value !== id) : [...prev, id]));
  const toggleAllocatedSelection = (id: string) =>
    setSelectedAllocatedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const toggleStage = (stage: DutyLifecycleStatus) =>
    setExpandedStages((prev) => {
      const next = new Set(prev);
      if (next.has(stage)) next.delete(stage);
      else next.add(stage);
      return next;
    });

  const visibleColumns = STATUS_COLUMNS.filter((col) => {
    if (selectedStage !== 'ALL' && col.key !== selectedStage) return false;
    if (hideEmptyColumns && columnItemsMap[col.key].length === 0) return false;
    return true;
  });
  const inProgressCount = [
    'STARTED', 'ARRIVED_PICKUP', 'IN_TRANSIT', 'ARRIVED_DROP',
  ].reduce((total, stage) => total + dutyCountForStage(stage as DutyLifecycleStatus), 0);
  const completedCount = dutyCountForStage('DUTY_COMPLETED');

  return (
    <div className="space-y-6 pb-4">
      {/* Header */}
      <div className="flex flex-col gap-5 border-b border-[var(--border)] pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--accent)]">Operations / Dispatch</p>
          <h1 className="text-3xl font-semibold tracking-tight text-[var(--ink)]">Dispatch control center</h1>
          <p className="mt-1.5 text-sm text-[var(--muted)]">
            Monitor duty progress and move work through each trip milestone.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <div
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium ${
              wsConnected
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]'
            }`}
          >
            <span className={`h-2 w-2 rounded-full ${wsConnected ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
            {wsConnected ? 'Live updates' : 'Refreshes every 15 sec'}
          </div>
          <button
            type="button"
            onClick={() => refetch()}
            className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-semibold text-[var(--ink)] transition hover:bg-[var(--surface-soft)]"
            title="Refresh Board"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin text-[var(--accent)]' : ''}`} />
            {isFetching ? 'Updating' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Live Exception / SOS Banner */}
      {liveAlert && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm font-semibold text-rose-200 shadow-sm">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-rose-400 shrink-0" />
            <span>{liveAlert}</span>
          </div>
          <button type="button" onClick={() => setLiveAlert(null)} className="text-rose-300 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[
          { label: 'Duties on board', value: totalDutiesCount, detail: 'Across all stages', tone: 'text-[var(--ink)]', dot: 'bg-[var(--accent)]' },
          { label: 'Ready to dispatch', value: readyAllocatedItems.length, detail: 'Driver and vehicle assigned', tone: 'text-amber-300', dot: 'bg-amber-400' },
          { label: 'In progress', value: inProgressCount, detail: 'Trip currently underway', tone: 'text-cyan-300', dot: 'bg-cyan-400' },
          { label: 'Completed', value: completedCount, detail: 'Ready for billing review', tone: 'text-emerald-300', dot: 'bg-emerald-400' },
        ].map((metric) => (
          <div key={metric.label} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--muted)]">{metric.label}</span>
              <span className={`h-2 w-2 rounded-full ${metric.dot}`} />
            </div>
            <div className={`mt-2 text-2xl font-semibold tabular-nums ${metric.tone}`}>{metric.value}</div>
            <p className="mt-0.5 text-[11px] text-[var(--muted)]">{metric.detail}</p>
          </div>
        ))}
      </div>

      {canCompleteDuties && (
        <section className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <button
            type="button"
            onClick={() => setIsCompletionSectionOpen((open) => !open)}
            aria-expanded={isCompletionSectionOpen}
            className="flex w-full items-center justify-between gap-4 px-4 py-4 text-left transition hover:bg-[var(--surface-soft)]"
          >
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-[var(--ink)]">Bulk duty completion</span>
              <span className="mt-1 block text-xs text-[var(--muted)]">
                Complete dispatched duties for drivers without mobile status updates.
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-3">
              <span className="rounded-full border border-blue-500/30 bg-blue-500/10 px-2.5 py-1 font-mono text-xs font-semibold text-blue-300">
                {isTripsLoading ? 'Checking…' : `${readyCompletionItems.length} ready`}
              </span>
              <ChevronDown className={`h-4 w-4 text-[var(--muted)] transition-transform ${isCompletionSectionOpen ? 'rotate-180' : ''}`} />
            </span>
          </button>
          {isCompletionSectionOpen && (
            <div className="border-t border-[var(--border)]">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-[var(--page-bg)] px-4 py-3">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={readyCompletionItems.length === 0 || bulkCompleteMutation.isPending}
                    onClick={() => setSelectedCompletionIds(
                      readyCompletionItems.every((duty) => selectedCompletionSet.has(duty.id))
                        ? []
                        : readyCompletionItems.map((duty) => duty.id),
                    )}
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-semibold text-[var(--ink)] transition hover:bg-[var(--surface-soft)] disabled:opacity-50"
                  >
                    {readyCompletionItems.length > 0 && readyCompletionItems.every((duty) => selectedCompletionSet.has(duty.id))
                      ? `Deselect all (${readyCompletionItems.length})`
                      : `Select ready (${readyCompletionItems.length})`}
                  </button>
                  {selectedReadyCompletionIds.length > 0 && (
                    <button type="button" onClick={() => setSelectedCompletionIds([])} className="text-xs font-medium text-[var(--muted)] hover:text-[var(--ink)]">
                      Clear selection
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  disabled={selectedReadyCompletionIds.length === 0 || bulkCompleteMutation.isPending}
                  onClick={() => {
                    if (window.confirm(`Mark ${selectedReadyCompletionIds.length} duties complete directly from Dispatch?`)) {
                      bulkCompleteMutation.mutate(selectedReadyCompletionIds);
                    }
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:opacity-50"
                >
                  {bulkCompleteMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                  Complete selected ({selectedReadyCompletionIds.length})
                </button>
              </div>
              {isTripsLoading ? (
                <div className="px-4 py-8 text-center text-sm text-[var(--muted)]">Checking trip and safety requirements…</div>
              ) : readyCompletionItems.length === 0 ? (
                <div className="px-4 py-8 text-center text-sm text-[var(--muted)]">No duties are ready for direct completion.</div>
              ) : (
                <div className="divide-y divide-[var(--border)]">
                  {readyCompletionItems.map((duty) => (
                    <label key={duty.id} className="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-center gap-3 px-4 py-3 transition hover:bg-[var(--surface-soft)] md:grid-cols-[auto_minmax(160px,1fr)_minmax(130px,1fr)_minmax(130px,1fr)_minmax(150px,1fr)_auto]">
                      <input
                        type="checkbox"
                        checked={selectedCompletionSet.has(duty.id)}
                        onChange={() => toggleCompletionSelection(duty.id)}
                        className="h-4 w-4 rounded border-slate-600 bg-slate-900"
                        aria-label={`Select ${duty.duty_number} for completion`}
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-mono text-xs font-semibold text-[var(--ink)]">{duty.duty_number}</span>
                        <span className="block truncate text-[11px] text-[var(--muted)]">{duty.booking_number || duty.customer_name || 'Duty'}</span>
                      </span>
                      <span className="hidden truncate text-xs text-[var(--ink)] md:block">{duty.customer_name || '—'}</span>
                      <span className="hidden truncate text-xs text-[var(--muted)] md:block">{duty.driver_name || 'Driver not assigned'}</span>
                      <span className="hidden truncate text-xs text-[var(--muted)] md:block">{duty.vehicle_registration || 'Vehicle not assigned'}</span>
                      <span className="hidden whitespace-nowrap text-xs text-[var(--muted)] md:block">{formatShortSchedule(duty.scheduled_start_time)}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Pipeline Summary & Controls Toolbar */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          {/* Search */}
          <div className="relative w-full lg:max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setDispatchSkip(0);
              }}
              placeholder="Search duty, booking, customer, driver or vehicle"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--page-bg)] py-2.5 pl-9 pr-8 text-sm text-[var(--ink)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setDispatchSkip(0);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--ink)]"
                aria-label="Clear filter"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setHideEmptyColumns((v) => !v)}
            className={`self-start lg:self-auto rounded-lg border px-3 py-2.5 text-xs font-semibold transition ${
              hideEmptyColumns
                ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300'
                : 'border-[var(--border)] bg-[var(--page-bg)] text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            {hideEmptyColumns ? 'Showing Active Stages Only' : 'Hide Empty Stages'}
          </button>
        </div>

        {/* Stage Pills */}
        <div className="flex items-center gap-2 overflow-x-auto border-t border-[var(--border)] pt-3 pb-0.5">
          <button
            type="button"
            onClick={() => {
              setSelectedStage('ALL');
              setDispatchSkip(0);
            }}
            className={`inline-flex shrink-0 items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
              selectedStage === 'ALL'
              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink)]'
              : 'border-[var(--border)] bg-[var(--page-bg)] text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            <span>All Stages</span>
            <span className="rounded-md bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--muted)]">
              {totalDutiesCount}
            </span>
          </button>

          {STATUS_COLUMNS.map((col) => {
            const count = dutyCountForStage(col.key);
            const active = selectedStage === col.key;
            return (
              <button
                key={col.key}
                type="button"
                onClick={() => {
                  setSelectedStage(active ? 'ALL' : col.key);
                  setDispatchSkip(0);
                }}
                className={`inline-flex shrink-0 items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? col.badgeClass
                    : 'border-[var(--border)] bg-[var(--page-bg)] text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${col.dotClass}`} />
                <span>{col.label}</span>
                <span className="rounded-md bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--muted)]">
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Each duty stage occupies a full-width row. */}
      <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--muted)]">
        <span>
          Showing {boardData?.page_count ? dispatchSkip + 1 : 0}–{dispatchSkip + (boardData?.page_count ?? 0)} of {boardData?.filtered_total ?? 0} duties
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={dispatchSkip === 0 || isFetching}
            onClick={() => setDispatchSkip((skip) => Math.max(0, skip - DISPATCH_BOARD_PAGE_SIZE))}
            className="rounded-md border border-[var(--border)] px-2.5 py-1.5 font-medium text-[var(--ink)] disabled:opacity-40"
          >Previous</button>
          <button
            type="button"
            disabled={isFetching || dispatchSkip + (boardData?.page_count ?? 0) >= (boardData?.filtered_total ?? 0)}
            onClick={() => setDispatchSkip((skip) => skip + DISPATCH_BOARD_PAGE_SIZE)}
            className="rounded-md border border-[var(--border)] px-2.5 py-1.5 font-medium text-[var(--ink)] disabled:opacity-40"
          >Next</button>
        </div>
      </div>

      {visibleColumns.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] py-16 text-center">
          <Inbox className="h-9 w-9 text-slate-600 mb-3" />
          <p className="text-sm font-semibold text-[var(--ink)]">No duties match these filters</p>
          <p className="mt-1 text-xs text-[var(--muted)]">
            Try clearing the search query or showing empty stages.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {visibleColumns.map((col) => {
            const itemsInCol = columnItemsMap[col.key];
            const isExpanded = expandedStages.has(col.key);
            return (
              <section
                key={col.key}
                className="flex w-full flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-sm"
              >
                {/* Accent Strip */}
                <div className={`h-1 w-full ${col.barClass}`} />

                {/* Collapsed stage row; duties are shown inside the expanded section. */}
                <button
                  type="button"
                  onClick={() => toggleStage(col.key)}
                  aria-expanded={isExpanded}
                  className={`flex w-full items-center justify-between gap-3 px-4 py-4 text-left transition hover:bg-[var(--surface-soft)] ${isExpanded ? 'border-b border-[var(--border)]' : ''} ${col.headerBgClass}`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${col.dotClass}`} />
                    <span className="truncate text-sm font-semibold text-[var(--ink)]">
                      {col.label}
                    </span>
                  </div>
                  <span className="flex shrink-0 items-center gap-3">
                    <span className={`rounded-full border px-2.5 py-0.5 font-mono text-xs font-bold ${col.badgeClass}`}>
                      {dutyCountForStage(col.key)}
                    </span>
                    <ChevronDown className={`h-4 w-4 text-[var(--muted)] transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                  </span>
                </button>

                {isExpanded && <>
                {col.key === 'ALLOCATED' && canAssignDuties && readyAllocatedItems.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--page-bg)] px-3 py-2.5 text-[11px]">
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

                {/* Landscape duty cards within this stage row */}
                <div className="grid grid-cols-1 gap-3 p-3.5 xl:grid-cols-2 2xl:grid-cols-3">
                  {itemsInCol.length === 0 ? (
                    <div className="col-span-full flex flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border)] bg-[var(--page-bg)] py-10 px-4 text-center">
                      <span className="text-xs font-medium text-[var(--muted)]">No duties in {col.label}</span>
                    </div>
                  ) : (
                    itemsInCol.map((duty) => (
                      <article
                        key={duty.id}
                        className={`grid grid-cols-1 gap-x-5 gap-y-3 rounded-lg border bg-[var(--page-bg)] p-4 shadow-sm transition hover:border-slate-500/70 md:grid-cols-[minmax(0,1.15fr)_minmax(220px,0.85fr)] ${
                          col.key === 'ALLOCATED' && selectedAllocatedSet.has(duty.id)
                            ? 'border-cyan-500/60 ring-1 ring-cyan-500/30'
                            : 'border-slate-800/90'
                        }`}
                      >
                        {/* Top Row: Duty # & Schedule */}
                        <div className="col-span-full flex items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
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
                          <div className="min-w-0 md:col-start-1">
                            <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-[var(--muted)]">Customer</p>
                            <div className="truncate text-sm font-semibold text-[var(--ink)]">
                            {duty.customer_name}
                            </div>
                          </div>
                        )}

                        {/* People-transport meta row */}
                        {(duty.booking_type || duty.passenger_count || duty.shift_label || duty.escort_required) && (() => {
                          const badge = bookingTypeBadge(duty.booking_type);
                          return (
                            <div className="flex flex-wrap items-center gap-1.5 md:col-start-2">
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
                        <div className="grid grid-cols-1 gap-1.5 text-xs md:col-start-1 md:row-start-3">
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
                          <div className="rounded-lg border border-slate-800/70 bg-slate-900/40 p-2.5 text-[11px] space-y-1.5 md:col-start-2 md:row-start-3">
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
                          <p className="rounded-lg border border-slate-800/70 bg-slate-900/40 px-2.5 py-2 text-[11px] text-slate-400 line-clamp-2 md:col-start-2 md:row-start-3">
                            {duty.notes}
                          </p>
                        ) : null}

                        {/* Booking custom fields (read-only) */}
                        {duty.booking?.custom_fields && Object.keys(duty.booking.custom_fields).length > 0 && (
                          <details className="col-span-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
                            <summary className="cursor-pointer select-none text-[11px] font-semibold text-[var(--muted)] hover:text-[var(--ink)]">
                              Trip details · {Object.keys(duty.booking.custom_fields).length} fields
                              {duty.booking.schema_name && <span className="ml-2 font-normal text-indigo-400">{duty.booking.schema_name}</span>}
                            </summary>
                            <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-[var(--border)] pt-2 sm:grid-cols-3 lg:grid-cols-4">
                              {Object.entries(duty.booking.custom_fields).map(([k, v]) => (
                                <div key={k} className="min-w-0">
                                  <div className="truncate text-[10px] text-[var(--muted)]">{k}</div>
                                  <div className="truncate text-xs font-medium text-[var(--ink)]" title={String(v)}>{String(v)}</div>
                                </div>
                              ))}
                            </div>
                          </details>
                        )}

                        {/* Milestone Advance Controls */}
                        <div className="col-span-full border-t border-slate-800/80 pt-3">
                          {col.key === 'ALLOCATED' && canAssignDuties && (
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

                          {duty.status === 'DISPATCHED' && canCompleteDuties && !isTripsLoading && readyCompletionItems.some((item) => item.id === duty.id) && (
                            <button
                              type="button"
                              onClick={() => {
                                if (window.confirm(`Mark ${duty.duty_number} complete directly from Dispatch?`)) {
                                  completeDutyMutation.mutate(duty.id);
                                }
                              }}
                              disabled={completeDutyMutation.isPending}
                              className="mt-2 w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-blue-500/30 bg-blue-500/10 py-2 text-xs font-semibold text-blue-200 transition hover:bg-blue-500/20 disabled:opacity-50"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Mark Duty Complete
                            </button>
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
                                {matchingTrip && matchingTrip.status !== 'TRIP_COMPLETED' ? (
                                  <button
                                    type="button"
                                    onClick={() => setCompleteTripModalDuty(duty)}
                                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-500/15 border border-blue-500/30 py-2 text-xs font-semibold text-blue-200 hover:bg-blue-500 hover:text-white transition"
                                  >
                                    <FileCheck2 className="h-3.5 w-3.5" />
                                    {canCompleteDuties ? 'Complete Trip & Duty' : 'Complete Trip'}
                                  </button>
                                ) : canCompleteDuties && !isTripsLoading && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const confirmMsg = matchingTrip
                                        ? `Mark ${duty.duty_number} complete and generate billing drafts?`
                                        : `Mark ${duty.duty_number} complete without trip closeout details?`;
                                      if (window.confirm(confirmMsg)) {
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
                </>}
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
            tripStatus={matchingTrip.status}
            startOdometer={matchingTrip.start_odometer}
            tripCompletionFields={matchingTrip.completion_fields}
            completionData={matchingTrip.completion_data}
            canCompleteDuty={canCompleteDuties}
            onClose={() => setCompleteTripModalDuty(null)}
            completeTripMutation={completeTripMutation}
            completeDutyMutation={completeDutyMutation}
            confirmSafeDropMutation={confirmSafeDropMutation}
          />
        );
      })()}
    </div>
  );
}

