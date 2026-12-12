import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ClipboardList,
  Search,
  AlertCircle,
  X,
  UserCheck,
  Truck,
  Send,
  CheckCircle2,
  ShieldAlert,
  ShieldCheck,
  Eye,
  Download,
  ArrowRight,
  UserCog,
  Navigation,
  ExternalLink,
  Pencil,
  Loader2,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { RowActionsMenu } from '../../components/RowActionsMenu';
import { TripLiveMapCard } from '../../components/TripLiveMapCard';
import { EditDutyModal } from './EditDutyModal';
import { getMasterSheet, type MasterSheetColumn } from '../booking-field-schemas/api';
import { useOpsWebSocket } from '../../hooks/useOpsWebSocket';
import { listCentralMembers, type CentralMember } from '../../lib/authServiceApi';
import { useAuth } from '../auth/useAuth';
import type {
  Duty,
  DutyAssignRequest,
  DutyLifecycleStatus,
  Driver,
  Vehicle,
  VehicleDriverAssignment,
} from '../../types';
import { SearchableSelect } from '../../components/SearchableSelect';

// ── CSV Export ───────────────────────────────────────────────────────────────

function escapeCsvField(val: string | number | undefined): string {
  const s = val !== undefined && val !== null ? String(val) : '';
  if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function formatMasterBookingValue(d: Duty, col: MasterSheetColumn): string {
  const b = (d.booking ?? {}) as unknown as Record<string, unknown>;
  if (col.source === 'CUSTOM') {
    const custom = (b.custom_fields as Record<string, unknown> | undefined) ?? {};
    const val = custom[col.key];
    return val !== undefined && val !== null ? String(val) : '';
  }
  if (col.key === 'customer_id') return String(b.customer_zolexora_id || b.customer_name || b.customer_id || '');
  if (col.key === 'booking_number') return String(b.booking_number || d.booking_id || '');
  if (col.key === 'route_info') {
    const ri = (b.route_info as Record<string, unknown> | undefined) ?? {};
    const pickup = String(ri.pickup_address || '');
    const drop = String(ri.drop_address || '');
    return pickup || drop ? `${pickup} -> ${drop}` : '';
  }
  const raw = b[col.key];
  if (raw === undefined || raw === null) return '';
  if (typeof raw === 'object') return JSON.stringify(raw);
  return String(raw);
}

function extractJsonSubfieldValues(raw: unknown, subKey: string): string {
  if (raw === undefined || raw === null) return '';
  if (subKey === 'weekday_index' && Array.isArray(raw)) {
    return raw.join(', ');
  }
  if (subKey.includes('[].')) {
    const [arrKey, leafKey] = subKey.split('[].');
    const arr = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)[arrKey] : undefined;
    if (!Array.isArray(arr)) return '';
    return arr
      .map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>)[leafKey] : undefined))
      .filter((v) => v !== undefined && v !== null && String(v).trim() !== '')
      .map(String)
      .join(' | ');
  }
  if (Array.isArray(raw)) {
    return raw
      .map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>)[subKey] : undefined))
      .filter((v) => v !== undefined && v !== null && String(v).trim() !== '')
      .map(String)
      .join(' | ');
  }
  if (typeof raw === 'object') {
    const val = (raw as Record<string, unknown>)[subKey];
    return val !== undefined && val !== null ? String(val) : '';
  }
  return '';
}

