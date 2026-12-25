import { Fragment, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { CalendarDays, CheckCircle2, CircleAlert, ClipboardList, Download, Loader2, Plus, Search, Upload, X } from 'lucide-react';
import { apiClient, fetchAllPages } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { useAuth } from '../auth/useAuth';
import { RowActionsMenu } from '../../components/RowActionsMenu';
import { getMasterSheet } from '../booking-field-schemas/api';
import { downloadBookingsXLSX, getRouteAddresses } from '../bookings/exportBookingsCsv';
import { BookingsPage } from '../bookings/BookingsPage';
import { EditDutyModal } from '../duties/EditDutyModal';
import { DateTimeRangePicker } from './DateTimeRangePicker';
import type { MasterSheetResponse } from '../booking-field-schemas/api';
import type { Booking, BookingExportTemplate, Customer, Duty, OrganisationService, Vehicle } from '../../types';

type OperationsRow = { booking: Booking | null; duties: Duty[]; key: string };
type OperationsTab = 'bookings' | 'requests';
type ConfirmIssueRow = {
  bookingNumber: string;
  status: string;
  vehicle: string;
  startTime: string;
  remark: string;
};

function toActionableRemark(rawReason: string): string {
  const inner = rawReason.match(/\(([^)]+)\)\s*$/)?.[1]?.trim() ?? rawReason;
  if (inner === 'no operating unit' || inner.endsWith(': no operating unit')) {
    return 'Assign an operating unit to vehicle';
  }
  if (inner === 'missing client') return 'Select a client/party on this booking';
  if (inner.endsWith(': outside unit scope')) {
    return 'Vehicle belongs to an operating unit outside your access scope';
  }
  if (inner === 'no vehicle' || ['NA', 'N/A', 'NONE', 'NULL', 'TBD', '-'].includes(inner.toUpperCase())) {
    return `Assign a registered vehicle to this booking (currently "${inner}")`;
  }
  return `Register or assign a valid vehicle (currently "${inner}")`;
}

