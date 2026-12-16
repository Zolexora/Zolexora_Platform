import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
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
  Upload,
  UserCog,
  Navigation,
  ExternalLink,
  Pencil,
  Loader2,
  MapPin,
  Gauge,
  FileCheck2,
  XCircle,
  Phone,
  Users,
  FileText,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { RowActionsMenu, type RowActionItem } from '../../components/RowActionsMenu';
import { TripLiveMapCard } from '../../components/TripLiveMapCard';
import { EditDutyModal } from './EditDutyModal';
import { downloadCsv, parseBulkEditCsv, type BulkEditCsvRow } from '../bulkEditCsv';
import { getRouteAddresses } from '../bookings/exportBookingsCsv';
import {
  CompleteTripModal,
  StartTripModal,
  getDutySafeDropState,
  useDutyExecutionActions,
} from './TripExecutionModals';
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
    const route = getRouteAddresses({
      service_type: String(b.service_type || ''),
      route_info: b.route_info as Record<string, unknown> | undefined,
    });
    return route.pickup || route.drop ? `${route.pickup} -> ${route.drop}` : '';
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
    case 'STARTED':
      return 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30';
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
  { label: 'Started', value: 'STARTED' },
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
  const canCompleteDuty = !clientPortal && (isCommander || hasPermission('operations', 'duties', 'complete'));
  const canDispatchDuty =
    !clientPortal &&
    (isCommander || hasPermission('operations', 'dispatch', 'assign') || hasPermission('operations', 'duties', 'edit'));
  const { wsConnected } = useOpsWebSocket({
    invalidateKeys: [['duties'], ['trip-events']],
  });

  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>(() => searchParams.get('status') || 'ALL');
  const [selectedDuty, setSelectedDuty] = useState<Duty | null>(null);
  const [selectedDutyIds, setSelectedDutyIds] = useState<string[]>([]);
  const [isBulkEditOpen, setIsBulkEditOpen] = useState(false);
  const [bulkEditCsvRows, setBulkEditCsvRows] = useState<BulkEditCsvRow[]>([]);
  const [bulkEditCsvError, setBulkEditCsvError] = useState('');
  const bulkEditFileRef = useRef<HTMLInputElement>(null);
  const [viewDuty, setViewDuty] = useState<Duty | null>(null);
  const [editingDuty, setEditingDuty] = useState<Duty | null>(null);
  const [startTripDuty, setStartTripDuty] = useState<Duty | null>(null);
  const [completeTripDuty, setCompleteTripDuty] = useState<Duty | null>(null);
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

  const requestedDutyId = searchParams.get('dutyId');
  useEffect(() => {
    if (!requestedDutyId || !duties?.length) return;
    const matched = duties.find((d) => d.id === requestedDutyId);
    if (matched) setViewDuty(matched);
  }, [requestedDutyId, duties]);

  const closeDetailModal = () => {
    setViewDuty(null);
    if (searchParams.has('dutyId')) {
      const next = new URLSearchParams(searchParams);
      next.delete('dutyId');
      setSearchParams(next, { replace: true });
    }
  };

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
        '/api/v1/operations/vehicle-driver-assignments/active-for-duty-assignment?limit=500',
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
      queryClient.invalidateQueries({ queryKey: ['dispatch-board'] });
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

  const bulkCompleteMutation = useMutation({
    mutationFn: (dutyIds: string[]) =>
      apiClient<{
        completed_count: number;
        skipped_count: number;
        duty_ids: string[];
        skipped_reasons?: string[];
      }>('/api/v1/duties/bulk-complete', {
        method: 'POST',
        body: JSON.stringify({ duty_ids: dutyIds }),
      }),
    onSuccess: (res) => {
      setSelectedDutyIds([]);
      setActionError('');
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      queryClient.invalidateQueries({ queryKey: ['dispatch-board'] });
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      if (res.skipped_count > 0) {
        toast.warning(`Completed ${res.completed_count}; skipped ${res.skipped_count}.`, {
          description: res.skipped_reasons?.slice(0, 3).join(' • '),
        });
      } else {
        toast.success(`Completed ${res.completed_count} duties`);
      }
    },
    onError: (err: Error) => setActionError(`Bulk completion failed: ${err.message}`),
  });

  const bulkEditMutation = useMutation({
    mutationFn: (payload: { items: Array<{ duty_id: string; updates: Record<string, unknown> }> }) =>
      apiClient<{ updated_count: number; skipped_count: number; skipped_reasons: string[] }>(
        '/api/v1/duties/bulk-update',
        { method: 'PATCH', body: JSON.stringify(payload) },
      ),
    onSuccess: (res) => {
      setSelectedDutyIds([]);
      setIsBulkEditOpen(false);
      setBulkEditCsvRows([]);
      setBulkEditCsvError('');
      if (bulkEditFileRef.current) bulkEditFileRef.current.value = '';
      setActionError('');
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      queryClient.invalidateQueries({ queryKey: ['dispatch-board'] });
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      if (res.skipped_count) {
        toast.warning(`Updated ${res.updated_count}; skipped ${res.skipped_count}.`, {
          description: res.skipped_reasons?.slice(0, 3).join(' • '),
        });
      } else {
        toast.success(`Updated ${res.updated_count} duties`);
      }
    },
    onError: (err: Error) => setActionError(`Bulk duty edit failed: ${err.message}`),
  });

  const {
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
  } = useDutyExecutionActions();

  const handleRejectDuty = (duty: Duty) => {
    const reason = window.prompt(`Reject duty ${duty.duty_number}? Optional reason:`);
    if (reason === null) return;
    rejectMutation.mutate({ dutyId: duty.id, reason });
  };

  const getExecutionActions = (duty: Duty): RowActionItem[] => {
    if (clientPortal) return [];
    const { escortRequired, safeDropConfirmed } = getDutySafeDropState(duty);
    const items: RowActionItem[] = [];

    if (duty.status === 'ASSIGNED' || duty.status === 'DRIVER_ACCEPTANCE_PENDING') {
      items.push({
        key: 'accept',
        label: 'Accept',
        icon: <CheckCircle2 className="h-3.5 w-3.5" />,
        tone: 'emerald',
        disabled: acceptMutation.isPending,
        onClick: () => acceptMutation.mutate(duty.id),
      });
    }
    if (
      duty.status === 'ASSIGNED' ||
      duty.status === 'DRIVER_ACCEPTANCE_PENDING' ||
      duty.status === 'DISPATCHED'
    ) {
      items.push({
        key: 'reject',
        label: 'Reject',
        icon: <XCircle className="h-3.5 w-3.5" />,
        tone: 'rose',
        disabled: rejectMutation.isPending,
        onClick: () => handleRejectDuty(duty),
      });
    }
    if (duty.status === 'DISPATCHED' || ((duty.status === 'STARTED' || duty.status === 'IN_TRANSIT') && !duty.trip)) {
      items.push({
        key: 'start-duty',
        label: duty.status === 'DISPATCHED' ? 'Start Duty' : 'Start Trip',
        icon: <Gauge className="h-3.5 w-3.5" />,
        tone: 'primary',
        disabled: startTripMutation.isPending,
        onClick: () => setStartTripDuty(duty),
      });
    }
    if (duty.status === 'STARTED') {
      items.push({
        key: 'arrived-pickup',
        label: 'Arrived at Pickup',
        icon: <MapPin className="h-3.5 w-3.5" />,
        tone: 'cyan',
        disabled: arrivePickupMutation.isPending,
        onClick: () => arrivePickupMutation.mutate(duty.id),
      });
    }
    if (duty.status === 'ARRIVED_PICKUP') {
      items.push({
        key: 'start-transit',
        label: 'Start Transit',
        icon: <Navigation className="h-3.5 w-3.5" />,
        tone: 'primary',
        disabled: startTransitMutation.isPending,
        onClick: () => startTransitMutation.mutate(duty.id),
      });
    }
    if (duty.status === 'IN_TRANSIT') {
      items.push({
        key: 'arrived-drop',
        label: 'Arrived at Drop',
        icon: <Navigation className="h-3.5 w-3.5" />,
        tone: 'emerald',
        disabled: arriveDropMutation.isPending,
        onClick: () => arriveDropMutation.mutate(duty.id),
      });
    }
    if (
      (duty.status === 'IN_TRANSIT' || duty.status === 'ARRIVED_DROP') &&
      escortRequired &&
      !safeDropConfirmed
    ) {
      items.push({
        key: 'safe-drop',
        label: 'Confirm Safe Drop',
        icon: <ShieldCheck className="h-3.5 w-3.5" />,
        tone: 'amber',
        disabled: confirmSafeDropMutation.isPending,
        onClick: () => confirmSafeDropMutation.mutate(duty.id),
      });
    }
    if (duty.status === 'ARRIVED_DROP') {
      if (duty.trip && duty.trip.status !== 'TRIP_COMPLETED') {
        items.push({
          key: 'complete-trip',
          label: canCompleteDuty ? 'Complete Trip & Duty' : 'Complete Trip',
          icon: <FileCheck2 className="h-3.5 w-3.5" />,
          tone: 'primary',
          onClick: () => setCompleteTripDuty(duty),
        });
      } else if (canCompleteDuty) {
        items.push({
          key: 'complete-duty',
          label: 'Complete Duty',
          icon: <FileCheck2 className="h-3.5 w-3.5" />,
          tone: 'primary',
          disabled: completeDutyMutation.isPending,
          onClick: () => completeDutyMutation.mutate(duty.id),
        });
      }
    }
    return items;
  };

  const activeViewDuty = viewDuty ? (duties?.find((d) => d.id === viewDuty.id) ?? viewDuty) : null;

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
  const isDutyDirectlyCompletable = (d: Duty) => {
    if (!canCompleteDuty || !['DISPATCHED', 'ARRIVED_DROP'].includes(d.status)) return false;
    if (d.trip && d.trip.status !== 'TRIP_COMPLETED') return false;
    const { escortRequired, safeDropConfirmed } = getDutySafeDropState(d);
    return !escortRequired || safeDropConfirmed;
  };
  const visibleDutiesList = filteredDuties ?? [];
  const isDutyBulkEditable = (d: Duty) =>
    canEditDuty && d.status !== 'DUTY_COMPLETED' && d.status !== 'CANCELLED';
  const visibleSelectableDuties = visibleDutiesList.filter(
    (d) => isDutyBulkEditable(d) || isDutyDirectlyCompletable(d),
  );
  const selectedIdSet = new Set(selectedDutyIds);
  const selectedEditableIds = visibleDutiesList
    .filter((d) => selectedIdSet.has(d.id) && isDutyBulkEditable(d))
    .map((d) => d.id);
  const selectedEditableDuties = visibleDutiesList.filter((d) => selectedIdSet.has(d.id) && isDutyBulkEditable(d));
  const dutyEditCsvHeaders = [
    'duty_id', 'duty_number', 'status', 'scheduled_start_time', 'scheduled_end_time',
    'supervisor_name', 'supervisor_phone', 'notes',
  ];
  const exportSelectedDutiesForEdit = () => {
    downloadCsv(
      dutyEditCsvHeaders,
      selectedEditableDuties.map((d) => [
        d.id, d.duty_number, d.status, d.scheduled_start_time, d.scheduled_end_time,
        d.supervisor_name, d.supervisor_phone, d.notes,
      ]),
      'selected_duties_for_edit.csv',
    );
  };
  const readDutyEditCsv = (file?: File) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = parseBulkEditCsv(String(reader.result ?? ''), {
          idColumn: 'duty_id',
          editableFields: ['scheduled_start_time', 'scheduled_end_time', 'supervisor_name', 'supervisor_phone', 'notes'],
          readonlyFields: ['duty_number', 'status'],
          dateTimeFields: ['scheduled_start_time', 'scheduled_end_time'],
          clearableFields: ['supervisor_name', 'supervisor_phone', 'notes'],
        });
        const selected = new Set(selectedEditableIds);
        const outsideSelection = parsed.find((row) => !selected.has(row.record_id));
        if (outsideSelection) throw new Error(`Duty ${outsideSelection.record_id} is not in the current editable selection.`);
        setBulkEditCsvRows(parsed);
        setBulkEditCsvError('');
      } catch (error) {
        setBulkEditCsvRows([]);
        setBulkEditCsvError(error instanceof Error ? error.message : 'Could not read this CSV file.');
      }
    };
    reader.readAsText(file);
    if (bulkEditFileRef.current) bulkEditFileRef.current.value = '';
  };
  const selectedCompletableIds = visibleDutiesList
    .filter((d) => selectedIdSet.has(d.id) && isDutyDirectlyCompletable(d))
    .map((d) => d.id);
  const toggleDutySelection = (id: string) =>
    setSelectedDutyIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const toggleSelectVisibleEligible = () => {
    const ids = visibleSelectableDuties.map((d) => d.id);
    const allChecked = ids.length > 0 && ids.every((id) => selectedIdSet.has(id));
    setSelectedDutyIds((prev) =>
      allChecked ? prev.filter((id) => !ids.includes(id)) : Array.from(new Set([...prev, ...ids])),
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
              if (canEditDuty && selectedEditableDuties.length > 0) {
                exportSelectedDutiesForEdit();
                return;
              }
              downloadDutiesCSV(filteredDuties || duties, masterSheet?.columns ?? []);
            }}
            disabled={!duties || duties.length === 0}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-300 hover:bg-slate-700 hover:text-white transition disabled:cursor-not-allowed disabled:opacity-40"
            title={selectedEditableDuties.length > 0 ? 'Export selected duties as an editable CSV' : 'Export visible duties as CSV'}
          >
            <Download className="h-4 w-4" />
            {canEditDuty && selectedEditableDuties.length > 0 ? 'Export Selected for Edit' : 'Export Current View'}
          </button>
          {canEditDuty && (
            <button
              type="button"
              disabled={selectedEditableIds.length === 0}
              onClick={() => { setBulkEditCsvRows([]); setBulkEditCsvError(''); setIsBulkEditOpen(true); }}
              className="inline-flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-sm font-semibold text-amber-200 hover:bg-amber-500/20 transition disabled:cursor-not-allowed disabled:opacity-40"
              title={selectedEditableIds.length > 0 ? 'Import an edited CSV for selected duties' : 'Select editable duties first'}
            >
              <Upload className="h-4 w-4" />
              Import Edited CSV
            </button>
          )}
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

      {/* Duty selection and bulk actions */}
      {(canCompleteDuty || canEditDuty) && visibleDutiesList.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">Select duties</span>
              <button
                type="button"
                disabled={bulkCompleteMutation.isPending || bulkEditMutation.isPending || visibleSelectableDuties.length === 0}
                onClick={() => setSelectedDutyIds(visibleSelectableDuties.map((d) => d.id))}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              >
                Select Visible Eligible ({visibleSelectableDuties.length})
              </button>
              {selectedDutyIds.length > 0 && (
              <button
                type="button"
                disabled={bulkCompleteMutation.isPending || bulkEditMutation.isPending}
                onClick={() => setSelectedDutyIds([])}
                className="text-xs text-slate-400 hover:text-white disabled:opacity-40"
              >
                Clear selection
              </button>
              )}
            </div>
            <span className="text-xs font-medium text-slate-300">
              {selectedDutyIds.length} selected
            </span>
            {selectedDutyIds.length > 0 && selectedCompletableIds.length > 0 && (
              <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-2 border-l border-slate-700 pl-4">
                <span className="text-xs font-semibold text-emerald-200">Mark duties complete</span>
                <span className="text-xs text-slate-400">
                  {selectedCompletableIds.length} of {selectedDutyIds.length} selected are ready
                </span>
                <button
                  type="button"
                  disabled={bulkCompleteMutation.isPending}
                  onClick={() => {
                    if (window.confirm(`Mark ${selectedCompletableIds.length} selected duties complete directly from Duties?`)) {
                      bulkCompleteMutation.mutate(selectedCompletableIds);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {bulkCompleteMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileCheck2 className="h-3.5 w-3.5" />}
                  Complete {selectedCompletableIds.length}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Duties Table */}
      <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-900/40">
        <table className="w-full text-left text-sm text-slate-300">
          <thead className="border-b border-slate-800 bg-slate-950/80 text-xs font-semibold uppercase tracking-wider text-slate-400">
            <tr>
              {(canCompleteDuty || canEditDuty) && (
                    <th className="w-10 px-4 py-3.5">
                  <input
                    type="checkbox"
                    aria-label="Select all visible duties eligible for bulk actions"
                    disabled={visibleSelectableDuties.length === 0}
                    checked={
                      visibleSelectableDuties.length > 0 &&
                      visibleSelectableDuties.every((d) => selectedIdSet.has(d.id))
                    }
                    onChange={toggleSelectVisibleEligible}
                    className="h-4 w-4 rounded border-slate-700 bg-slate-900 disabled:opacity-40"
                  />
                </th>
              )}
              <th className="px-5 py-3.5">Duty &amp; Booking</th>
              <th className="px-5 py-3.5">Driver &amp; Vehicle</th>
              <th className="px-5 py-3.5">Supervisor</th>
              <th className="px-5 py-3.5">Scheduled Window</th>
              <th className="px-5 py-3.5">Status</th>
              {!clientPortal && (canEditDuty || canDispatchDuty || canCompleteDuty) && (
                <th className="px-5 py-3.5 text-right">Actions</th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {isDutiesLoading ? (
              <tr>
                <td colSpan={6 + (canCompleteDuty || canEditDuty ? 1 : 0) + (!clientPortal && (canEditDuty || canDispatchDuty || canCompleteDuty) ? 1 : 0)} className="px-5 py-8 text-center text-slate-500">
                  Loading transport duties...
                </td>
              </tr>
            ) : visibleDutiesList.length === 0 ? (
              <tr>
                <td colSpan={6 + (canCompleteDuty || canEditDuty ? 1 : 0) + (!clientPortal && (canEditDuty || canDispatchDuty || canCompleteDuty) ? 1 : 0)} className="px-5 py-12 text-center text-slate-500">
                  <ClipboardList className="mx-auto h-8 w-8 text-slate-600 mb-2" />
                  No duty rosters matching filter.
                </td>
              </tr>
            ) : (
              visibleDutiesList.map((duty) => (
                <tr
                  key={duty.id}
                  onClick={() => setViewDuty(duty)}
                  className="hover:bg-slate-800/40 transition cursor-pointer"
                >
              {(canCompleteDuty || canEditDuty) && (
                    <td className="px-4 py-4" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`Select duty ${duty.duty_number}`}
                        disabled={!isDutyBulkEditable(duty) && !isDutyDirectlyCompletable(duty)}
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
                  {!clientPortal && (canEditDuty || canDispatchDuty || canCompleteDuty) && (
                    <td className="px-5 py-4 text-right" onClick={(e) => e.stopPropagation()}>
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
                          ...getExecutionActions(duty),
                        ]}
                      />
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* ── View Duty Detail & Mobile-Style Execution Console ──────────────── */}
      {activeViewDuty && (
        <FormModal
          onClose={closeDetailModal}
          size="wide"
          title={
            <span className="inline-flex flex-wrap items-center gap-2.5">
              <span className="font-mono">{activeViewDuty.duty_number}</span>
              <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${dutyStatusClass(activeViewDuty.status)}`}>
                {activeViewDuty.status}
              </span>
            </span>
          }
          subtitle={
            activeViewDuty.booking
              ? `Booking ${activeViewDuty.booking.booking_number}${activeViewDuty.booking.customer_name ? ` · ${activeViewDuty.booking.customer_name}` : ''}`
              : undefined
          }
          headerActions={
            <>
              {activeViewDuty.trip?.share_token && (
                <a
                  href={`/t/${activeViewDuty.trip.share_token}`}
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
                onClick={() => downloadDutiesCSV([activeViewDuty], masterSheet?.columns ?? [], `duty_${activeViewDuty.duty_number}.csv`)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-700 transition"
              >
                <Download className="h-3.5 w-3.5" />
                CSV
              </button>
            </>
          }
          footer={(() => {
            const actions = getExecutionActions(activeViewDuty);
            const btnTone: Record<string, string> = {
              emerald: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500 hover:text-slate-950',
              rose: 'border-rose-500/30 bg-rose-500/15 text-rose-200 hover:bg-rose-500 hover:text-white',
              cyan: 'border-cyan-500/30 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500 hover:text-slate-950',
              amber: 'border-amber-500/30 bg-amber-500/15 text-amber-200 hover:bg-amber-500 hover:text-slate-950',
              primary: 'border-indigo-500/30 bg-indigo-500/20 text-indigo-200 hover:bg-indigo-500 hover:text-white',
              default: 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700',
            };
            return (
              <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                <div className="flex flex-wrap items-center gap-2">
                  {actions.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      disabled={item.disabled}
                      onClick={item.onClick}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition disabled:opacity-50 ${btnTone[item.tone || 'default']}`}
                    >
                      {item.icon}
                      {item.label}
                    </button>
                  ))}
                  {canEditDuty && activeViewDuty.status !== 'DUTY_COMPLETED' && activeViewDuty.status !== 'CANCELLED' && (
                    <button
                      type="button"
                      onClick={() => setEditingDuty(activeViewDuty)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2 text-sm font-medium text-amber-300 hover:bg-amber-500/20 transition"
                    >
                      <Pencil className="h-4 w-4" />
                      Edit Duty
                    </button>
                  )}
                  {canDispatchDuty && ASSIGNABLE_STATUSES.has(activeViewDuty.status) && (
                    <button
                      type="button"
                      onClick={() => openAssignModal(activeViewDuty)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700 transition"
                    >
                      <ShieldCheck className="h-4 w-4 text-silver-300" />
                      {activeViewDuty.driver_id && activeViewDuty.vehicle_id ? 'Reallocate Crew' : 'Allocate Crew'}
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={closeDetailModal}
                  className="rounded-xl bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-500 transition"
                >
                  Close
                </button>
              </div>
            );
          })()}
        >
            {/* Mobile-style 6-Step Progress Tracker */}
            {!['UNASSIGNED', 'DRIVER_ACCEPTANCE_PENDING', 'CANCELLED'].includes(activeViewDuty.status) && (() => {
              const steps: Array<{ key: DutyLifecycleStatus; label: string }> = [
                { key: 'DISPATCHED', label: 'Dispatched' },
                { key: 'STARTED', label: 'Started' },
                { key: 'ARRIVED_PICKUP', label: 'At Pickup' },
                { key: 'IN_TRANSIT', label: 'In Transit' },
                { key: 'ARRIVED_DROP', label: 'At Drop' },
                { key: 'DUTY_COMPLETED', label: 'Completed' },
              ];
              const idx = steps.findIndex((s) => s.key === activeViewDuty.status);
              const activeIdx = activeViewDuty.status === 'ACCEPTED' || activeViewDuty.status === 'ASSIGNED' || activeViewDuty.status === 'ALLOCATED' ? -1 : idx;
              return (
                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-3">
                    Trip Progress
                  </div>
                  <div className="grid grid-cols-6 gap-2">
                    {steps.map((step, i) => {
                      const done = activeIdx >= i;
                      const current = activeIdx === i;
                      return (
                        <div key={step.key} className="flex flex-col items-center text-center gap-1.5">
                          <div
                            className={`h-2.5 w-full rounded-full transition ${
                              done
                                ? current
                                  ? 'bg-cyan-400'
                                  : 'bg-emerald-500'
                                : 'bg-slate-800'
                            }`}
                          />
                          <span
                            className={`text-[11px] font-medium ${
                              current ? 'text-cyan-300' : done ? 'text-emerald-300' : 'text-slate-500'
                            }`}
                          >
                            {step.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              {/* Allocation Card */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Assigned Crew &amp; Fleet</h3>
                <div>
                  <div className="text-[11px] text-slate-500">Driver</div>
                  <div className="text-white text-xs font-medium">{getDriverLabel(activeViewDuty)}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Vehicle</div>
                  <div className="text-white font-mono text-xs">{getVehicleLabel(activeViewDuty)}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Supervisor</div>
                  {activeViewDuty.supervisor_name ? (
                    <div className="text-indigo-300 text-xs font-medium flex flex-wrap items-center gap-2">
                      <span>{activeViewDuty.supervisor_name}</span>
                      {activeViewDuty.supervisor_phone && (
                        <a href={`tel:${activeViewDuty.supervisor_phone}`} className="inline-flex items-center gap-1 text-cyan-300 hover:underline font-mono">
                          <Phone className="h-3 w-3" />
                          {activeViewDuty.supervisor_phone}
                        </a>
                      )}
                    </div>
                  ) : (
                    <div className="text-slate-500 text-xs italic">Not assigned</div>
                  )}
                </div>
                {activeViewDuty.trip && (
                  <div className="border-t border-slate-800/80 pt-3 grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <div className="text-[11px] text-slate-500">Trip #</div>
                      <div className="font-mono text-cyan-300">{activeViewDuty.trip.trip_number}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500">Start Odometer</div>
                      <div className="font-mono text-white">{activeViewDuty.trip.start_odometer} KM</div>
                    </div>
                    {activeViewDuty.trip.end_odometer != null && (
                      <div>
                        <div className="text-[11px] text-slate-500">End Odometer</div>
                        <div className="font-mono text-white">{activeViewDuty.trip.end_odometer} KM</div>
                      </div>
                    )}
                    {activeViewDuty.trip.total_distance_km != null && (
                      <div>
                        <div className="text-[11px] text-slate-500">Distance</div>
                        <div className="font-mono text-emerald-300">{activeViewDuty.trip.total_distance_km} KM</div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Schedule & Route Card */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Trip &amp; Route Details</h3>
                  {activeViewDuty.booking?.pickup_address && activeViewDuty.booking?.drop_address && (
                    <a
                      href={`https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(activeViewDuty.booking.pickup_address)}&destination=${encodeURIComponent(activeViewDuty.booking.drop_address)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-medium text-cyan-300 hover:bg-cyan-500/20"
                    >
                      <MapPin className="h-3 w-3" />
                      Navigate
                    </a>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="text-[11px] text-slate-500">Start</div>
                    <div className="text-white text-xs">{new Date(activeViewDuty.scheduled_start_time).toLocaleString('en-IN')}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">End</div>
                    <div className="text-white text-xs">{new Date(activeViewDuty.scheduled_end_time).toLocaleString('en-IN')}</div>
                  </div>
                </div>
                {activeViewDuty.booking && (
                  <>
                    <div className="space-y-1.5 text-xs">
                      <div>
                        <span className="text-[10px] font-semibold uppercase text-emerald-400">Pickup: </span>
                        <span className="text-slate-200">{activeViewDuty.booking.pickup_address}</span>
                      </div>
                      <div>
                        <span className="text-[10px] font-semibold uppercase text-blue-400">Drop: </span>
                        <span className="text-slate-300">{activeViewDuty.booking.drop_address}</span>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      {activeViewDuty.booking.customer_phone && (
                        <div>
                          <div className="text-[11px] text-slate-500">Coordinator Phone</div>
                          <a href={`tel:${activeViewDuty.booking.customer_phone}`} className="inline-flex items-center gap-1 text-cyan-300 font-mono hover:underline">
                            <Phone className="h-3 w-3" />
                            {activeViewDuty.booking.customer_phone}
                          </a>
                        </div>
                      )}
                      {(activeViewDuty.booking.passenger_name || activeViewDuty.booking.passenger_count) && (
                        <div>
                          <div className="text-[11px] text-slate-500">Passenger</div>
                          <div className="text-slate-200">
                            {activeViewDuty.booking.passenger_name || 'Passenger'}
                            {activeViewDuty.booking.passenger_count ? ` (${activeViewDuty.booking.passenger_count} pax)` : ''}
                          </div>
                        </div>
                      )}
                      {activeViewDuty.booking.shift_label && (
                        <div>
                          <div className="text-[11px] text-slate-500">Shift / Flight</div>
                          <div className="text-slate-200">{activeViewDuty.booking.shift_label}</div>
                        </div>
                      )}
                      {activeViewDuty.booking.cargo_description && (
                        <div>
                          <div className="text-[11px] text-slate-500">Cargo</div>
                          <div className="text-slate-200">
                            {activeViewDuty.booking.cargo_description}
                            {activeViewDuty.booking.cargo_weight_kg ? ` (${activeViewDuty.booking.cargo_weight_kg} kg)` : ''}
                          </div>
                        </div>
                      )}
                    </div>
                    {activeViewDuty.booking.special_instructions && (
                      <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 p-2.5 text-xs text-amber-200">
                        <span className="font-semibold">Special Instructions: </span>
                        {activeViewDuty.booking.special_instructions}
                      </div>
                    )}
                    {activeViewDuty.booking.eway_bill_number && (
                      <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-2.5 py-1.5 text-xs">
                        <FileText className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
                        <span className="text-slate-400">e-Way Bill:</span>
                        <span className="font-mono text-white">{activeViewDuty.booking.eway_bill_number}</span>
                      </div>
                    )}
                  </>
                )}
                {activeViewDuty.notes && (
                  <div>
                    <div className="text-[11px] text-slate-500">Notes</div>
                    <div className="text-xs text-slate-300">{activeViewDuty.notes}</div>
                  </div>
                )}
                {activeViewDuty.booking?.custom_fields && Object.keys(activeViewDuty.booking.custom_fields).length > 0 && (
                  <div>
                    <div className="text-[11px] text-slate-500 mb-1">
                      Booking Fields
                      {activeViewDuty.booking.schema_name && (
                        <span className="ml-1.5 font-mono text-[10px] text-indigo-400">[{activeViewDuty.booking.schema_name}]</span>
                      )}
                    </div>
                    <div className="rounded-lg border border-slate-800/70 bg-slate-900/40 p-2 space-y-1">
                      {Object.entries(activeViewDuty.booking.custom_fields).map(([k, v]) => (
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

            {/* Night-Shift Escort & Safe Drop Card */}
            {activeViewDuty.booking?.escort_required && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-amber-200 flex items-center gap-1.5">
                    <ShieldCheck className="h-4 w-4" />
                    Night-Shift Escort &amp; Safe Drop
                  </div>
                  <div className="text-xs text-slate-300">
                    {activeViewDuty.booking.escort_guard_name
                      ? `Escort Guard: ${activeViewDuty.booking.escort_guard_name}`
                      : 'Escort verification required'}
                    {' · '}
                    {activeViewDuty.booking.safe_drop_confirmed_at
                      ? `Safe Drop Confirmed at ${new Date(activeViewDuty.booking.safe_drop_confirmed_at).toLocaleTimeString('en-IN')}`
                      : 'Safe drop not confirmed yet'}
                  </div>
                </div>
                {!clientPortal &&
                  !activeViewDuty.booking.safe_drop_confirmed_at &&
                  (activeViewDuty.status === 'IN_TRANSIT' || activeViewDuty.status === 'ARRIVED_DROP') && (
                    <button
                      type="button"
                      disabled={confirmSafeDropMutation.isPending}
                      onClick={() => confirmSafeDropMutation.mutate(activeViewDuty.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-100 hover:bg-amber-500 hover:text-slate-950 transition disabled:opacity-50"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      {confirmSafeDropMutation.isPending ? 'Confirming...' : 'Confirm Safe Drop'}
                    </button>
                  )}
              </div>
            )}

            {/* Multi-Stop Manifest */}
            {activeViewDuty.booking?.stops && activeViewDuty.booking.stops.length > 0 && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5 text-cyan-400" />
                  Boarding &amp; Drop Stops ({activeViewDuty.booking.stops.length})
                </div>
                <div className="divide-y divide-slate-800/70">
                  {[...activeViewDuty.booking.stops]
                    .sort((a, b) => a.seq - b.seq)
                    .map((stop) => {
                      const stopDone =
                        stop.status === 'BOARDED' ||
                        stop.status === 'DROPPED' ||
                        stop.status === 'NO_SHOW' ||
                        stop.status === 'DELIVERED';
                      const canActOnStops =
                        !clientPortal &&
                        ['DISPATCHED', 'STARTED', 'ARRIVED_PICKUP', 'IN_TRANSIT', 'ARRIVED_DROP'].includes(activeViewDuty.status) &&
                        !stopDone;
                      const completeStatus = stop.stop_type === 'PICKUP' ? 'BOARDED' : 'DROPPED';
                      return (
                        <div key={stop.seq} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="min-w-0 space-y-0.5">
                            <div className="font-medium text-white flex items-center gap-2">
                              <span>
                                Stop #{stop.seq} · {stop.stop_type}
                                {stop.contact_name ? ` · ${stop.contact_name}` : ''}
                                {stop.employee_id ? ` (${stop.employee_id})` : ''}
                              </span>
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                                {stop.status || 'PENDING'}
                              </span>
                            </div>
                            <div className="text-slate-400 truncate">{stop.address}</div>
                          </div>
                          {canActOnStops && (
                            <div className="flex items-center gap-1.5">
                              {stop.status !== 'ARRIVED' && (
                                <button
                                  type="button"
                                  disabled={updateStopMutation.isPending}
                                  onClick={() =>
                                    updateStopMutation.mutate({
                                      dutyId: activeViewDuty.id,
                                      seq: stop.seq,
                                      status: 'ARRIVED',
                                    })
                                  }
                                  className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/20"
                                >
                                  Arrived
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={updateStopMutation.isPending}
                                onClick={() => {
                                  let pin: string | undefined;
                                  if (
                                    completeStatus === 'BOARDED' &&
                                    (stop.boarding_pin || activeViewDuty.booking?.boarding_pin)
                                  ) {
                                    const entered = window.prompt('Enter passenger 4-digit Boarding PIN (optional):');
                                    if (entered === null) return;
                                    pin = entered.trim() || undefined;
                                  }
                                  updateStopMutation.mutate({
                                    dutyId: activeViewDuty.id,
                                    seq: stop.seq,
                                    status: completeStatus,
                                    pin,
                                  });
                                }}
                                className="rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25"
                              >
                                {stop.stop_type === 'PICKUP' ? 'Boarded' : 'Dropped'}
                              </button>
                              <button
                                type="button"
                                disabled={updateStopMutation.isPending}
                                onClick={() =>
                                  updateStopMutation.mutate({
                                    dutyId: activeViewDuty.id,
                                    seq: stop.seq,
                                    status: 'NO_SHOW',
                                  })
                                }
                                className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/20"
                              >
                                No-Show
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              </div>
            )}

            {activeViewDuty.trip && (
              <div className="border-t border-slate-800 pt-4">
                <TripLiveMapCard
                  tripId={activeViewDuty.trip.id}
                  tripNumber={activeViewDuty.trip.trip_number}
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

      {isBulkEditOpen && (
        <FormModal onClose={() => { setIsBulkEditOpen(false); setBulkEditCsvRows([]); setBulkEditCsvError(''); if (bulkEditFileRef.current) bulkEditFileRef.current.value = ''; }} title="Bulk Edit Duties" size="compact">
          <div className="space-y-4">
            <p className="text-xs text-slate-400">
              Edit the exported CSV and upload it here. Blank cells keep existing values; use __CLEAR__ to clear optional text fields. Completed and cancelled duties cannot be edited.
            </p>
            <input ref={bulkEditFileRef} type="file" accept=".csv,text/csv" className="block w-full text-xs text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-800 file:px-3 file:py-2 file:font-semibold file:text-slate-200" onChange={(event) => readDutyEditCsv(event.target.files?.[0])} />
            {bulkEditCsvError && <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 text-xs text-rose-300">{bulkEditCsvError}</p>}
            {bulkEditCsvRows.length > 0 && <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-300">Ready to import {bulkEditCsvRows.length} duty rows and {bulkEditCsvRows.reduce((n, row) => n + Object.keys(row.updates).length, 0)} field changes.</div>}
            <div className="flex justify-end gap-2 border-t border-slate-800 pt-3">
              <button type="button" onClick={() => { setIsBulkEditOpen(false); setBulkEditCsvRows([]); setBulkEditCsvError(''); if (bulkEditFileRef.current) bulkEditFileRef.current.value = ''; }} className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800">Cancel</button>
              <button
                type="button"
                disabled={bulkEditMutation.isPending || bulkEditCsvRows.length === 0}
                onClick={() => bulkEditMutation.mutate({ items: bulkEditCsvRows.map((row) => ({ duty_id: row.record_id, updates: row.updates })) })}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
              >
                {bulkEditMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Import {bulkEditCsvRows.length} Duty Edits
              </button>
            </div>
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

      {startTripDuty && (
        <StartTripModal
          duty={startTripDuty}
          onClose={() => setStartTripDuty(null)}
          startTripMutation={startTripMutation}
        />
      )}

      {completeTripDuty?.trip && (
        <CompleteTripModal
          duty={completeTripDuty}
          tripId={completeTripDuty.trip.id}
          tripStatus={completeTripDuty.trip.status}
          startOdometer={completeTripDuty.trip.start_odometer}
          tripCompletionFields={completeTripDuty.trip.completion_fields}
          completionData={completeTripDuty.trip.completion_data}
          canCompleteDuty={canCompleteDuty}
          onClose={() => setCompleteTripDuty(null)}
          completeTripMutation={completeTripMutation}
          completeDutyMutation={completeDutyMutation}
          confirmSafeDropMutation={confirmSafeDropMutation}
        />
      )}

    </div>
  );
}