function downloadDutiesCSV(rows: Duty[], masterColumns: MasterSheetColumn[] = [], filename = 'duties_export.csv') {
  const exportCols: { header: string; getValue: (d: Duty) => string }[] = [];
  for (const col of masterColumns) {
    if (col.source === 'DATABASE' && col.db_type === 'JSONB' && col.key !== 'custom_fields' && (col.json_fields?.length ?? 0) > 0) {
      const activeSubfields = col.json_fields!.filter((jf) => jf.use_in_export);
      if (activeSubfields.length > 0) {
        for (const jf of activeSubfields) {
          exportCols.push({
            header: jf.label,
            getValue: (d) => {
              const b = (d.booking ?? {}) as unknown as Record<string, unknown>;
              return extractJsonSubfieldValues(b[col.key], jf.key);
            },
          });
        }
        continue;
      }
    }
    if (col.use_in_export) {
      exportCols.push({
        header: col.label,
        getValue: (d) => formatMasterBookingValue(d, col),
      });
    }
  }
  const bookingHeaders = exportCols.length > 0
    ? exportCols.map((c) => c.header)
    : ['Booking #', 'Client'];
  const dutyHeaders = [
    'Duty #', 'Duty Status', 'Driver', 'Driver Phone', 'Vehicle',
    'Supervisor', 'Supervisor Phone', 'Scheduled Start', 'Scheduled End', 'Notes',
  ];
  const lines = [[...dutyHeaders, ...bookingHeaders].map(escapeCsvField).join(',')];
  for (const d of rows) {
    const dutyVals = [
      d.duty_number,
      d.status,
      d.driver ? `${d.driver.zolexora_id || d.driver_id || ''} — ${d.driver.full_name}` : '',
      d.driver?.phone || '',
      d.vehicle?.registration_number || '',
      d.supervisor_name || '',
      d.supervisor_phone || '',
      new Date(d.scheduled_start_time).toLocaleString('en-IN'),
      new Date(d.scheduled_end_time).toLocaleString('en-IN'),
      d.notes || '',
    ];
    const bookingVals = exportCols.length > 0
      ? exportCols.map((col) => col.getValue(d))
      : [d.booking?.booking_number || d.booking_id, d.booking?.customer_name || ''];
    lines.push([...dutyVals, ...bookingVals].map(escapeCsvField).join(','));
  }
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function dutyStatusClass(status: DutyLifecycleStatus): string {
  switch (status) {
    case 'UNASSIGNED':
      return 'bg-amber-500/10 text-amber-300 border border-amber-500/20';
    case 'ASSIGNED':
    case 'ALLOCATED':
    case 'DRIVER_ACCEPTANCE_PENDING':
      return 'bg-silver-900/30 text-silver-400 border border-silver-700/20';
    case 'ACCEPTED':
    case 'DISPATCHED':
      return 'bg-navy-800/40 text-silver-300 border border-navy-600/30';
    case 'ARRIVED_PICKUP':
    case 'IN_TRANSIT':
    case 'ARRIVED_DROP':
      return 'bg-indigo-500/15 text-indigo-300 border border-indigo-500/30';
    case 'DUTY_COMPLETED':
      return 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/20';
    case 'CANCELLED':
      return 'bg-rose-500/10 text-rose-400 border border-rose-500/20';
    default:
      return 'bg-slate-700/20 text-slate-400';
  }
}

const STATUS_FILTERS: { label: string; value: string }[] = [
  { label: 'All', value: 'ALL' },
  { label: 'Unassigned', value: 'UNASSIGNED' },
  { label: 'Assigned', value: 'ASSIGNED' },
  { label: 'Dispatched', value: 'DISPATCHED' },
  { label: 'In Transit', value: 'IN_TRANSIT' },
  { label: 'Completed', value: 'DUTY_COMPLETED' },
  { label: 'Cancelled', value: 'CANCELLED' },
];

const ASSIGNABLE_STATUSES = new Set<DutyLifecycleStatus>([
  'UNASSIGNED',
  'ASSIGNED',
  'ALLOCATED',
  'DRIVER_ACCEPTANCE_PENDING',
]);

// ── Main Component ───────────────────────────────────────────────────────────

export function DutiesPage({ clientPortal = false }: { clientPortal?: boolean } = {}) {
  const queryClient = useQueryClient();
  const { zolexoraOrgId, isCommander, hasPermission } = useAuth();
  const canEditDuty =
    !clientPortal &&
    (isCommander || hasPermission('operations', 'duties', 'edit') || hasPermission('operations', 'dispatch', 'assign'));
  const canDispatchDuty =
    !clientPortal &&
    (isCommander || hasPermission('operations', 'dispatch', 'assign') || hasPermission('operations', 'duties', 'edit'));
  const { wsConnected } = useOpsWebSocket({
    invalidateKeys: [['duties'], ['trip-events']],
  });

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [selectedDuty, setSelectedDuty] = useState<Duty | null>(null);
  const [selectedDutyIds, setSelectedDutyIds] = useState<string[]>([]);
  const [viewDuty, setViewDuty] = useState<Duty | null>(null);
  const [editingDuty, setEditingDuty] = useState<Duty | null>(null);
  const [isAssignModalOpen, setIsAssignModalOpen] = useState(false);
  const [formError, setFormError] = useState('');
  const [actionError, setActionError] = useState('');

  const [assignmentForm, setAssignmentForm] = useState<DutyAssignRequest>({
    driver_id: '',
    vehicle_id: '',
    supervisor_id: '',
    supervisor_name: '',
    supervisor_phone: '',
  });
  const [supervisorMode, setSupervisorMode] = useState<'member' | 'custom'>('member');

  // Fetch Duties
  const { data: duties, isLoading: isDutiesLoading } = useQuery({
    queryKey: ['duties'],
    queryFn: () => apiClient<Duty[]>('/api/v1/duties?limit=1000'),
  });

  // Fetch Drivers only when assigning or viewing details
  const { data: drivers } = useQuery({
    queryKey: ['drivers'],
    queryFn: () => apiClient<Driver[]>('/api/v1/drivers?limit=200'),
    enabled: canDispatchDuty && (isAssignModalOpen || Boolean(viewDuty)),
  });

  // Fetch Vehicles only when assigning, viewing details, or editing duty
  const { data: vehicles } = useQuery({
    queryKey: ['vehicles'],
    queryFn: () => apiClient<Vehicle[]>('/api/v1/vehicles?limit=200'),
    enabled: (canEditDuty || canDispatchDuty) && (isAssignModalOpen || Boolean(viewDuty) || Boolean(editingDuty)),
  });

  // Fetch Active Vehicle-Driver Pairings when assigning
  const { data: activePairings = [] } = useQuery({
    queryKey: ['vehicle-driver-assignments-active'],
    queryFn: () =>
      apiClient<VehicleDriverAssignment[]>(
        '/api/v1/operations/vehicle-driver-assignments?active_only=true&limit=500',
      ),
    enabled: canDispatchDuty && isAssignModalOpen,
  });

  const activePairingByVehicle = new Map(activePairings.map((p) => [p.vehicle_id, p]));
  const selectedVehiclePairing = assignmentForm.vehicle_id
    ? activePairingByVehicle.get(assignmentForm.vehicle_id)
    : undefined;

  // Fetch Organisation Members only when supervisor assignment dialog is open
  const { data: members = [] } = useQuery({
    queryKey: ['central-members', zolexoraOrgId],
    queryFn: () => listCentralMembers(zolexoraOrgId!),
    enabled: canDispatchDuty && isAssignModalOpen && !!zolexoraOrgId,
  });

  const { data: masterSheet } = useQuery({
    queryKey: ['master-sheet', 'PASSENGER'],
    queryFn: () => getMasterSheet('PASSENGER'),
    // Master Sheet configuration lives in General Settings; Duties only reads
    // the saved definition when preparing CSV exports.
    enabled: !clientPortal,
  });

  const activeMembers = members.filter((m) => m.status === 'active');

  // Assign Driver, Vehicle & Supervisor Mutation
  const assignMutation = useMutation({
    mutationFn: ({ dutyId, data }: { dutyId: string; data: DutyAssignRequest }) =>
      apiClient<Duty>(`/api/v1/duties/${dutyId}/assign`, {
        method: 'POST',
        body: JSON.stringify({
          driver_id: data.driver_id || undefined,
          vehicle_id: data.vehicle_id,
          supervisor_id: data.supervisor_id || undefined,
          supervisor_name: data.supervisor_name?.trim() || undefined,
          supervisor_phone: data.supervisor_phone?.trim() || undefined,
        }),
      }),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      setIsAssignModalOpen(false);
      setSelectedDuty(null);
      setFormError('');
      if (viewDuty?.id === updated.id) setViewDuty(updated);
    },
    onError: (err: Error) => setFormError(err.message),
  });

  // Dispatch Duty Mutation
  const dispatchMutation = useMutation({
    mutationFn: (dutyId: string) =>
      apiClient<Duty>(`/api/v1/duties/${dutyId}/dispatch`, { method: 'POST' }),
    onSuccess: (updated) => {
      setActionError('');
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      queryClient.invalidateQueries({ queryKey: ['dispatch-board'] });
      if (viewDuty?.id === updated.id) setViewDuty(updated);
    },
    onError: (err: Error) => setActionError(`Failed to dispatch duty: ${err.message}`),
  });

  // Bulk Dispatch Mutation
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
      setActionError('');
      setSelectedDutyIds([]);
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      queryClient.invalidateQueries({ queryKey: ['dispatch-board'] });
      if (res.skipped_count > 0) {
        toast.warning(
          `Dispatched ${res.dispatched_count} dut${res.dispatched_count === 1 ? 'y' : 'ies'}; skipped ${res.skipped_count}.`,
          { description: res.skipped_reasons?.slice(0, 3).join(' • ') },
        );
      } else {
        toast.success(`Dispatched ${res.dispatched_count} dut${res.dispatched_count === 1 ? 'y' : 'ies'}`);
      }
    },
    onError: (err: Error) => setActionError(`Bulk dispatch failed: ${err.message}`),
  });

  // Driver Accept Mutation
  const acceptMutation = useMutation({
    mutationFn: (dutyId: string) =>
      apiClient<Duty>(`/api/v1/duties/${dutyId}/accept`, { method: 'POST' }),
    onSuccess: (updated) => {
      setActionError('');
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      if (viewDuty?.id === updated.id) setViewDuty(updated);
    },
    onError: (err: Error) => setActionError(`Error accepting duty: ${err.message}`),
  });

  const openAssignModal = (d: Duty) => {
    setSelectedDuty(d);
    const matchedMember = d.supervisor_id
      ? activeMembers.find((m) => m.id === d.supervisor_id || m.user_id === d.supervisor_id)
      : undefined;
    const useCustom = Boolean(!matchedMember && (d.supervisor_name || activeMembers.length === 0));
    setSupervisorMode(useCustom ? 'custom' : 'member');
    setAssignmentForm({
      driver_id: d.driver_id || '',
      vehicle_id: d.vehicle_id || '',
      supervisor_id: matchedMember ? (matchedMember.user_id || matchedMember.id) : (d.supervisor_id || ''),
      supervisor_name: d.supervisor_name || '',
      supervisor_phone: d.supervisor_phone || '',
    });
    setFormError('');
    setIsAssignModalOpen(true);
  };

  const handleMemberSelect = (memberIdOrUserId: string) => {
    if (!memberIdOrUserId) {
      setAssignmentForm((prev) => ({ ...prev, supervisor_id: '', supervisor_name: '', supervisor_phone: '' }));
      return;
    }
    const m: CentralMember | undefined = activeMembers.find(
      (mem) => (mem.user_id || mem.id) === memberIdOrUserId || mem.id === memberIdOrUserId
    );
    if (m) {
      setAssignmentForm((prev) => ({
        ...prev,
        supervisor_id: m.user_id || m.id,
        supervisor_name: m.display_name || m.email || m.phone_number || 'Supervisor',
        supervisor_phone: m.phone_number || '',
      }));
    }
  };

  const getDriverLabel = (d: Duty) => {
    if (d.driver) return `${d.driver.zolexora_id || d.driver_id || 'Driver'} — ${d.driver.full_name} (${d.driver.phone})`;
    if (!d.driver_id) return 'Unassigned';
    const drv = drivers?.find((x) => x.id === d.driver_id);
    return drv ? `${drv.zolexora_id || d.driver_id} — ${drv.full_name} (${drv.phone})` : d.driver_id.slice(0, 8);
  };

  const getVehicleLabel = (d: Duty) => {
    if (d.vehicle) return d.vehicle.registration_number;
    if (!d.vehicle_id) return 'Unassigned';
    const veh = vehicles?.find((x) => x.id === d.vehicle_id);
    return veh ? `${veh.registration_number} (${veh.vehicle_type})` : d.vehicle_id.slice(0, 8);
  };

  const filteredDuties = duties?.filter((duty) => {
    const matchStatus = statusFilter === 'ALL' || duty.status === statusFilter;
    const q = search.toLowerCase();
    const matchSearch = !q || (
      duty.duty_number.toLowerCase().includes(q) ||
      (duty.booking?.booking_number || '').toLowerCase().includes(q) ||
      (duty.booking?.customer_name || '').toLowerCase().includes(q) ||
      (duty.driver?.full_name || '').toLowerCase().includes(q) ||
      (duty.vehicle?.registration_number || '').toLowerCase().includes(q) ||
      (duty.supervisor_name || '').toLowerCase().includes(q)
    );
    return matchStatus && matchSearch;
  });

  const isDutyDispatchable = (d: Duty) =>
    Boolean(d.driver_id && d.vehicle_id && (d.status === 'ASSIGNED' || d.status === 'ACCEPTED'));
  const visibleDutiesList = filteredDuties ?? [];
  const visibleDispatchableDuties = visibleDutiesList.filter(isDutyDispatchable);
  const selectedIdSet = new Set(selectedDutyIds);
  const selectedDispatchableIds = visibleDutiesList
    .filter((d) => selectedIdSet.has(d.id) && isDutyDispatchable(d))
    .map((d) => d.id);
  const toggleDutySelection = (id: string) =>
    setSelectedDutyIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const toggleSelectVisibleDuties = (ids: string[]) => {
    const allChecked = ids.length > 0 && ids.every((id) => selectedIdSet.has(id));
    setSelectedDutyIds((prev) =>
      allChecked ? prev.filter((x) => !ids.includes(x)) : Array.from(new Set([...prev, ...ids])),
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">
            {clientPortal ? 'Live Trip Tracking' : 'Duty Management & Allocation'}
          </h1>
          <p className="text-sm text-slate-400">
            {clientPortal
              ? 'Monitor assigned vehicles, real-time GPS coordinates, and trip milestones.'
              : 'Assign drivers, vehicles, and trip supervisors, then dispatch duties.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start">
          <div
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${
              wsConnected
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-slate-700 bg-slate-800 text-slate-400'
            }`}
          >
            <span className={`h-2 w-2 rounded-full ${wsConnected ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
            {wsConnected ? 'WebSocket Live' : 'Live Sync'}
          </div>
          <button
            onClick={() => {
              if (!duties || duties.length === 0) return;
              downloadDutiesCSV(filteredDuties || duties, masterSheet?.columns ?? []);
            }}
            disabled={!duties || duties.length === 0}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-300 hover:bg-slate-700 hover:text-white transition disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Download className="h-4 w-4" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Inline action error */}
      {actionError && (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-rose-500/10 border border-rose-500/20 px-4 py-3 text-sm text-rose-400">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button onClick={() => setActionError('')} className="text-rose-400 hover:text-rose-200">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Filters & Search */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex flex-wrap gap-2">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f.value}
              onClick={() => setStatusFilter(f.value)}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                statusFilter === f.value
                  ? 'bg-navy-600 text-white'
                  : 'bg-slate-800 text-slate-400 hover:text-white hover:bg-slate-700'
              }`}
            >
              {f.label}
              {duties && (
                <span className="ml-1.5 opacity-70">
                  ({f.value === 'ALL' ? duties.length : duties.filter((d) => d.status === f.value).length})
                </span>
              )}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2 max-w-xs w-full">
          <Search className="h-4 w-4 text-slate-500 shrink-0" />
          <input
            type="text"
            placeholder="Search duty, booking, driver, supervisor..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none w-full"
          />
        </div>
      </div>

      {/* Bulk Dispatch Toolbar */}
      {canDispatchDuty && visibleDutiesList.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={bulkDispatchMutation.isPending || visibleDispatchableDuties.length === 0}
              onClick={() => setSelectedDutyIds(visibleDispatchableDuties.map((d) => d.id))}
              className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              Select All Ready to Dispatch ({visibleDispatchableDuties.length})
            </button>
            {selectedDutyIds.length > 0 && (
              <button
                type="button"
                disabled={bulkDispatchMutation.isPending}
                onClick={() => setSelectedDutyIds([])}
                className="text-slate-400 hover:text-white disabled:opacity-40"
              >
                Clear ({selectedDutyIds.length} selected)
              </button>
            )}
          </div>
          {selectedDispatchableIds.length > 0 && (
            <button
              type="button"
              disabled={bulkDispatchMutation.isPending}
              onClick={() => bulkDispatchMutation.mutate(selectedDispatchableIds)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              {bulkDispatchMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              Dispatch Selected ({selectedDispatchableIds.length})
            </button>
          )}
        </div>
      )}

      {/* Duties Table */}
      <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-900/40">
        <table className="w-full text-left text-sm text-slate-300">
          <thead className="border-b border-slate-800 bg-slate-950/80 text-xs font-semibold uppercase tracking-wider text-slate-400">
            <tr>
              {canDispatchDuty && (
                <th className="w-10 px-4 py-3.5">
                  <input
                    type="checkbox"
                    aria-label="Select all visible dispatchable duties"
                    disabled={visibleDispatchableDuties.length === 0}
                    checked={
                      visibleDispatchableDuties.length > 0 &&
                      visibleDispatchableDuties.every((d) => selectedIdSet.has(d.id))
                    }
                    onChange={() => toggleSelectVisibleDuties(visibleDispatchableDuties.map((d) => d.id))}
                    className="h-4 w-4 rounded border-slate-700 bg-slate-900 disabled:opacity-40"
                  />
                </th>
              )}
              <th className="px-5 py-3.5">Duty &amp; Booking</th>
              <th className="px-5 py-3.5">Driver &amp; Vehicle</th>
              <th className="px-5 py-3.5">Supervisor</th>
              <th className="px-5 py-3.5">Scheduled Window</th>
              <th className="px-5 py-3.5">Status</th>
              <th className="px-5 py-3.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {isDutiesLoading ? (
              <tr>
                <td colSpan={canDispatchDuty ? 7 : 6} className="px-5 py-8 text-center text-slate-500">
                  Loading transport duties...
                </td>
              </tr>
            ) : visibleDutiesList.length === 0 ? (
              <tr>
                <td colSpan={canDispatchDuty ? 7 : 6} className="px-5 py-12 text-center text-slate-500">
                  <ClipboardList className="mx-auto h-8 w-8 text-slate-600 mb-2" />
                  No duty rosters matching filter.
                </td>
              </tr>
            ) : (
              visibleDutiesList.map((duty) => (
                <tr key={duty.id} className="hover:bg-slate-800/30 transition">
                  {canDispatchDuty && (
                    <td className="px-4 py-4">
                      <input
                        type="checkbox"
                        aria-label={`Select duty ${duty.duty_number}`}
                        disabled={!isDutyDispatchable(duty)}
                        checked={selectedIdSet.has(duty.id)}
                        onChange={() => toggleDutySelection(duty.id)}
                        className="h-4 w-4 rounded border-slate-700 bg-slate-900 disabled:opacity-30"
                      />
                    </td>
                  )}
                  <td className="px-5 py-4">
                    <div className="font-mono font-semibold text-white">{duty.duty_number}</div>
                    {duty.booking && (
                      <div className="text-xs text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-silver-400">{duty.booking.booking_number}</span>
                        {duty.booking.customer_name && <span>· {duty.booking.customer_name}</span>}
                        {duty.booking.operating_unit_name && (
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                            {duty.booking.operating_unit_name}
                          </span>
                        )}
                      </div>
                    )}
                    {duty.notes && (
                      <p className="text-[11px] text-slate-500 mt-0.5 max-w-xs truncate">{duty.notes}</p>
                    )}
                  </td>
                  <td className="px-5 py-4 text-xs space-y-1">
                    <div className="flex items-center gap-1.5 text-slate-200">
                      <UserCheck className={`h-3.5 w-3.5 shrink-0 ${duty.driver_id ? 'text-silver-300' : 'text-slate-600'}`} />
                      <span className={duty.driver_id ? '' : 'text-slate-500 italic'}>{getDriverLabel(duty)}</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-slate-300 font-mono">
                      <Truck className={`h-3.5 w-3.5 shrink-0 ${duty.vehicle_id ? 'text-silver-400' : 'text-slate-600'}`} />
                      <span className={duty.vehicle_id ? '' : 'text-slate-500 italic font-sans'}>{getVehicleLabel(duty)}</span>
                    </div>
                  </td>
                  <td className="px-5 py-4 text-xs">
                    {duty.supervisor_name ? (
                      <div className="flex items-start gap-1.5">
                        <UserCog className="h-3.5 w-3.5 text-indigo-300 shrink-0 mt-0.5" />
                        <div>
                          <div className="text-slate-200 font-medium">{duty.supervisor_name}</div>
                          {duty.supervisor_phone && (
                            <div className="text-slate-500 font-mono text-[11px]">{duty.supervisor_phone}</div>
                          )}
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-500 italic">Not assigned</span>
                    )}
                  </td>
                  <td className="px-5 py-4 text-xs text-slate-300">
                    <div>{new Date(duty.scheduled_start_time).toLocaleString('en-IN')}</div>
                    <div className="text-slate-500">to {new Date(duty.scheduled_end_time).toLocaleTimeString('en-IN')}</div>
                  </td>
                  <td className="px-5 py-4">
                    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${dutyStatusClass(duty.status)}`}>
                      {duty.status}
                    </span>
                  </td>
                  <td className="px-5 py-4 text-right">
                    <RowActionsMenu
                      items={[
                        {
                          key: 'view',
                          label: duty.trip ? 'Track Live' : 'View Details',
                          icon: duty.trip ? (
                            <Navigation className="h-3.5 w-3.5 text-cyan-400" />
                          ) : (
                            <Eye className="h-3.5 w-3.5 text-silver-300" />
                          ),
                          onClick: () => setViewDuty(duty),
                        },
                        {
                          key: 'edit',
                          label: 'Edit Duty',
                          icon: <Pencil className="h-3.5 w-3.5" />,
                          tone: 'amber',
                          hidden: !canEditDuty || duty.status === 'DUTY_COMPLETED' || duty.status === 'CANCELLED',
                          onClick: () => setEditingDuty(duty),
                        },
                        {
                          key: 'allocate',
                          label: duty.driver_id && duty.vehicle_id ? 'Reallocate Crew' : 'Allocate Crew',
                          icon: <UserCog className="h-3.5 w-3.5" />,
                          hidden: !canDispatchDuty || !ASSIGNABLE_STATUSES.has(duty.status),
                          onClick: () => openAssignModal(duty),
                        },
                        {
                          key: 'dispatch',
                          label: 'Dispatch',
                          icon: <Send className="h-3.5 w-3.5" />,
                          tone: 'cyan',
                          hidden: !canDispatchDuty || !isDutyDispatchable(duty),
                          disabled: dispatchMutation.isPending,
                          onClick: () => dispatchMutation.mutate(duty.id),
                        },
                        {
                          key: 'accept',
                          label: 'Accept',
                          icon: <CheckCircle2 className="h-3.5 w-3.5" />,
                          tone: 'emerald',
                          hidden:
                            clientPortal ||
                            (duty.status !== 'ASSIGNED' && duty.status !== 'DRIVER_ACCEPTANCE_PENDING'),
                          disabled: acceptMutation.isPending,
                          onClick: () => acceptMutation.mutate(duty.id),
                        },
                      ]}
                    />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* ── View Duty Detail & Live GPS Modal ──────────────────────────────── */}
      {viewDuty && (
        <FormModal
          onClose={() => setViewDuty(null)}
          size={viewDuty.trip ? 'wide' : 'compact'}
          title={
            <span className="inline-flex flex-wrap items-center gap-2.5">
              <span className="font-mono">{viewDuty.duty_number}</span>
              <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${dutyStatusClass(viewDuty.status)}`}>
                {viewDuty.status}
              </span>
            </span>
          }
          subtitle={
            viewDuty.booking
              ? `Booking ${viewDuty.booking.booking_number}${viewDuty.booking.customer_name ? ` · ${viewDuty.booking.customer_name}` : ''}`
              : undefined
          }
          headerActions={
            <>
              {viewDuty.trip?.share_token && (
                <a
                  href={`/t/${viewDuty.trip.share_token}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-700 transition"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Public Map
                </a>
              )}
              <button
                type="button"
                onClick={() => downloadDutiesCSV([viewDuty], masterSheet?.columns ?? [], `duty_${viewDuty.duty_number}.csv`)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-700 transition"
              >
                <Download className="h-3.5 w-3.5" />
                CSV
              </button>
            </>
          }
          footer={
            <>
              {canEditDuty && viewDuty.status !== 'DUTY_COMPLETED' && viewDuty.status !== 'CANCELLED' && (
                <button
                  type="button"
                  onClick={() => setEditingDuty(viewDuty)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2 text-sm font-medium text-amber-300 hover:bg-amber-500/20 transition"
                >
                  <Pencil className="h-4 w-4" />
                  Edit Duty
                </button>
              )}
              {canDispatchDuty && ASSIGNABLE_STATUSES.has(viewDuty.status) && (
                <button
                  type="button"
                  onClick={() => openAssignModal(viewDuty)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700 transition"
                >
                  <ShieldCheck className="h-4 w-4 text-silver-300" />
                  {viewDuty.driver_id && viewDuty.vehicle_id ? 'Reallocate Crew' : 'Allocate Crew'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setViewDuty(null)}
                className="rounded-xl bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-500 transition"
              >
                Close
              </button>
            </>
          }
        >

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              {/* Allocation Card */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Assigned Crew &amp; Fleet</h3>
                <div>
                  <div className="text-[11px] text-slate-500">Driver</div>
                  <div className="text-white text-xs font-medium">{getDriverLabel(viewDuty)}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Vehicle</div>
                  <div className="text-white font-mono text-xs">{getVehicleLabel(viewDuty)}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Supervisor</div>
                  {viewDuty.supervisor_name ? (
                    <div className="text-indigo-300 text-xs font-medium">
                      {viewDuty.supervisor_name}
                      {viewDuty.supervisor_phone && <span className="text-slate-400 font-mono"> · {viewDuty.supervisor_phone}</span>}
                    </div>
                  ) : (
                    <div className="text-slate-500 text-xs italic">Not assigned</div>
                  )}
                </div>
              </div>

              {/* Schedule & Route Card */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Schedule &amp; Route</h3>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="text-[11px] text-slate-500">Start</div>
                    <div className="text-white text-xs">{new Date(viewDuty.scheduled_start_time).toLocaleString('en-IN')}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">End</div>
                    <div className="text-white text-xs">{new Date(viewDuty.scheduled_end_time).toLocaleString('en-IN')}</div>
                  </div>
                </div>
                {viewDuty.booking && (
                  <div>
                    <div className="text-[11px] text-slate-500">Route</div>
                    <div className="flex items-center gap-1.5 text-xs text-slate-200 mt-0.5">
                      <span>{viewDuty.booking.pickup_address}</span>
                      <ArrowRight className="h-3 w-3 shrink-0 text-slate-500" />
                      <span className="text-slate-400">{viewDuty.booking.drop_address}</span>
                    </div>
                  </div>
                )}
                {viewDuty.notes && (
                  <div>
                    <div className="text-[11px] text-slate-500">Notes</div>
                    <div className="text-xs text-slate-300">{viewDuty.notes}</div>
                  </div>
                )}
                {viewDuty.booking?.custom_fields && Object.keys(viewDuty.booking.custom_fields).length > 0 && (
                  <div>
                    <div className="text-[11px] text-slate-500 mb-1">
                      Booking Fields
                      {viewDuty.booking.schema_name && (
                        <span className="ml-1.5 font-mono text-[10px] text-indigo-400">[{viewDuty.booking.schema_name}]</span>
                      )}
                    </div>
                    <div className="rounded-lg border border-slate-800/70 bg-slate-900/40 p-2 space-y-1">
                      {Object.entries(viewDuty.booking.custom_fields).map(([k, v]) => (
                        <div key={k} className="flex items-center gap-2 text-xs">
                          <span className="text-slate-500 shrink-0">{k}:</span>
                          <span className="text-slate-300 font-mono">{String(v)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {viewDuty.trip && (
              <div className="border-t border-slate-800 pt-4">
                <TripLiveMapCard
                  tripId={viewDuty.trip.id}
                  tripNumber={viewDuty.trip.trip_number}
                  compact
                />
              </div>
            )}
        </FormModal>
      )}

      {/* ── Allocation Modal (Driver, Vehicle & Supervisor) ────────────────── */}
      {canDispatchDuty && isAssignModalOpen && selectedDuty && (
        <FormModal
          onClose={() => setIsAssignModalOpen(false)}
          size="compact"
          title="Allocate Driver, Vehicle & Supervisor"
          subtitle={
            <>
              Duty <span className="font-mono text-silver-400 font-semibold">{selectedDuty.duty_number}</span>
            </>
          }
          error={formError}
          onSubmit={(e) => {
            e.preventDefault();
            assignMutation.mutate({
              dutyId: selectedDuty.id,
              data: assignmentForm,
            });
          }}
          footer={
            <>
              <button
                type="button"
                onClick={() => setIsAssignModalOpen(false)}
                className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={assignMutation.isPending}
                className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-600 transition disabled:opacity-50"
              >
                {assignMutation.isPending ? 'Verifying & Allocating...' : 'Confirm Allocation'}
              </button>
            </>
          }
        >
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">Select Vehicle *</label>
                <SearchableSelect
                  required
                  value={assignmentForm.vehicle_id}
                  onChange={(e) => {
                    const nextVehicleId = e.target.value;
                    const paired = nextVehicleId ? activePairingByVehicle.get(nextVehicleId) : undefined;
                    setAssignmentForm((prev) => ({
                      ...prev,
                      vehicle_id: nextVehicleId,
                      driver_id: paired ? paired.driver_id : prev.driver_id,
                    }));
                  }}
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
                >
                  <option value="">Select a fleet vehicle...</option>
                  {vehicles?.map((v) => {
                    const paired = activePairingByVehicle.get(v.id);
                    return (
                      <option key={v.id} value={v.id}>
                        {v.registration_number} — {v.vehicle_type}
                        {paired?.driver_name ? ` (Driver: ${paired.driver_name})` : ''} ({v.status})
                      </option>
                    );
                  })}
                </SearchableSelect>
                {selectedVehiclePairing && (
                  <p className="mt-1 text-[11px] text-emerald-300">
                    Auto-linked driver: {selectedVehiclePairing.driver_name} (from Driver-Vehicle Pairing — no manual driver selection needed).
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Select Driver {selectedVehiclePairing ? '(Auto-linked / Optional Override)' : '*'}
                </label>
                <SearchableSelect
                  required={!selectedVehiclePairing}
                  value={assignmentForm.driver_id || ''}
                  onChange={(e) => setAssignmentForm({ ...assignmentForm, driver_id: e.target.value })}
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
                >
                  <option value="">
                    {selectedVehiclePairing
                      ? `Use linked driver (${selectedVehiclePairing.driver_name})`
                      : 'Select an enrolled driver...'}
                  </option>
                  {drivers?.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.zolexora_id || d.id} — {d.full_name} — {d.license_number} ({d.status})
                    </option>
                  ))}
                </SearchableSelect>
              </div>

              {/* Supervisor Section */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-indigo-300 flex items-center gap-1.5">
                    <UserCog className="h-3.5 w-3.5" />
                    Supervisor (Optional)
                  </span>
                  {activeMembers.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const nextMode = supervisorMode === 'member' ? 'custom' : 'member';
                        setSupervisorMode(nextMode);
                        if (nextMode === 'custom') {
                          setAssignmentForm((prev) => ({ ...prev, supervisor_id: '' }));
                        }
                      }}
                      className="text-[11px] font-medium text-slate-400 hover:text-white underline"
                    >
                      {supervisorMode === 'member' ? 'Enter manually' : 'Pick from team'}
                    </button>
                  )}
                </div>

                {supervisorMode === 'member' && activeMembers.length > 0 ? (
                  <div>
                    <SearchableSelect
                      value={assignmentForm.supervisor_id || ''}
                      onChange={(e) => handleMemberSelect(e.target.value)}
                      className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
                    >
                      <option value="">No supervisor assigned</option>
                      {activeMembers.map((m) => {
                        const val = m.user_id || m.id;
                        const label = m.display_name || m.email || m.phone_number || m.zolexora_id;
                        const roleTag = m.roles?.[0]?.name ? ` · ${m.roles[0].name}` : '';
                        return (
                          <option key={m.id} value={val}>
                            {label}{roleTag}
                          </option>
                        );
                      })}
                    </SearchableSelect>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">Supervisor Name</label>
                      <input
                        type="text"
                        placeholder="e.g. Rajesh Verma"
                        value={assignmentForm.supervisor_name || ''}
                        onChange={(e) =>
                          setAssignmentForm({ ...assignmentForm, supervisor_id: '', supervisor_name: e.target.value })
                        }
                        className="w-full rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">Supervisor Phone</label>
                      <input
                        type="text"
                        placeholder="+91 98765 43210"
                        value={assignmentForm.supervisor_phone || ''}
                        onChange={(e) =>
                          setAssignmentForm({ ...assignmentForm, supervisor_phone: e.target.value })
                        }
                        className="w-full rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-slate-800/80 bg-slate-950/60 p-3 text-xs text-slate-400">
                <div className="flex items-center gap-1.5 font-semibold text-slate-300 mb-1">
                  <ShieldAlert className="h-3.5 w-3.5 text-silver-500" />
                  Compliance &amp; Conflict Prevention
                </div>
                Checks driver commercial license validity and rejects overlapping duty assignments for drivers and vehicles.
              </div>
        </FormModal>
      )}

      {canEditDuty && editingDuty && (
        <EditDutyModal
          duty={editingDuty}
          vehicles={vehicles ?? []}
          onClose={() => setEditingDuty(null)}
          onUpdated={(updated) => {
            if (viewDuty?.id === updated.id) setViewDuty(updated);
          }}
        />
      )}

    </div>
  );
}