function downloadConfirmIssuesCsv(items: ConfirmIssueRow[]) {
  const escape = (val: string) => `"${String(val ?? '').replace(/"/g, '""')}"`;
  const header = ['Booking Number', 'Status', 'Vehicle', 'Start Time', 'Fleetcores Remark'];
  const lines = [
    header.map(escape).join(','),
    ...items.map((item) => [item.bookingNumber, item.status, item.vehicle, item.startTime, item.remark].map(escape).join(',')),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `booking-confirm-issues-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function formatDate(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function statusClass(status?: string) {
  if (status === 'COMPLETED' || status === 'TRIP_COMPLETED') return 'bg-emerald-500/10 text-emerald-300';
  if (status === 'CANCELLED') return 'bg-rose-500/10 text-rose-300';
  if (status === 'IN_PROGRESS' || status === 'STARTED' || status === 'IN_TRANSIT' || status === 'AT_PICKUP' || status === 'AT_DESTINATION') return 'bg-sky-500/10 text-sky-300';
  if (status === 'DISPATCHED') return 'bg-violet-500/10 text-violet-300';
  return 'bg-amber-500/10 text-amber-300';
}

export function OperationsPage() {
  const queryClient = useQueryClient();
  const { isCommander, hasPermission } = useAuth();
  const canViewBookings = isCommander || ['view', 'create', 'edit', 'confirm'].some((action) => hasPermission('operations', 'bookings', action));
  const canViewDuties = isCommander || ['view', 'create', 'edit', 'assign', 'complete'].some((action) => hasPermission('operations', 'duties', action)) || ['view', 'assign'].some((action) => hasPermission('operations', 'dispatch', action));
  const canEditDuties = isCommander || hasPermission('operations', 'duties', 'edit') || hasPermission('operations', 'dispatch', 'assign');
  const canCreateBookings = isCommander || hasPermission('operations', 'bookings', 'create');
  const canEditBookings = isCommander || hasPermission('operations', 'bookings', 'edit');
  const canConfirmBookings = isCommander || hasPermission('operations', 'bookings', 'confirm');
  const canBulkCreateDuties = isCommander || hasPermission('operations', 'dispatch', 'assign') || canEditBookings;
  const canSelectBookings = canEditBookings || canConfirmBookings || canBulkCreateDuties;
  const [search, setSearch] = useState('');
  const [selectedRow, setSelectedRow] = useState<OperationsRow | null>(null);
  const [editingDuty, setEditingDuty] = useState<Duty | null>(null);
  const [editingBooking, setEditingBooking] = useState<Booking | null>(null);
  const [guardNameInput, setGuardNameInput] = useState('');
  const [showAddDutyForm, setShowAddDutyForm] = useState(false);
  const [addDutyForm, setAddDutyForm] = useState({ vehicle_id: '', scheduled_start_time: '', scheduled_end_time: '' });
  const [confirmCancelBooking, setConfirmCancelBooking] = useState<Booking | null>(null);

  const openDetails = (row: OperationsRow) => {
    setSelectedRow(row);
    setGuardNameInput(row.booking?.escort_guard_name ?? '');
    setShowAddDutyForm(false);
    setAddDutyForm({ vehicle_id: '', scheduled_start_time: '', scheduled_end_time: '' });
    setConfirmCancelBooking(null);
  };
  const [activeTab, setActiveTab] = useState<OperationsTab>('bookings');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'DRAFT_OR_REQ' | 'CONFIRMED' | 'DUTIES'>('ALL');
  const [selectedBookingIds, setSelectedBookingIds] = useState<string[]>([]);
  const [bulkCreateDutiesOnConfirm, setBulkCreateDutiesOnConfirm] = useState(true);
  const [confirmIssues, setConfirmIssues] = useState<{ title: string; items: ConfirmIssueRow[] } | null>(null);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [exportFrom, setExportFrom] = useState('');
  const [exportTo, setExportTo] = useState('');
  const [exportServiceCode, setExportServiceCode] = useState('');
  const [exportTemplateId, setExportTemplateId] = useState('');

  const bookingsQuery = useQuery({
    queryKey: ['bookings'],
    queryFn: () => fetchAllPages<Booking>('/api/v1/bookings'),
    enabled: canViewBookings,
  });
  const dutiesQuery = useQuery({
    queryKey: ['duties'],
    queryFn: () => fetchAllPages<Duty>('/api/v1/duties'),
    enabled: canViewDuties,
  });
  const customersQuery = useQuery({
    queryKey: ['customers'],
    queryFn: () => fetchAllPages<Customer>('/api/v1/crm/clients', 500),
    enabled: canViewBookings,
  });
  const servicesQuery = useQuery({
    queryKey: ['organisation-services', 'booking-export-settings'],
    queryFn: () => apiClient<OrganisationService[]>('/api/v1/services'),
    enabled: canViewBookings,
  });
  const exportTemplatesQuery = useQuery({
    queryKey: ['booking-export-templates'],
    queryFn: () => apiClient<BookingExportTemplate[]>('/api/v1/booking-export-templates'),
    enabled: canViewBookings,
  });
  const passengerSheetQuery = useQuery({
    queryKey: ['master-sheet', 'PASSENGER'],
    queryFn: () => getMasterSheet('PASSENGER'),
    enabled: canViewBookings,
  });
  const cargoSheetQuery = useQuery({
    queryKey: ['master-sheet', 'CARGO'],
    queryFn: () => getMasterSheet('CARGO'),
    enabled: canViewBookings,
  });
  const dutyVehiclesQuery = useQuery({
    queryKey: ['vehicles', 'bookings-limit-1000'],
    queryFn: () => apiClient<Vehicle[]>('/api/v1/vehicles?limit=1000'),
    enabled: Boolean(editingDuty || showAddDutyForm),
  });

  const updateGuardMutation = useMutation({
    mutationFn: ({ bookingId, guardName }: { bookingId: string; guardName: string }) =>
      apiClient<Booking>(`/api/v1/bookings/${bookingId}`, {
        method: 'PATCH',
        body: JSON.stringify({ escort_guard_name: guardName.trim() || null }),
      }),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      setSelectedRow((current) => (current ? { ...current, booking: updated } : current));
      toast.success('Guard name updated');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const addDutyMutation = useMutation({
    mutationFn: ({ booking, form }: { booking: Booking; form: typeof addDutyForm }) =>
      apiClient<Duty>(`/api/v1/bookings/${booking.id}/create-duty`, {
        method: 'POST',
        body: JSON.stringify({
          vehicle_id: form.vehicle_id,
          scheduled_start_time: new Date(form.scheduled_start_time).toISOString(),
          scheduled_end_time: new Date(form.scheduled_end_time).toISOString(),
        }),
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      setSelectedRow((current) => (current ? { ...current, duties: [...current.duties, created] } : current));
      setAddDutyForm({ vehicle_id: '', scheduled_start_time: '', scheduled_end_time: '' });
      setShowAddDutyForm(false);
      toast.success('Additional duty created');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const cancelBookingMutation = useMutation({
    mutationFn: (bookingId: string) =>
      apiClient<Booking>(`/api/v1/bookings/${bookingId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Cancelled by dispatcher' }),
      }),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      setConfirmCancelBooking(null);
      setSelectedRow((current) => (current ? { ...current, booking: updated } : current));
      toast.success('Booking cancelled');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const bulkConfirmMutation = useMutation({
    mutationFn: ({
      bookingIds,
      createDuties = true,
    }: {
      bookingIds: string[];
      createDuties?: boolean;
    }) =>
      apiClient<{
        confirmed_count: number;
        created_duties_count: number;
        skipped_count: number;
        skipped_reasons?: string[];
      }>('/api/v1/bookings/bulk-confirm', {
        method: 'POST',
        body: JSON.stringify({
          booking_ids: bookingIds,
          create_duties: createDuties,
        }),
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      setSelectedBookingIds([]);
      const msg =
        `Confirmed ${res.confirmed_count} booking(s) · Created ${res.created_duties_count} duty/duties` +
        (res.skipped_count ? ` (${res.skipped_count} skipped)` : '');
      toast.success(msg);
      if (res.skipped_reasons && res.skipped_reasons.length > 0) {
        const byNumber = new Map(
          (bookingsQuery.data ?? []).map((b) => [b.booking_number, b]),
        );
        const items: ConfirmIssueRow[] = res.skipped_reasons.map((entry) => {
          const bookingNumber = entry.split(' (')[0]?.trim() || entry;
          const b = byNumber.get(bookingNumber);
          return {
            bookingNumber,
            status: b?.status ?? 'DRAFT',
            vehicle: String(b?.vehicle_requirements?.vehicle_registration_number ?? '—'),
            startTime: formatDate(b?.duty_start_time),
            remark: toActionableRemark(entry),
          };
        });
        setConfirmIssues({
          title: `${res.skipped_reasons.length} booking(s) could not be confirmed with duties`,
          items,
        });
        const preview = res.skipped_reasons.slice(0, 5).join(', ');
        const extra = res.skipped_reasons.length > 5 ? ` +${res.skipped_reasons.length - 5} more` : '';
        toast.warning(`Skipped booking(s): ${preview}${extra}`);
      } else {
        setConfirmIssues(null);
      }
      if (activeTab === 'requests' && res.confirmed_count > 0) setActiveTab('bookings');
    },
    onError: (err: Error, variables) => {
      toast.error(err.message);
      const byId = new Map((bookingsQuery.data ?? []).map((b) => [b.id, b]));
      const prefix = 'No selected bookings could be confirmed with duties:';
      const perBookingReason = new Map<string, string>();
      if (err.message.includes(prefix)) {
        const listPart = err.message.split(prefix)[1] ?? '';
        for (const chunk of listPart.split(',')) {
          const trimmed = chunk.trim();
          const bNum = trimmed.split(' (')[0]?.trim();
          if (bNum) perBookingReason.set(bNum, trimmed);
        }
      }
      const items: ConfirmIssueRow[] = variables.bookingIds.map((id) => {
        const b = byId.get(id);
        const bNum = b?.booking_number ?? id;
        const reg = String(b?.vehicle_requirements?.vehicle_registration_number ?? '').trim();
        const ownEntry = perBookingReason.get(bNum);
        let remark: string;
        if (ownEntry) {
          remark = toActionableRemark(ownEntry);
        } else if (err.message.includes('A vehicle is required') || !reg || ['NA', 'N/A', 'NONE', 'NULL', 'TBD', '-'].includes(reg.toUpperCase())) {
          remark = `Assign a registered vehicle to this booking (currently "${reg || 'none'}")`;
        } else if (err.message.includes('no operating unit')) {
          remark = 'Assign an operating unit to vehicle';
        } else {
          remark = err.message;
        }
        return {
          bookingNumber: bNum,
          status: b?.status ?? '—',
          vehicle: reg || '—',
          startTime: formatDate(b?.duty_start_time),
          remark,
        };
      });
      setConfirmIssues({
        title: `${items.length} booking(s) could not be confirmed with duties. Download CSV to resolve the issue.`,
        items,
      });
    },
  });

  const bulkCreateDutiesMutation = useMutation({
    mutationFn: ({ bookingIds }: { bookingIds: string[] }) =>
      apiClient<{
        confirmed_count: number;
        created_duties_count: number;
        skipped_count: number;
      }>('/api/v1/bookings/bulk-create-duties', {
        method: 'POST',
        body: JSON.stringify({
          booking_ids: bookingIds,
        }),
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      setSelectedBookingIds([]);
      toast.success(
        `Created ${res.created_duties_count} duty/duties` +
          (res.skipped_count ? ` (${res.skipped_count} already had duties)` : ''),
      );
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const rows = useMemo(() => {
    const bookings = bookingsQuery.data ?? [];
    const duties = dutiesQuery.data ?? [];
    const byBooking = new Map<string, Duty[]>();
    for (const duty of duties) {
      const list = byBooking.get(duty.booking_id) ?? [];
      list.push(duty);
      byBooking.set(duty.booking_id, list);
    }
    if (canViewBookings) {
      const result: OperationsRow[] = bookings.filter((booking) => !booking.is_template && booking.status !== 'TEMPLATE').map((booking) => ({
        booking,
        duties: byBooking.get(booking.id) ?? [],
        key: booking.id,
      }));
      const known = new Set(bookings.map((booking) => booking.id));
      for (const [bookingId, bookingDuties] of byBooking) {
        if (!known.has(bookingId)) result.push({ booking: null, duties: bookingDuties, key: bookingId });
      }
      return result;
    }
    return [...byBooking].map(([bookingId, bookingDuties]) => ({ booking: null, duties: bookingDuties, key: bookingId }));
  }, [bookingsQuery.data, dutiesQuery.data, canViewBookings]);

  const requestRows = rows.filter(({ booking }) => booking && ['DRAFT', 'REQUESTED'].includes(booking.status));
  const tabRows = activeTab === 'requests' ? requestRows : rows;
  const filteredRows = useMemo(() => {
    const statusFiltered = tabRows.filter(({ booking, duties }) => {
      if (statusFilter === 'DRAFT_OR_REQ') return Boolean(booking && ['DRAFT', 'REQUESTED'].includes(booking.status));
      if (statusFilter === 'CONFIRMED') return Boolean(booking && booking.status === 'CONFIRMED' && duties.length === 0);
      if (statusFilter === 'DUTIES') return duties.length > 0;
      return true;
    });
    const needle = search.trim().toLowerCase();
    if (!needle) return statusFiltered;
    return statusFiltered.filter(({ booking, duties }) => {
      const bookingRoute = booking ? getRouteAddresses(booking) : { pickup: '', drop: '' };
      const values = [booking?.booking_number, booking?.customer_id, booking?.service_type, booking?.booking_type,
        booking?.status, bookingRoute.pickup, bookingRoute.drop,
        ...duties.flatMap((duty) => [duty.duty_number, duty.status, duty.driver?.full_name, duty.driver_zolexora_id,
          duty.vehicle?.registration_number, duty.booking?.customer_name, duty.booking?.passenger_name])];
      return values.some((value) => String(value ?? '').toLowerCase().includes(needle));
    });
  }, [tabRows, statusFilter, search]);

  const loading = (canViewBookings && bookingsQuery.isLoading) || (canViewDuties && dutiesQuery.isLoading);
  const error = (canViewBookings && bookingsQuery.isError) || (canViewDuties && dutiesQuery.isError);
  const fromTime = exportFrom ? new Date(exportFrom).getTime() : Number.NaN;
  const toTime = exportTo ? new Date(exportTo).getTime() : Number.NaN;
  const validExportSelection = Boolean(exportFrom && exportTo && exportServiceCode && Number.isFinite(fromTime) && Number.isFinite(toTime) && fromTime <= toTime);
  const exportRows = rows
    .map((row) => row.booking)
    .filter((booking): booking is Booking => Boolean(booking))
    .filter((booking) => booking.booking_type === exportServiceCode)
    .filter((booking) => {
      const startTime = new Date(booking.duty_start_time).getTime();
      return Number.isFinite(startTime) && startTime >= fromTime && startTime <= toTime;
    });
  const exportDutiesByBooking = Object.fromEntries(
    rows.filter((row): row is OperationsRow & { booking: Booking } => Boolean(row.booking))
      .map((row) => [row.booking.id, row.duties]),
  );
  const exportService = servicesQuery.data?.find((service) => service.code === exportServiceCode);
  const exportTemplate = exportTemplatesQuery.data?.find((template) => template.id === exportTemplateId && template.template_type === 'MIS' && template.service_id === exportService?.id);
  const customerMap = Object.fromEntries((customersQuery.data ?? []).map((customer) => [customer.id, `${customer.zolexora_id || customer.client_code || customer.id} · ${customer.name}`]));
  const passengerExportModes = Object.fromEntries((servicesQuery.data ?? []).map((service) => [service.code, service.passenger_export_mode ?? 'MERGED']));
  const visibleBookingIds = filteredRows.flatMap(({ booking }) => booking ? [booking.id] : []);
  const allVisibleBookingsSelected = visibleBookingIds.length > 0 && visibleBookingIds.every((id) => selectedBookingIds.includes(id));
  const toggleBookingSelection = (bookingId: string) => setSelectedBookingIds((current) => current.includes(bookingId)
    ? current.filter((id) => id !== bookingId)
    : [...current, bookingId]);
  const selectedIdSet = new Set(selectedBookingIds);
  const visibleDraftOrReqIds = filteredRows
    .flatMap(({ booking }) => booking && ['DRAFT', 'REQUESTED'].includes(booking.status) ? [booking.id] : []);
  const visibleConfirmedIds = filteredRows
    .flatMap(({ booking, duties }) => booking && booking.status === 'CONFIRMED' && duties.length === 0 ? [booking.id] : []);
  const visibleHasDutiesIds = filteredRows
    .flatMap(({ booking, duties }) => booking && duties.length > 0 ? [booking.id] : []);
  const selectedDraftOrReqIds = visibleDraftOrReqIds.filter((id) => selectedIdSet.has(id));
  const selectedConfirmedIds = visibleConfirmedIds.filter((id) => selectedIdSet.has(id));
  const bulkActionPending = bulkConfirmMutation.isPending || bulkCreateDutiesMutation.isPending;

  return (
    <div className="space-y-4">
      <div className="overflow-x-auto">
      <div className="flex w-max min-w-full items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5">
        <h1 className="mr-1 text-lg font-semibold text-[var(--ink)]">Bookings</h1>
        {canViewBookings && <div className="flex shrink-0 items-center rounded-lg border border-[var(--border)] bg-[var(--page-bg)] p-0.5">
          <button type="button" onClick={() => { setActiveTab('bookings'); setSelectedBookingIds([]); }} className={`rounded-md px-2.5 py-1.5 text-xs font-medium ${activeTab === 'bookings' ? 'bg-[var(--surface)] text-[var(--ink)] shadow-sm' : 'text-[var(--muted)] hover:text-[var(--ink)]'}`}>Bookings</button>
          <button type="button" onClick={() => { setActiveTab('requests'); setSelectedBookingIds([]); }} className={`rounded-md px-2.5 py-1.5 text-xs font-medium ${activeTab === 'requests' ? 'bg-[var(--surface)] text-[var(--ink)] shadow-sm' : 'text-[var(--muted)] hover:text-[var(--ink)]'}`}>Booking Requests ({requestRows.length})</button>
        </div>}
        <label className="relative block w-52 shrink-0">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted)]" />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search bookings, duties…"
            className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--page-bg)] pl-8 pr-2.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--accent)]" />
        </label>
        <div className="ml-auto flex shrink-0 items-center gap-px">
          {canCreateBookings && <Link to="/bookings?action=create" className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-2.5 text-xs font-semibold text-white hover:opacity-90"><Plus className="h-3.5 w-3.5" />Create booking</Link>}
          {canViewBookings && <button type="button" onClick={() => { setExportFrom(''); setExportTo(''); setExportServiceCode(''); setExportTemplateId(''); setIsExportOpen(true); }} className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--page-bg)] px-2.5 text-xs font-medium text-[var(--ink)] hover:bg-[var(--surface)]"><Download className="h-3.5 w-3.5" />Export bookings</button>}
          {canEditBookings && <Link to={`/bookings?action=edit${selectedBookingIds.length ? `&bookingIds=${encodeURIComponent(selectedBookingIds.join(','))}` : ''}`} className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--page-bg)] px-2.5 text-xs font-medium text-[var(--ink)] hover:bg-[var(--surface)]"><Upload className="h-3.5 w-3.5" />Edit bookings</Link>}
        </div>
      </div>
      </div>

      {error && <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300"><CircleAlert className="h-4 w-4" />Could not load operations data. Check your permission or refresh.</div>}

      {confirmIssues && confirmIssues.items.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
          <div className="flex items-center gap-2 font-semibold text-amber-100">
            <CircleAlert className="h-4 w-4 shrink-0 text-amber-400" />
            <span>{confirmIssues.title}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => downloadConfirmIssuesCsv(confirmIssues.items)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 font-semibold text-amber-100 hover:bg-amber-500/30"
            >
              <Download className="h-3.5 w-3.5" />
              Download CSV (Fleetcores Remark)
            </button>
            <button
              type="button"
              onClick={() => setConfirmIssues(null)}
              aria-label="Dismiss confirm issues"
              className="rounded p-1 text-amber-300 hover:bg-amber-500/20"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {canSelectBookings && filteredRows.some(({ booking }) => Boolean(booking)) && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="mr-1 font-semibold uppercase tracking-wide text-[var(--muted)]">Select</span>
              <button
                type="button"
                disabled={bulkActionPending || visibleBookingIds.length === 0}
                onClick={() => { setStatusFilter('ALL'); setSelectedBookingIds(visibleBookingIds); }}
                className={`rounded-lg border px-2.5 py-1 font-medium hover:opacity-80 disabled:opacity-40 ${statusFilter === 'ALL' ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--ink)]' : 'border-[var(--border)] bg-[var(--page-bg)] text-[var(--ink)]'}`}
              >
                All ({visibleBookingIds.length})
              </button>
              <button
                type="button"
                disabled={bulkActionPending || visibleDraftOrReqIds.length === 0}
                onClick={() => { setStatusFilter('DRAFT_OR_REQ'); setSelectedBookingIds(visibleDraftOrReqIds); }}
                className={`rounded-lg border px-2.5 py-1 font-medium hover:opacity-80 disabled:opacity-40 ${statusFilter === 'DRAFT_OR_REQ' ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--ink)]' : 'border-[var(--border)] bg-[var(--page-bg)] text-[var(--ink)]'}`}
              >
                Draft / Requested ({visibleDraftOrReqIds.length})
              </button>
              <button
                type="button"
                disabled={bulkActionPending || visibleConfirmedIds.length === 0}
                onClick={() => { setStatusFilter('CONFIRMED'); setSelectedBookingIds(visibleConfirmedIds); }}
                className={`rounded-lg border px-2.5 py-1 font-medium hover:opacity-80 disabled:opacity-40 ${statusFilter === 'CONFIRMED' ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--ink)]' : 'border-[var(--border)] bg-[var(--page-bg)] text-[var(--ink)]'}`}
              >
                Confirmed ({visibleConfirmedIds.length})
              </button>
              <button
                type="button"
                disabled={bulkActionPending || visibleHasDutiesIds.length === 0}
                onClick={() => { setStatusFilter('DUTIES'); setSelectedBookingIds(visibleHasDutiesIds); }}
                className={`rounded-lg border px-2.5 py-1 font-medium hover:opacity-80 disabled:opacity-40 ${statusFilter === 'DUTIES' ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--ink)]' : 'border-[var(--border)] bg-[var(--page-bg)] text-[var(--ink)]'}`}
              >
                Ready to Dispatch ({visibleHasDutiesIds.length})
              </button>
              {(selectedBookingIds.length > 0 || statusFilter !== 'ALL') && (
                <button
                  type="button"
                  disabled={bulkActionPending}
                  onClick={() => { setStatusFilter('ALL'); setSelectedBookingIds([]); }}
                  className="px-1.5 text-[var(--muted)] hover:text-[var(--ink)] disabled:opacity-40"
                >
                  Clear
                </button>
              )}
            </div>
            <span className="font-medium text-[var(--muted)]">{selectedBookingIds.length} selected</span>
          </div>
          {((canConfirmBookings && selectedDraftOrReqIds.length > 0) || (canBulkCreateDuties && selectedConfirmedIds.length > 0)) && (
            <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-3">
              {canConfirmBookings && selectedDraftOrReqIds.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[var(--ink)]">
                    <input
                      type="checkbox"
                      checked={bulkCreateDutiesOnConfirm}
                      disabled={bulkActionPending}
                      onChange={(event) => setBulkCreateDutiesOnConfirm(event.target.checked)}
                      className="h-3.5 w-3.5 rounded border-[var(--border)]"
                    />
                    Create duties
                  </label>
                  <button
                    type="button"
                    disabled={bulkActionPending}
                    onClick={() =>
                      bulkConfirmMutation.mutate({
                        bookingIds: selectedDraftOrReqIds,
                        createDuties: bulkCreateDutiesOnConfirm,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 font-semibold text-white hover:opacity-90 disabled:opacity-50"
                  >
                    {bulkActionPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                    Confirm Selected ({selectedDraftOrReqIds.length})
                  </button>
                </div>
              )}
              {canBulkCreateDuties && selectedConfirmedIds.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={bulkActionPending}
                    onClick={() =>
                      bulkCreateDutiesMutation.mutate({
                        bookingIds: selectedConfirmedIds,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                  >
                    {bulkActionPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ClipboardList className="h-3.5 w-3.5" />}
                    Create Duties ({selectedConfirmedIds.length})
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3 text-sm">
          <span className="font-medium text-[var(--ink)]">{loading ? 'Loading…' : `${filteredRows.length} bookings`}</span>
          <span className="text-[var(--muted)]">{filteredRows.reduce((total, row) => total + row.duties.length, 0)} duties</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left text-sm">
            <thead className="bg-[var(--page-bg)] text-xs uppercase tracking-wide text-[var(--muted)]">
              <tr><th className="w-9 px-2 py-3">{canSelectBookings && <input type="checkbox" aria-label="Select all visible bookings" checked={allVisibleBookingsSelected} onChange={() => setSelectedBookingIds(allVisibleBookingsSelected ? [] : visibleBookingIds)} className="h-4 w-4 rounded border-[var(--border)]" />}</th><th className="px-3 py-3">Booking</th><th className="px-3 py-3">Service / route</th><th className="px-3 py-3">Start</th><th className="px-3 py-3">Status</th><th className="px-3 py-3">Duties</th><th className="px-3 py-3 text-right">Actions</th></tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {!loading && filteredRows.length === 0 && <tr><td colSpan={7} className="px-4 py-12 text-center text-[var(--muted)]">No bookings or duties match this search.</td></tr>}
              {filteredRows.map(({ booking, duties, key }) => {
                const route = booking ? getRouteAddresses(booking) : { pickup: '', drop: '' };
                const pickupDisplay = route.pickup || duties[0]?.booking?.pickup_address || 'Pickup not set';
                const dropDisplay = route.drop || duties[0]?.booking?.drop_address || 'Drop not set';
                return <Fragment key={key}>
                  <tr className="align-top hover:bg-[var(--page-bg)]/60">
                    <td className="px-2 py-4">{booking && canSelectBookings && <input type="checkbox" aria-label={`Select booking ${booking.booking_number}`} checked={selectedBookingIds.includes(booking.id)} onChange={() => toggleBookingSelection(booking.id)} className="h-4 w-4 rounded border-[var(--border)]" />}</td>
                    <td className="px-3 py-4"><button onClick={() => setSelectedRow({ booking, duties, key })} className="text-left font-semibold text-[var(--accent)] hover:underline">{booking?.booking_number ?? duties[0]?.booking?.booking_number ?? 'Booking unavailable'}</button><div className="mt-1 text-xs text-[var(--muted)]">{duties[0]?.booking?.customer_name ?? booking?.customer_id ?? '—'}</div></td>
                    <td className="px-4 py-4"><div className="text-[var(--ink)]">{booking?.service_type ?? duties[0]?.booking?.service_type ?? '—'} <span className="text-[var(--muted)]">· {booking?.booking_type ?? duties[0]?.booking?.booking_type ?? '—'}</span></div><div className="mt-1 max-w-sm truncate text-xs text-[var(--muted)]">{pickupDisplay} → {dropDisplay}</div></td>
                    <td className="whitespace-nowrap px-4 py-4 text-[var(--muted)]">{formatDate(booking?.duty_start_time ?? duties[0]?.scheduled_start_time)}</td>
                    <td className="px-4 py-4"><span className={`rounded-full px-2.5 py-1 text-xs font-medium ${statusClass(booking?.status)}`}>{booking?.status ?? '—'}</span></td>
                    <td className="px-4 py-4 text-xs text-[var(--muted)]">{duties.length ? `${duties.length} ${duties.length === 1 ? 'duty' : 'duties'}` : 'No duties yet'}</td>
                    <td className="px-3 py-4 text-right"><div className="flex justify-end"><RowActionsMenu items={[
                      { key: 'details', label: 'View booking and duties', icon: <ClipboardList className="h-3.5 w-3.5" />, onClick: () => openDetails({ booking, duties, key }), tone: 'primary' },
                      {
                        key: 'confirm',
                        label: 'Confirm & Create Duty',
                        icon: <CheckCircle2 className="h-3.5 w-3.5" />,
                        tone: 'emerald',
                        hidden: !booking || !canConfirmBookings || !['DRAFT', 'REQUESTED'].includes(booking.status),
                        disabled: bulkActionPending,
                        onClick: () => { if (booking) bulkConfirmMutation.mutate({ bookingIds: [booking.id], createDuties: true }); },
                      },
                      { key: 'booking', label: 'Manage booking', icon: <CalendarDays className="h-3.5 w-3.5" />, onClick: () => openDetails({ booking, duties, key }), hidden: !booking || !canEditBookings },
                    ]} /></div></td>
                  </tr>
                </Fragment>;
              })}
            </tbody>
          </table>
        </div>
      </div>

      <FormModal
        isOpen={isExportOpen}
        onClose={() => setIsExportOpen(false)}
        size="compact"
        title="Export bookings"
        subtitle="Select a date/time range and service to build the XLSX export."
        footer={
          <>
            <button type="button" onClick={() => setIsExportOpen(false)} className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-medium text-[var(--muted)] hover:bg-[var(--page-bg)]">Cancel</button>
            <button
              type="button"
              disabled={!validExportSelection || exportRows.length === 0 || loading}
              onClick={async () => {
                try {
                  await downloadBookingsXLSX(
                    exportRows,
                    customerMap,
                    { PASSENGER: passengerSheetQuery.data as MasterSheetResponse | undefined, CARGO: cargoSheetQuery.data as MasterSheetResponse | undefined },
                    `bookings_${exportServiceCode}_${exportFrom.slice(0, 10)}_${exportTo.slice(0, 10)}.xlsx`,
                    passengerExportModes,
                    exportService,
                    exportDutiesByBooking,
                    exportTemplate,
                  );
                  setIsExportOpen(false);
                } catch (error) {
                  toast.error(error instanceof Error ? error.message : 'Could not create the XLSX export.');
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            ><Download className="h-3.5 w-3.5" />Export XLSX ({exportRows.length})</button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--page-bg)] p-3">
            <div><p className="text-xs font-medium text-[var(--ink)]">Date and time range <span className="text-rose-400">*</span></p><p className="mt-0.5 text-[11px] text-[var(--muted)]">Both start and end are required.</p></div>
            <DateTimeRangePicker from={exportFrom} to={exportTo} onApply={(from, to) => { setExportFrom(from); setExportTo(to); }} />
          </div>
          <label className="block text-xs font-medium text-[var(--muted)]">Service <span className="text-rose-400">*</span>
            <select value={exportServiceCode} onChange={(event) => { setExportServiceCode(event.target.value); setExportTemplateId(''); }} className="mt-1 h-10 w-full rounded-lg border border-[var(--border)] bg-[var(--page-bg)] px-3 text-sm text-[var(--ink)]">
              <option value="">Select a service</option>{(servicesQuery.data ?? []).map((service) => <option key={service.id} value={service.code}>{service.name}</option>)}
            </select>
          </label>
          {exportService && <label className="block text-xs font-medium text-[var(--muted)]">Export template
            <select value={exportTemplateId} onChange={(event) => setExportTemplateId(event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-[var(--border)] bg-[var(--page-bg)] px-3 text-sm text-[var(--ink)]">
              <option value="">Master Sheet defaults</option>{(exportTemplatesQuery.data ?? []).filter((template) => template.template_type === 'MIS' && template.service_id === exportService.id).map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
            </select>
          </label>}
          <div className="rounded-lg border border-[var(--border)] bg-[var(--page-bg)] px-3 py-2 text-xs text-[var(--muted)]">
            {!exportFrom || !exportTo || !exportServiceCode
              ? 'Choose both a date/time range and a service to see matching bookings.'
              : !validExportSelection
                ? 'The end date/time must be after the start date/time.'
                : `${exportRows.length} booking${exportRows.length === 1 ? '' : 's'} match the selection.`}
          </div>
          <p className="text-[11px] text-[var(--muted)]">The export includes the configured service columns and passenger row layout in Excel format (.xlsx).</p>
        </div>
      </FormModal>

      {selectedRow && <div role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedRow(null); }} className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-sm">
        <section role="dialog" aria-modal="true" aria-labelledby="operations-detail-title" className="flex h-full w-full max-w-2xl flex-col border-l border-[var(--border)] bg-[var(--surface)] shadow-2xl">
          <header className="flex items-start justify-between border-b border-[var(--border)] p-5">
            <div><p className="text-xs font-semibold uppercase tracking-[0.15em] text-[var(--accent)]">Booking details</p><h2 id="operations-detail-title" className="mt-1 text-xl font-semibold text-[var(--ink)]">{selectedRow.booking?.booking_number ?? selectedRow.duties[0]?.booking?.booking_number ?? 'Booking unavailable'}</h2><p className="mt-1 text-sm text-[var(--muted)]">{selectedRow.duties[0]?.booking?.customer_name ?? selectedRow.booking?.customer_id ?? 'Customer details unavailable'}</p></div>
            <div className="flex items-center gap-2">
              {selectedRow.booking && canEditBookings && (
                <button
                  type="button"
                  onClick={() => setEditingBooking(selectedRow.booking)}
                  className="rounded-lg border border-[var(--border)] bg-[var(--page-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink)] hover:bg-[var(--surface)]"
                >
                  Edit booking
                </button>
              )}
              {selectedRow.booking && canEditBookings && !['CANCELLED', 'COMPLETED'].includes(selectedRow.booking.status) && (
                <button
                  type="button"
                  onClick={() => setConfirmCancelBooking(selectedRow.booking)}
                  className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-400 hover:bg-rose-500/20"
                >
                  Cancel
                </button>
              )}
              <button aria-label="Close details" onClick={() => setSelectedRow(null)} className="rounded-lg p-2 text-[var(--muted)] hover:bg-[var(--page-bg)] hover:text-[var(--ink)]"><X className="h-5 w-5" /></button>
            </div>
          </header>
          <div className="flex-1 space-y-6 overflow-y-auto p-5">
            {confirmCancelBooking && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs">
                <span className="text-rose-200">Cancel booking <strong>{confirmCancelBooking.booking_number}</strong>?</span>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => setConfirmCancelBooking(null)} className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[var(--muted)] hover:text-[var(--ink)]">Keep</button>
                  <button type="button" disabled={cancelBookingMutation.isPending} onClick={() => cancelBookingMutation.mutate(confirmCancelBooking.id)} className="rounded-lg bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-500 disabled:opacity-50">
                    {cancelBookingMutation.isPending ? 'Cancelling…' : 'Confirm cancel'}
                  </button>
                </div>
              </div>
            )}
            <section className="grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-[var(--border)] p-3"><p className="text-xs text-[var(--muted)]">Booking status</p><p className="mt-1 text-sm font-medium text-[var(--ink)]">{selectedRow.booking?.status ?? 'Unavailable'}</p></div>
              <div className="rounded-xl border border-[var(--border)] p-3"><p className="text-xs text-[var(--muted)]">Service</p><p className="mt-1 text-sm font-medium text-[var(--ink)]">{selectedRow.booking?.service_type ?? selectedRow.duties[0]?.booking?.service_type ?? '—'}</p></div>
              <div className="rounded-xl border border-[var(--border)] p-3"><p className="text-xs text-[var(--muted)]">Booking start</p><p className="mt-1 text-sm font-medium text-[var(--ink)]">{formatDate(selectedRow.booking?.duty_start_time ?? selectedRow.duties[0]?.scheduled_start_time)}</p></div>
              <div className="rounded-xl border border-[var(--border)] p-3"><p className="text-xs text-[var(--muted)]">Booking end</p><p className="mt-1 text-sm font-medium text-[var(--ink)]">{formatDate(selectedRow.booking?.duty_end_time ?? selectedRow.duties[0]?.scheduled_end_time)}</p></div>
            </section>
            {selectedRow.booking && canEditBookings && (
              <section className="rounded-xl border border-[var(--border)] p-3">
                <label className="block text-xs font-medium text-[var(--muted)]">Escort / Guard name</label>
                <div className="mt-1.5 flex items-center gap-2">
                  <input
                    value={guardNameInput}
                    onChange={(event) => setGuardNameInput(event.target.value)}
                    placeholder="Enter guard name"
                    className="h-9 flex-1 rounded-lg border border-[var(--border)] bg-[var(--page-bg)] px-2.5 text-xs text-[var(--ink)] outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="button"
                    disabled={updateGuardMutation.isPending}
                    onClick={() => updateGuardMutation.mutate({ bookingId: selectedRow.booking!.id, guardName: guardNameInput })}
                    className="h-9 rounded-lg bg-[var(--accent)] px-3 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                  >
                    {updateGuardMutation.isPending ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </section>
            )}
            <section><h3 className="mb-2 text-sm font-semibold text-[var(--ink)]">Route</h3><div className="rounded-xl border border-[var(--border)] p-4 text-sm">{(() => { const route = selectedRow.booking ? getRouteAddresses(selectedRow.booking) : { pickup: '', drop: '' }; return <><p className="text-[var(--ink)]">{route.pickup || selectedRow.duties[0]?.booking?.pickup_address || 'Pickup not set'}</p><p className="my-2 text-xs text-[var(--muted)]">to</p><p className="text-[var(--ink)]">{route.drop || selectedRow.duties[0]?.booking?.drop_address || 'Drop not set'}</p></>; })()}</div></section>
            <section><div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold text-[var(--ink)]">Duties</h3><div className="flex items-center gap-2"><span className="text-xs text-[var(--muted)]">{selectedRow.duties.length} total</span>{selectedRow.booking?.status === 'CONFIRMED' && (canEditBookings || canBulkCreateDuties) && <button type="button" onClick={() => setShowAddDutyForm((prev) => !prev)} className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--page-bg)] px-2 py-1 text-xs font-medium text-[var(--ink)] hover:bg-[var(--surface)]"><Plus className="h-3 w-3" />Add duty</button>}</div></div>
              {showAddDutyForm && selectedRow.booking && (
                <div className="mb-3 space-y-2 rounded-xl border border-[var(--border)] bg-[var(--page-bg)] p-3 text-xs">
                  <select
                    value={addDutyForm.vehicle_id}
                    onChange={(event) => setAddDutyForm((f) => ({ ...f, vehicle_id: event.target.value }))}
                    className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[var(--ink)]"
                  >
                    <option value="">Select vehicle</option>
                    {(dutyVehiclesQuery.data ?? []).map((v) => <option key={v.id} value={v.id}>{v.registration_number} · {v.vehicle_type}</option>)}
                  </select>
                  <div className="grid grid-cols-2 gap-2">
                    <input type="datetime-local" value={addDutyForm.scheduled_start_time} onChange={(event) => setAddDutyForm((f) => ({ ...f, scheduled_start_time: event.target.value }))} className="h-9 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-[var(--ink)]" />
                    <input type="datetime-local" value={addDutyForm.scheduled_end_time} onChange={(event) => setAddDutyForm((f) => ({ ...f, scheduled_end_time: event.target.value }))} className="h-9 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-[var(--ink)]" />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setShowAddDutyForm(false)} className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[var(--muted)]">Cancel</button>
                    <button
                      type="button"
                      disabled={addDutyMutation.isPending || !addDutyForm.vehicle_id || !addDutyForm.scheduled_start_time || !addDutyForm.scheduled_end_time}
                      onClick={() => addDutyMutation.mutate({ booking: selectedRow.booking!, form: addDutyForm })}
                      className="rounded-lg bg-[var(--accent)] px-3 py-1 font-semibold text-white disabled:opacity-50"
                    >
                      {addDutyMutation.isPending ? 'Creating…' : 'Create duty'}
                    </button>
                  </div>
                </div>
              )}
              {selectedRow.duties.length === 0 ? <div className="rounded-xl border border-dashed border-[var(--border)] p-5 text-center text-sm text-[var(--muted)]">No duties have been created for this booking yet.</div> : <div className="space-y-2">{selectedRow.duties.map((duty) => <article key={duty.id} className="rounded-xl border border-[var(--border)] p-4">
                <div className="flex flex-wrap items-start justify-between gap-3"><div><h4 className="text-sm font-semibold text-[var(--ink)]">{duty.duty_number}</h4><p className="mt-1 text-xs text-[var(--muted)]">{formatDate(duty.scheduled_start_time)}{duty.scheduled_end_time ? ` – ${formatDate(duty.scheduled_end_time)}` : ''}</p></div><span className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${statusClass(duty.status)}`}>{duty.status.replaceAll('_', ' ')}</span></div>
                <div className="mt-3 grid grid-cols-2 gap-2 text-xs"><p className="text-[var(--muted)]">Driver <span className="block pt-1 font-medium text-[var(--ink)]">{duty.driver?.full_name ?? duty.driver_zolexora_id ?? 'Unassigned'}</span></p><p className="text-[var(--muted)]">Vehicle <span className="block pt-1 font-medium text-[var(--ink)]">{duty.vehicle?.registration_number ?? 'Unassigned'}</span></p><p className="text-[var(--muted)]">Trip <span className="block pt-1 font-medium text-[var(--ink)]">{duty.trip?.trip_number ?? 'Not started'}</span></p><p className="text-[var(--muted)]">Supervisor <span className="block pt-1 font-medium text-[var(--ink)]">{duty.supervisor_name ?? '—'}</span></p></div>
                {canEditDuties && (
                  <button
                    type="button"
                    onClick={() => setEditingDuty(duty)}
                    className="mt-3 inline-block text-xs font-medium text-[var(--accent)] hover:underline"
                  >
                    Manage this duty →
                  </button>
                )}
              </article>)}</div>}
            </section>
          </div>
        </section>
      </div>}

      {editingDuty && (
        <EditDutyModal
          duty={editingDuty}
          vehicles={dutyVehiclesQuery.data ?? []}
          onClose={() => setEditingDuty(null)}
          onUpdated={(updated) => {
            setSelectedRow((current) => current
              ? { ...current, duties: current.duties.map((d) => (d.id === updated.id ? updated : d)) }
              : current);
            setEditingDuty(null);
          }}
        />
      )}
      {editingBooking && (
        <BookingsPage
          modalOnly
          initialBookingId={editingBooking.id}
          onActionClose={() => setEditingBooking(null)}
        />
      )}
    </div>
  );
}
