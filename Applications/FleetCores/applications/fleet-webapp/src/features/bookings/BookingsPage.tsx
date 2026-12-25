import { useEffect, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  CalendarCheck,
  CalendarClock,
  CalendarDays,
  Plus,
  Search,
  AlertCircle,
  FileCheck,
  CheckCircle2,
  Clock,
  ArrowRight,
  Eye,
  Download,
  Upload,
  Ban,
  Shield,
  Loader2,
} from 'lucide-react';
import { apiClient, fetchAllPages } from '../../lib/api';
import { CsvImportProgressOverlay, useCsvImportProgress } from '../../components/CsvImportProgressOverlay';
import { FormModal } from '../../components/FormModal';
import { RowActionsMenu } from '../../components/RowActionsMenu';
import { RequestCaptainModal, YatraaGoIntakePanel } from './RideMarketSection';
import { RecurringRostersModal } from './RecurringRostersModal';
import { BookingDetailModal } from './BookingDetailModal';
import { BookingFormModal } from './BookingFormModal';
import { BulkImportBookingsModal } from './BulkImportBookingsModal';
import {
  getMasterSheet,
  resolveBookingFieldSchema,
} from '../booking-field-schemas/api';
import { downloadBookingsCSV, getRouteAddresses } from './exportBookingsCsv';
import { DateTimeRangePicker } from '../operations/DateTimeRangePicker';
import {
  ARRAY_ROW_COUNT_COLUMN,
  ARRAY_ROW_INDEX_COLUMN,
  CLEAR_CSV_CELL,
  KEEP_CSV_CELL,
  downloadCsv,
  parseBulkEditCsv,
  type BulkEditCsvRow,
} from '../bulkEditCsv';
import {
  downloadDynamicBookingTemplate,
  formatBulkRowRejectionLines,
  getAllBulkFields,
  getDynamicBulkRowMissing,
  getRequiredBulkFields,
  parseDynamicBookingCsv,
} from './bulkBookingCsv';
import { useAuth } from '../auth/useAuth';
import { useApplicationRuntime } from '../../providers/ApplicationRuntimeProvider';
import { resolveServiceConfig } from '../../lib/serviceConfig';
import type {
  Booking,
  BookingExportTemplate,
  BookingCreate,
  BookingBulkCreateResponse,
  BookingBulkRow,
  BookingCargoItem,
  BookingPassengerEntry,
  BookingStop,
  BookingType,
  BookingServiceType,
  Customer,
  Driver,
  Duty,
  OrganisationService,
  Vehicle,
} from '../../types';
import { SearchableSelect } from '../../components/SearchableSelect';

import {
  BOOKINGS_PAGE_SIZE,
  STATUS_FILTERS,
  bookingStatusClass,
  createEmptyRequest,
  formatExportDateInput,
  getCargoSummary,
  getPassengerSummary,
  getSelectableRateCardVersions,
  isIstNightShift,
  parseExportDate,
  reqStatusClass,
  sourceBadgeClass,
  toLocalDateTimeInput,
  type BookingCreationAction,
  type BookingPageResponse,
  type BookingRateCard,
  type BookingTab,
  type StatusFilter,
} from './bookingHelpers';
import {
  formatBookingEditCell,
  getBookingEditArrayLength,
  getBookingEditArrayPrefix,
  getBookingEditCsvFields,
  getCurrentComparableEditValue,
  setBookingUpdatePath,
} from './bookingEditCsv';

// ── Main Component ───────────────────────────────────────────────────────────

export function BookingsPage({ initialStatus = 'DRAFT', initialAction, initialBookingId, initialBookingIds = [], modalOnly = false, onActionClose }: { initialStatus?: 'DRAFT' | 'REQUESTED'; initialAction?: 'create' | 'export' | 'import' | 'rosters' | 'edit'; initialBookingId?: string | null; initialBookingIds?: string[]; modalOnly?: boolean; onActionClose?: () => void }) {
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const { authMe, isCommander, hasPermission } = useAuth();
  const canViewBookings = isCommander || hasPermission('operations', 'bookings', 'view');
  const canViewDuties = isCommander || ['view', 'create', 'edit', 'assign', 'complete'].some((action) => hasPermission('operations', 'duties', action)) || ['view', 'assign'].some((action) => hasPermission('operations', 'dispatch', action));
  const canCreateBookings = isCommander || hasPermission('operations', 'bookings', 'create');
  const canAccessRosters = isCommander || hasPermission('operations', 'rosters', 'access');
  const canCreateRosters = isCommander || hasPermission('operations', 'rosters', 'create');
  const canEditRosters = isCommander || hasPermission('operations', 'rosters', 'edit');
  const canEditBookings = isCommander || hasPermission('operations', 'bookings', 'edit');
  const canGenerateRosterBookings = canCreateBookings && (
    isCommander || hasPermission('operations', 'duties', 'create') ||
    hasPermission('operations', 'dispatch', 'assign') || canEditBookings
  );
  const canConfirmBookings = isCommander || hasPermission('operations', 'bookings', 'confirm');
  const canBulkCreateDuties = isCommander || hasPermission('operations', 'dispatch', 'assign') || canEditBookings;
  const runtime = useApplicationRuntime();
  const serviceConfig = resolveServiceConfig(runtime, authMe?.workspace_type);
  const defaultServiceType: BookingServiceType = serviceConfig.passenger ? 'PASSENGER' : 'CARGO';

  const [activeTab, setActiveTab] = useState<BookingTab>('bookings');
  const [isRecurringRoster, setIsRecurringRoster] = useState(false);
  const [rosterFields, setRosterFields] = useState({
    route_code: '',
    route_name: '',
    shift_label: 'Morning Login 09:00',
    shift_time: '09:00',
    weekdays: [0, 1, 2, 3, 4] as number[],
    default_driver_id: '',
    default_vehicle_id: '',
  });
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [bookingsSkip, setBookingsSkip] = useState(0);
  const [exportDateFrom, setExportDateFrom] = useState('');
  const [exportDateTo, setExportDateTo] = useState('');
  const exportFromIso = parseExportDate(exportDateFrom);
  const exportToIso = parseExportDate(exportDateTo);
  const exportFromDatePickerRef = useRef<HTMLInputElement>(null);
  const exportToDatePickerRef = useRef<HTMLInputElement>(null);
  const [exportServiceCode, setExportServiceCode] = useState('');
  const [exportTemplateId, setExportTemplateId] = useState('');
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [isExportingData, setIsExportingData] = useState(false);
  const [showImportMenu, setShowImportMenu] = useState(false);
  const [selectedBooking, setSelectedBooking] = useState<Booking | null>(null);
  const [addDutyForm, setAddDutyForm] = useState({ vehicle_id: '', scheduled_start_time: '', scheduled_end_time: '' });
  const [showAddDutyForm, setShowAddDutyForm] = useState(false);
  const [guardNameInput, setGuardNameInput] = useState('');
  const [guardSaveMsg, setGuardSaveMsg] = useState('');
  const handledInitialBookingId = useRef<string | null>(null);
  const handledInitialBookingIds = useRef(false);
  const [isRequestModalOpen, setIsRequestModalOpen] = useState(false);
  const [isCreateSetupOpen, setIsCreateSetupOpen] = useState(false);
  const [creationMethod, setCreationMethod] = useState<'single' | 'csv'>('single');
  const [showRequirements, setShowRequirements] = useState(false);
  const [showStops, setShowStops] = useState(false);
  const [creationAction, setCreationAction] = useState<BookingCreationAction | null>(null);
  const [amendingBooking, setAmendingBooking] = useState<Booking | null>(null);
  const [formError, setFormError] = useState('');
  const closeCreationFlow = () => {
    setIsCreateSetupOpen(false);
    setIsRequestModalOpen(false);
    onActionClose?.();
  };
  const [cancelConfirm, setCancelConfirm] = useState<Booking | null>(null);
  const [captainBooking, setCaptainBooking] = useState<Booking | null>(null);
  const [selectedBookingIds, setSelectedBookingIds] = useState<string[]>([]);
  const [externalSelectedBookings, setExternalSelectedBookings] = useState<Booking[]>([]);
  const [bulkCreateDutiesOnConfirm, setBulkCreateDutiesOnConfirm] = useState(true);
  const [isRostersOpen, setIsRostersOpen] = useState(false);
  const [isBulkEditOpen, setIsBulkEditOpen] = useState(false);
  const [editRangeFrom, setEditRangeFrom] = useState('');
  const [editRangeTo, setEditRangeTo] = useState('');
  const [editRangeServiceCode, setEditRangeServiceCode] = useState('');
  const [editExportTemplateId, setEditExportTemplateId] = useState('');
  const [bulkEditCsvRows, setBulkEditCsvRows] = useState<BulkEditCsvRow[]>([]);
  const [bulkEditCsvError, setBulkEditCsvError] = useState('');
  const [bulkEditNoChangeCount, setBulkEditNoChangeCount] = useState(0);
  const bulkEditFileRef = useRef<HTMLInputElement>(null);

  // Bulk import state
  const [isBulkOpen, setIsBulkOpen] = useState(false);
  const [bulkCustomerId, setBulkCustomerId] = useState('');
  const [bulkServiceCode, setBulkServiceCode] = useState('');
  const [bulkRateCardVersionId, setBulkRateCardVersionId] = useState('');
  const [bulkRows, setBulkRows] = useState<BookingBulkRow[]>([]);
  const [bulkParseError, setBulkParseError] = useState('');
  const [bulkResult, setBulkResult] = useState<BookingBulkCreateResponse | null>(null);

  // Booking form state
  const [requestForm, setRequestForm] = useState<BookingCreate>(() => createEmptyRequest(defaultServiceType, initialStatus));
  const [requestCustomValues, setRequestCustomValues] = useState<Record<string, string>>({});

  // Queries — when modalOnly is true, skip table/list fetches not required by the active modal
  const { data: customers } = useQuery({
    queryKey: ['customers'],
    queryFn: () => fetchAllPages<Customer>('/api/v1/crm/clients', 500),
    enabled: !modalOnly || Boolean(selectedBooking || amendingBooking || isRequestModalOpen || isCreateSetupOpen || isBulkOpen || isBulkEditOpen || showExportMenu),
  });
  const { data: exportServices = [] } = useQuery({
    queryKey: ['organisation-services', 'booking-export-settings'],
    queryFn: () => apiClient<OrganisationService[]>('/api/v1/services'),
    enabled: !modalOnly || initialAction === 'export' || showExportMenu,
  });
  const { data: exportTemplates = [] } = useQuery({
    queryKey: ['booking-export-templates'],
    queryFn: () => apiClient<BookingExportTemplate[]>('/api/v1/booking-export-templates'),
    enabled: !modalOnly || initialAction === 'export' || showExportMenu || isBulkEditOpen,
  });
  const passengerExportModes = Object.fromEntries(
    exportServices.map((service) => [service.code, service.passenger_export_mode ?? 'MERGED']),
  );

  const { data: rosterDrivers = [] } = useQuery({
    queryKey: ['drivers'],
    queryFn: () => apiClient<Driver[]>('/api/v1/drivers'),
    enabled: isRequestModalOpen && isRecurringRoster,
  });

  const { data: orgServices = [] } = useQuery({
    queryKey: ['organisation-services', 'active', requestForm.customer_id],
    queryFn: () => apiClient<OrganisationService[]>(`/api/v1/services?active_only=true&client_id=${encodeURIComponent(requestForm.customer_id)}`),
    enabled: Boolean(requestForm.customer_id),
  });

  const selectedRequestService = orgServices.find((service) => service.code === requestForm.booking_type);
  const { data: rateCards = [], isLoading: isRateCardsLoading } = useQuery({
    queryKey: ['rate-cards', 'booking-selector'],
    queryFn: () => fetchAllPages<BookingRateCard>('/api/v1/rate-cards', 200, 100),
    enabled:
      (isRequestModalOpen && Boolean(requestForm.customer_id && requestForm.booking_type)) ||
      (isBulkOpen && Boolean(bulkCustomerId && bulkServiceCode)),
  });
  const selectableRateCardVersions = getSelectableRateCardVersions(
    rateCards,
    requestForm.customer_id,
    requestForm.booking_type,
  );
  const { data: resolvedRequestSchema, isLoading: isSchemaLoading } = useQuery({
    queryKey: ['booking-field-schema-resolve', requestForm.customer_id, selectedRequestService?.id],
    queryFn: () => resolveBookingFieldSchema(requestForm.customer_id, selectedRequestService?.id),
    enabled: isRequestModalOpen && !!requestForm.customer_id && !!selectedRequestService?.id,
  });

  const { data: bulkOrgServices = [] } = useQuery({
    queryKey: ['organisation-services', 'active', bulkCustomerId],
    queryFn: () => apiClient<OrganisationService[]>(`/api/v1/services?active_only=true&client_id=${encodeURIComponent(bulkCustomerId)}`),
    enabled: (isBulkOpen || (isCreateSetupOpen && creationMethod === 'csv')) && Boolean(bulkCustomerId),
  });
  const selectedBulkService = bulkOrgServices.find((service) => service.code === bulkServiceCode);
  const selectableBulkRateCardVersions = getSelectableRateCardVersions(rateCards, bulkCustomerId, bulkServiceCode);
  const { data: resolvedBulkSchema, isLoading: isBulkSchemaLoading } = useQuery({
    queryKey: ['booking-field-schema-resolve', bulkCustomerId, selectedBulkService?.id],
    queryFn: () => resolveBookingFieldSchema(bulkCustomerId, selectedBulkService?.id),
    enabled: (isBulkOpen || (isCreateSetupOpen && creationMethod === 'csv')) && Boolean(bulkCustomerId && selectedBulkService?.id),
  });

  const isCreateMode = !amendingBooking;
  const hasServiceSelection = Boolean(requestForm.customer_id && requestForm.booking_type);
  const standardFieldRule = (field: string) =>
    hasServiceSelection ? (resolvedRequestSchema?.standard_fields?.[field] ?? 'HIDDEN') : 'HIDDEN';
  const isParentEnabled = (field: string) => hasServiceSelection && standardFieldRule(field) !== 'HIDDEN';
  const isStandardFieldRequired = (field: string) => hasServiceSelection && standardFieldRule(field) === 'REQUIRED';
  const isStandardFieldVisible = (field: string) =>
    hasServiceSelection && (isCreateMode ? standardFieldRule(field) === 'REQUIRED' : standardFieldRule(field) !== 'HIDDEN');
  const isSubFieldRequired = (parentField: string, subPath: string, fallbackRequired = false) =>
    isParentEnabled(parentField) &&
    ((resolvedRequestSchema?.standard_fields?.[subPath] ?? (fallbackRequired ? 'REQUIRED' : 'OPTIONAL')) === 'REQUIRED');
  const isSubFieldVisible = (parentField: string, subPath: string, fallbackRequired = false) =>
    isParentEnabled(parentField) &&
    (isCreateMode
      ? isSubFieldRequired(parentField, subPath, fallbackRequired)
      : (resolvedRequestSchema?.standard_fields?.[subPath] ?? 'OPTIONAL') !== 'HIDDEN');

  const routeFallbackReq = isStandardFieldRequired('route_info');
  const isCoreAddr = (f: string) => f === 'pickup_address' || f === 'drop_address';
  const pVis = (f: string) => isSubFieldVisible('route_info', `route_info.passengers[].${f}`, isCoreAddr(f) && routeFallbackReq);
  const pReq = (f: string, fallback = false) =>
    isSubFieldRequired('route_info', `route_info.passengers[].${f}`, fallback || (isCoreAddr(f) && routeFallbackReq));
  const cVis = (f: string) => isSubFieldVisible('route_info', `route_info.cargo_items[].${f}`, isCoreAddr(f) && routeFallbackReq);
  const cReq = (f: string, fallback = false) =>
    isSubFieldRequired('route_info', `route_info.cargo_items[].${f}`, fallback || (isCoreAddr(f) && routeFallbackReq));
  const sVis = (f: string) => isSubFieldVisible('intermediate_stops', `stops[].${f}`);
  const sReq = (f: string) => isSubFieldRequired('intermediate_stops', `stops[].${f}`);

  const hasVisibleRouteHeader =
    isSubFieldVisible('route_info', 'route_info.route_code') ||
    isSubFieldVisible('route_info', 'route_info.start_odometer') ||
    isSubFieldVisible('route_info', 'route_info.end_odometer');
  const hasVisiblePaxFields = (
    [
      'name', 'gender', 'phone', 'email', 'employee_id', 'boarding_pin',
      'pickup_address', 'drop_address', 'pickup_lat', 'pickup_lng',
      'drop_lat', 'drop_lng', 'start_odometer', 'end_odometer',
      'actual_pickup_time', 'actual_drop_time',
    ] as const
  ).some(pVis);
  const hasVisibleCargoFields = (
    [
      'material', 'weight_kg', 'quantity', 'notes',
      'pickup_address', 'drop_address', 'pickup_lat', 'pickup_lng',
      'drop_lat', 'drop_lng', 'start_odometer', 'end_odometer',
      'actual_pickup_time', 'actual_drop_time',
    ] as const
  ).some(cVis);
  const hasVisibleRouteSection =
    isParentEnabled('route_info') &&
    (hasVisibleRouteHeader || (requestForm.service_type === 'PASSENGER' ? hasVisiblePaxFields : hasVisibleCargoFields));
  const hasVisibleVehicleSubFields = (
    ['vehicle_type', 'min_capacity', 'body_type', 'ac_required', 'vehicle_registration_number', 'vehicle_owner', 'notes'] as const
  ).some((f) => isSubFieldVisible('vehicle_requirements', `vehicle_requirements.${f}`));
  const hasVisibleDriverSubFields = (
    ['license_class', 'language', 'uniform_required', 'badge_required', 'notes'] as const
  ).some((f) => isSubFieldVisible('driver_requirements', `driver_requirements.${f}`));
  const hasVisibleStopsSubFields = (
    ['stop_type', 'address', 'contact_name', 'contact_phone', 'employee_id'] as const
  ).some(sVis);
  const effectiveShowRequirements = showRequirements || (isCreateMode && (hasVisibleVehicleSubFields || hasVisibleDriverSubFields));
  const effectiveShowStops = showStops || (isCreateMode && hasVisibleStopsSubFields);

  const { data: bookingVehicles = [] } = useQuery({
    queryKey: ['vehicles', 'bookings-limit-1000'],
    queryFn: () => apiClient<Vehicle[]>('/api/v1/vehicles?limit=1000'),
    enabled:
      (!modalOnly && (canConfirmBookings || canBulkCreateDuties)) ||
      selectedBooking?.status === 'CONFIRMED' ||
      (isRequestModalOpen &&
        (isRecurringRoster || isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.vehicle_registration_number'))),
  });
  const rosterVehicles = bookingVehicles;
  const dutyVehicles = bookingVehicles;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setBookingsSkip(0);
      setDebouncedSearch(search.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const bookingPageParams = new URLSearchParams({
    skip: String(bookingsSkip),
    limit: String(BOOKINGS_PAGE_SIZE),
  });
  if (activeTab === 'requests') bookingPageParams.set('requests_only', 'true');
  else if (statusFilter !== 'ALL') bookingPageParams.set('status', statusFilter);
  if (debouncedSearch) bookingPageParams.set('search', debouncedSearch);
  const { data: bookingPage, isLoading: isBookingsLoading } = useQuery({
    queryKey: ['bookings', 'page', activeTab, statusFilter, debouncedSearch, bookingsSkip],
    queryFn: () => apiClient<BookingPageResponse>(`/api/v1/bookings/page?${bookingPageParams.toString()}`),
    enabled: !modalOnly,
  });
  const bookings = bookingPage?.items ?? [];
  const editRangeParams = new URLSearchParams({
    start_date: editRangeFrom.slice(0, 10),
    end_date: editRangeTo.slice(0, 10),
  });
  if (editRangeServiceCode) editRangeParams.set('booking_type', editRangeServiceCode);
  const { data: editRangeBookings = [] } = useQuery({
    queryKey: ['bookings', 'edit-range', editRangeFrom, editRangeTo, editRangeServiceCode],
    queryFn: () => fetchAllPages<Booking>(`/api/v1/bookings?${editRangeParams.toString()}`, 1000),
    enabled: isBulkEditOpen && selectedBookingIds.length === 0 && Boolean(editRangeFrom && editRangeTo),
  });
  useEffect(() => {
    setSelectedBookingIds([]);
  }, [activeTab, statusFilter, debouncedSearch, bookingsSkip]);

  const exportDutyParams = new URLSearchParams();
  if (exportFromIso) exportDutyParams.set('date_from', `${exportFromIso}T00:00:00+05:30`);
  if (exportToIso) exportDutyParams.set('date_to', `${exportToIso}T23:59:59+05:30`);
  const exportDutyQuery = exportDutyParams.toString();
  const { data: exportDuties = [], isLoading: isExportDutiesLoading } = useQuery({
    queryKey: ['duties', 'booking-export', exportFromIso, exportToIso],
    queryFn: () => fetchAllPages<Duty>(exportDutyQuery ? `/api/v1/duties?${exportDutyQuery}` : '/api/v1/duties', 1000),
    enabled: showExportMenu && canViewDuties,
  });
  const exportDutiesByBooking: Record<string, Duty[]> = {};
  for (const duty of exportDuties) {
    (exportDutiesByBooking[duty.booking_id] ??= []).push(duty);
  }

  const { data: bookingDuties = [], isLoading: isBookingDutiesLoading } = useQuery({
    queryKey: ['duties', 'booking', selectedBooking?.id],
    queryFn: () => apiClient<Duty[]>(`/api/v1/duties?booking_id=${selectedBooking?.id}&limit=1000`),
    enabled: Boolean(selectedBooking),
    select: (duties) => duties.filter((duty) => duty.booking_id === selectedBooking?.id),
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
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      toast.success('Additional duty created');
      setAddDutyForm({ vehicle_id: '', scheduled_start_time: '', scheduled_end_time: '' });
      setShowAddDutyForm(false);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const { data: passengerMasterSheet } = useQuery({
    queryKey: ['master-sheet', 'PASSENGER'],
    queryFn: () => getMasterSheet('PASSENGER'),
    enabled: !modalOnly || isRequestModalOpen || isBulkOpen || isBulkEditOpen || showExportMenu,
  });

  const { data: cargoMasterSheet } = useQuery({
    queryKey: ['master-sheet', 'CARGO'],
    queryFn: () => getMasterSheet('CARGO'),
    enabled: !modalOnly || isRequestModalOpen || isBulkOpen || isBulkEditOpen || showExportMenu,
  });

  const bookingRequests = bookings;
  const isRequestsLoading = isBookingsLoading;

  // Map internal customer UUID → public Zolexora ID and name for display
  const customerMap: Record<string, string> = {};
  customers?.forEach((c) => { customerMap[c.id] = `${c.zolexora_id || c.client_code || c.id} · ${c.name}`; });

  // Mutations
  const createRequestMutation = useMutation({
    mutationFn: (data: BookingCreate) => {
      const ri = data.route_info || {};
      const optNum = (v: unknown) => (v !== '' && v !== undefined && v !== null && !Number.isNaN(Number(v)) ? Number(v) : undefined);
      const cleanPassengers: BookingPassengerEntry[] = (ri.passengers || [])
        .filter(
          (p) =>
            (pVis('name') && p.name?.trim()) ||
            (pVis('phone') && p.phone?.trim()) ||
            (pVis('employee_id') && p.employee_id?.trim()) ||
            (pVis('pickup_address') && p.pickup_address?.trim()) ||
            (pVis('drop_address') && p.drop_address?.trim()) ||
            (pVis('email') && p.email?.trim()) ||
            (pVis('gender') && p.gender?.trim()),
        )
        .map(
          (p) =>
            ({
              ...(pVis('name') ? { name: (p.name || '').trim() } : {}),
              ...(pVis('gender') && p.gender?.trim() ? { gender: p.gender.trim() } : {}),
              ...(pVis('phone') && p.phone?.trim() ? { phone: p.phone.trim() } : {}),
              ...(pVis('email') && p.email?.trim() ? { email: p.email.trim() } : {}),
              ...(pVis('employee_id') && p.employee_id?.trim() ? { employee_id: p.employee_id.trim() } : {}),
              ...(pVis('boarding_pin') && p.boarding_pin?.trim() ? { boarding_pin: p.boarding_pin.trim() } : {}),
              ...(pVis('pickup_address') && p.pickup_address?.trim() ? { pickup_address: p.pickup_address.trim() } : {}),
              ...(pVis('pickup_lat') && optNum(p.pickup_lat) !== undefined ? { pickup_lat: optNum(p.pickup_lat) } : {}),
              ...(pVis('pickup_lng') && optNum(p.pickup_lng) !== undefined ? { pickup_lng: optNum(p.pickup_lng) } : {}),
              ...(pVis('drop_address') && p.drop_address?.trim() ? { drop_address: p.drop_address.trim() } : {}),
              ...(pVis('drop_lat') && optNum(p.drop_lat) !== undefined ? { drop_lat: optNum(p.drop_lat) } : {}),
              ...(pVis('drop_lng') && optNum(p.drop_lng) !== undefined ? { drop_lng: optNum(p.drop_lng) } : {}),
              ...(pVis('actual_pickup_time') && p.actual_pickup_time?.trim() ? { actual_pickup_time: p.actual_pickup_time.trim() } : {}),
              ...(pVis('actual_drop_time') && p.actual_drop_time?.trim() ? { actual_drop_time: p.actual_drop_time.trim() } : {}),
              ...(pVis('start_odometer') && optNum(p.start_odometer) !== undefined ? { start_odometer: optNum(p.start_odometer) } : {}),
              ...(pVis('end_odometer') && optNum(p.end_odometer) !== undefined ? { end_odometer: optNum(p.end_odometer) } : {}),
            }) as BookingPassengerEntry,
        );
      const cleanCargo: BookingCargoItem[] = (ri.cargo_items || [])
        .filter(
          (c) =>
            (cVis('material') && c.material?.trim()) ||
            (cVis('pickup_address') && c.pickup_address?.trim()) ||
            (cVis('drop_address') && c.drop_address?.trim()) ||
            (cVis('notes') && c.notes?.trim()),
        )
        .map(
          (c) =>
            ({
              ...(cVis('material') ? { material: (c.material || '').trim() } : {}),
              ...(cVis('weight_kg') && optNum(c.weight_kg) !== undefined ? { weight_kg: optNum(c.weight_kg) } : {}),
              ...(cVis('quantity') && optNum(c.quantity) !== undefined ? { quantity: optNum(c.quantity) } : {}),
              ...(cVis('notes') && c.notes?.trim() ? { notes: c.notes.trim() } : {}),
              ...(cVis('pickup_address') && c.pickup_address?.trim() ? { pickup_address: c.pickup_address.trim() } : {}),
              ...(cVis('pickup_lat') && optNum(c.pickup_lat) !== undefined ? { pickup_lat: optNum(c.pickup_lat) } : {}),
              ...(cVis('pickup_lng') && optNum(c.pickup_lng) !== undefined ? { pickup_lng: optNum(c.pickup_lng) } : {}),
              ...(cVis('drop_address') && c.drop_address?.trim() ? { drop_address: c.drop_address.trim() } : {}),
              ...(cVis('drop_lat') && optNum(c.drop_lat) !== undefined ? { drop_lat: optNum(c.drop_lat) } : {}),
              ...(cVis('drop_lng') && optNum(c.drop_lng) !== undefined ? { drop_lng: optNum(c.drop_lng) } : {}),
              ...(cVis('actual_pickup_time') && c.actual_pickup_time?.trim() ? { actual_pickup_time: c.actual_pickup_time.trim() } : {}),
              ...(cVis('actual_drop_time') && c.actual_drop_time?.trim() ? { actual_drop_time: c.actual_drop_time.trim() } : {}),
              ...(cVis('start_odometer') && optNum(c.start_odometer) !== undefined ? { start_odometer: optNum(c.start_odometer) } : {}),
              ...(cVis('end_odometer') && optNum(c.end_odometer) !== undefined ? { end_odometer: optNum(c.end_odometer) } : {}),
            }) as BookingCargoItem,
        );

      const cleanRouteInfo: Record<string, any> = {
        ...(isSubFieldVisible('route_info', 'route_info.route_code') && ri.route_code?.trim() ? { route_code: ri.route_code.trim() } : {}),
        ...(isSubFieldVisible('route_info', 'route_info.start_odometer') && optNum(ri.start_odometer) !== undefined
          ? { start_odometer: optNum(ri.start_odometer) }
          : {}),
        ...(isSubFieldVisible('route_info', 'route_info.end_odometer') && optNum(ri.end_odometer) !== undefined
          ? { end_odometer: optNum(ri.end_odometer) }
          : {}),
        ...(data.service_type === 'PASSENGER'
          ? {
              passengers: cleanPassengers,
              count: cleanPassengers.length || 1,
            }
          : {
              cargo_items: cleanCargo,
              ...(cleanCargo.length > 0
                ? {
                    material: cleanCargo.map((c) => c.material).filter(Boolean).join(', '),
                    weight_kg: cleanCargo.reduce((acc, c) => acc + (Number(c.weight_kg) || 0), 0),
                  }
                : {}),
            }),
      };

      const vReq = data.vehicle_requirements || {};
      const cleanVehicleReq: Record<string, any> = {
        ...(isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.vehicle_type') && vReq.vehicle_type ? { vehicle_type: vReq.vehicle_type } : {}),
        ...(isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.min_capacity') && vReq.min_capacity ? { min_capacity: Number(vReq.min_capacity) } : {}),
        ...(isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.body_type') && vReq.body_type ? { body_type: vReq.body_type } : {}),
        ...(isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.vehicle_registration_number') && vReq.vehicle_registration_number?.trim()
          ? { vehicle_registration_number: vReq.vehicle_registration_number.trim() }
          : {}),
        ...(isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.vehicle_owner') && vReq.vehicle_owner?.trim()
          ? { vehicle_owner: vReq.vehicle_owner.trim() }
          : {}),
        ...(isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.ac_required') && vReq.ac_required ? { ac_required: true } : {}),
        ...(isSubFieldVisible('vehicle_requirements', 'vehicle_requirements.notes') && vReq.notes?.trim() ? { notes: vReq.notes.trim() } : {}),
      };

      const dReq = data.driver_requirements || {};
      const cleanDriverReq: Record<string, any> = {
        ...(isSubFieldVisible('driver_requirements', 'driver_requirements.license_class') && dReq.license_class ? { license_class: dReq.license_class } : {}),
        ...(isSubFieldVisible('driver_requirements', 'driver_requirements.language') && dReq.language?.trim() ? { language: dReq.language.trim() } : {}),
        ...(isSubFieldVisible('driver_requirements', 'driver_requirements.uniform_required') && dReq.uniform_required ? { uniform_required: true } : {}),
        ...(isSubFieldVisible('driver_requirements', 'driver_requirements.badge_required') && dReq.badge_required ? { badge_required: true } : {}),
        ...(isSubFieldVisible('driver_requirements', 'driver_requirements.notes') && dReq.notes?.trim() ? { notes: dReq.notes.trim() } : {}),
      };

      const cleanStops = (data.stops || [])
        .filter((s) =>
          sVis('address')
            ? s.address?.trim().length >= 3
            : Boolean((sVis('contact_name') && s.contact_name?.trim()) || (sVis('contact_phone') && s.contact_phone?.trim()) || (sVis('employee_id') && s.employee_id?.trim())),
        )
        .map((s, idx) => ({
          seq: idx + 1,
          ...(sVis('stop_type') ? { stop_type: s.stop_type } : {}),
          ...(sVis('address') ? { address: s.address.trim() } : {}),
          ...(sVis('contact_name') ? { contact_name: s.contact_name?.trim() || null } : {}),
          ...(sVis('contact_phone') ? { contact_phone: s.contact_phone?.trim() || null } : {}),
          ...(sVis('employee_id') ? { employee_id: s.employee_id?.trim() || null } : {}),
        }));

      if (isRecurringRoster) {
        if (!rosterFields.default_vehicle_id) {
          throw new Error('Default Cab / Vehicle is required to create a recurring roster.');
        }
        return apiClient('/api/v1/rosters', {
          method: 'POST',
          body: JSON.stringify({
            customer_id: data.customer_id,
            operating_unit_id: selectedRequestService?.operating_unit_id || undefined,
            booking_type: data.booking_type || 'ETS',
            route_code: rosterFields.route_code.trim(),
            route_name: rosterFields.route_name.trim(),
            shift_label: rosterFields.shift_label.trim(),
            shift_time: rosterFields.shift_time.trim(),
            duration_minutes: 120,
            weekdays: rosterFields.weekdays,
            pickup_address: cleanPassengers[0]?.pickup_address || cleanCargo[0]?.pickup_address || '',
            drop_address: cleanPassengers[0]?.drop_address || cleanCargo[0]?.drop_address || '',
            default_driver_id: rosterFields.default_driver_id || null,
            default_vehicle_id: rosterFields.default_vehicle_id,
            escort_required: Boolean(data.escort_required),
            stops: cleanStops,
          }),
        });
      }

      const bookingPayload = {
        customer_id: data.customer_id,
        operating_unit_id: selectedRequestService?.operating_unit_id || undefined,
        booking_type: data.booking_type,
        service_type: data.service_type,
        route_info: hasVisibleRouteSection ? cleanRouteInfo : {},
        vehicle_requirements: hasVisibleVehicleSubFields ? cleanVehicleReq : {},
        driver_requirements: hasVisibleDriverSubFields ? cleanDriverReq : {},
        stops: hasVisibleStopsSubFields ? cleanStops : [],
        duty_start_time: data.duty_start_time && isStandardFieldVisible('duty_start_time')
          ? new Date(data.duty_start_time).toISOString()
          : undefined,
        duty_end_time: data.duty_end_time && isStandardFieldVisible('duty_end_time')
          ? new Date(data.duty_end_time).toISOString()
          : undefined,
        operational_instructions: isStandardFieldVisible('operational_instructions')
          ? (data.operational_instructions?.trim() || undefined)
          : undefined,
        ...(isStandardFieldVisible('eway_bill_number') && data.eway_bill_number?.trim()
          ? { eway_bill_number: data.eway_bill_number.trim() }
          : {}),
        ...(isStandardFieldVisible('eway_bill_valid_until') && data.eway_bill_valid_until
          ? { eway_bill_valid_until: new Date(data.eway_bill_valid_until).toISOString() }
          : {}),
        ...(isStandardFieldVisible('escort_required') && data.escort_required !== undefined
          ? { escort_required: data.escort_required }
          : {}),
        ...(isStandardFieldVisible('escort_guard_name') && data.escort_guard_name?.trim()
          ? { escort_guard_name: data.escort_guard_name.trim() }
          : {}),
        ...(isStandardFieldVisible('boarding_pin') && data.boarding_pin?.trim()
          ? { boarding_pin: data.boarding_pin.trim() }
          : {}),
        schema_name: resolvedRequestSchema?.schema_name ?? undefined,
        custom_fields: requestCustomValues,
        rate_card_version_id: data.rate_card_version_id || undefined,
        status: amendingBooking ? 'DRAFT' : (data.status ?? initialStatus),
      };
      return apiClient<Booking>(amendingBooking ? `/api/v1/bookings/${amendingBooking.id}/amend` : '/api/v1/bookings', {
        method: 'POST',
        body: JSON.stringify(bookingPayload),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      if (isRecurringRoster) {
        queryClient.invalidateQueries({ queryKey: ['rosters'] });
        toast.success('Recurring shift roster created');
      }
      if (amendingBooking) toast.success('Amendment draft created. Confirm it to lock its new rate card.');
      closeCreationFlow();
      setIsRecurringRoster(false);
      setAmendingBooking(null);
      setRequestForm(createEmptyRequest(defaultServiceType, initialStatus));
      setRequestCustomValues({});
      setFormError('');
    },
    onError: (err: Error) => setFormError(err.message),
  });

  const updateGuardMutation = useMutation({
    mutationFn: ({ bookingId, guardName }: { bookingId: string; guardName: string }) =>
      apiClient<Booking>(`/api/v1/bookings/${bookingId}`, {
        method: 'PATCH',
        body: JSON.stringify({ escort_guard_name: guardName.trim() || null }),
      }),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      setSelectedBooking(updated);
      setGuardSaveMsg('Saved');
      setTimeout(() => setGuardSaveMsg(''), 2500);
    },
    onError: (err: Error) => setGuardSaveMsg(`Error: ${err.message}`),
  });

  const confirmRequestMutation = useMutation({
    mutationFn: (bookingId: string) =>
      apiClient<Booking>(`/api/v1/bookings/${bookingId}/confirm`, { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      setActiveTab('bookings');
      toast.success('Booking confirmed and duty created');
    },
    onError: (err: Error) => {
      setFormError(err.message);
      toast.error(err.message);
    },
  });

  const submitRequestMutation = useMutation({
    mutationFn: (bookingId: string) =>
      apiClient<Booking>(`/api/v1/bookings/${bookingId}/submit`, { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      queryClient.invalidateQueries({ queryKey: ['duties'] });
    },
    onError: (err: Error) => {
      setFormError(err.message);
      toast.error(err.message);
    },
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
      setCancelConfirm(null);
      if (selectedBooking?.id === updated.id) setSelectedBooking(updated);
    },
    onError: (err: Error) => {
      setFormError(err.message);
      toast.error(err.message);
    },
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
      }>(
        '/api/v1/bookings/bulk-confirm',
        {
          method: 'POST',
          body: JSON.stringify({
            booking_ids: bookingIds,
            create_duties: createDuties,
          }),
        },
      ),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      setSelectedBookingIds([]);
      const msg =
        `Confirmed ${res.confirmed_count} booking(s) · Created ${res.created_duties_count} duty/duties` +
        (res.skipped_count ? ` (${res.skipped_count} skipped)` : '');
      toast.success(msg);
      if (res.skipped_reasons && res.skipped_reasons.length > 0) {
        const preview = res.skipped_reasons.slice(0, 5).join(', ');
        const extra = res.skipped_reasons.length > 5 ? ` +${res.skipped_reasons.length - 5} more` : '';
        toast.warning(`Skipped booking(s): ${preview}${extra}`);
      }
      if (activeTab === 'requests' && res.confirmed_count > 0) setActiveTab('bookings');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const bulkCreateDutiesMutation = useMutation({
    mutationFn: ({
      bookingIds,
    }: {
      bookingIds: string[];
    }) =>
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

  const bulkEditMutation = useMutation({
    mutationFn: (payload: { items: Array<{ booking_id: string; updates: Record<string, unknown> }> }) =>
      apiClient<{ updated_count: number; skipped_count: number; skipped_reasons: string[] }>(
        '/api/v1/bookings/bulk-update',
        { method: 'PATCH', body: JSON.stringify(payload) },
      ),
    onSuccess: (res) => {
      setSelectedBookingIds([]);
      setIsBulkEditOpen(false);
      onActionClose?.();
      setBulkEditCsvRows([]);
      setBulkEditCsvError('');
      setBulkEditNoChangeCount(0);
      if (bulkEditFileRef.current) bulkEditFileRef.current.value = '';
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      queryClient.invalidateQueries({ queryKey: ['duties'] });
      if (res.skipped_count) {
        toast.warning(`Updated ${res.updated_count}; skipped ${res.skipped_count}.`, {
          description: res.skipped_reasons?.slice(0, 3).join(' • '),
        });
      } else {
        toast.success(`Updated ${res.updated_count} bookings`);
      }
    },
    onError: (err: Error) => toast.error(`Bulk booking edit failed: ${err.message}`),
  });

  const bulkMasterSheet = selectedBulkService?.service_category === 'CARGO' ? cargoMasterSheet : passengerMasterSheet;
  const bulkRequiredSpecs = getRequiredBulkFields(resolvedBulkSchema, bulkMasterSheet);
  const bulkAllSpecs = getAllBulkFields(resolvedBulkSchema, bulkMasterSheet);

  const bulkMutation = useMutation({
    mutationFn: (rows: BookingBulkRow[]) =>
      apiClient<BookingBulkCreateResponse>('/api/v1/bookings/bulk', {
        method: 'POST',
        body: JSON.stringify({
          bookings: rows.map(({
            _preview: _p,
            _missingFields: _m,
            _employeeCount: _e,
            _bookingGroup: _g,
            _csvLines: _l,
            ...payload
          }) => payload),
        }),
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['bookings'] });
      setBulkParseError('');
      setBulkResult(res);
    },
    onError: (err: Error) => {
      setBulkParseError(err.message);
    },
  });

  const { progress: bulkProgress, elapsedSeconds: bulkElapsedSeconds } = useCsvImportProgress(bulkMutation.isPending);

  const handleBulkFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !bulkCustomerId || !selectedBulkService) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      const { rows, error } = parseDynamicBookingCsv(text, bulkRequiredSpecs, {
        customerId: bulkCustomerId,
        bookingType: selectedBulkService.code as BookingType,
        serviceType: selectedBulkService.service_category,
        rateCardVersionId: bulkRateCardVersionId || undefined,
      }, bulkAllSpecs);
      setBulkParseError(error || '');
      setBulkRows(rows);
      setBulkResult(null);
    };
    reader.readAsText(file);
  };

  const closeBulk = () => {
    setIsBulkOpen(false);
    setBulkCustomerId('');
    setBulkServiceCode('');
    setBulkRateCardVersionId('');
    setBulkRows([]);
    setBulkParseError('');
    setBulkResult(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const validBulkRows = bulkRows.filter((r) => getDynamicBulkRowMissing(r, bulkRequiredSpecs).length === 0);
  const bulkRejectionMessages = formatBulkRowRejectionLines(bulkRows, bulkRequiredSpecs);

  const openServiceProviderRequest = () => {
    setFormError('');
    setRequestForm(createEmptyRequest(defaultServiceType, initialStatus));
    setRequestCustomValues({});
    setShowRequirements(false);
    setShowStops(false);
    setIsRecurringRoster(false);
    setCreationMethod('single');
    setIsCreateSetupOpen(true);
    setAmendingBooking(null);
    setRosterFields({
      route_code: '',
      route_name: '',
      shift_label: 'Morning Login 09:00',
      shift_time: '09:00',
      weekdays: [0, 1, 2, 3, 4],
      default_driver_id: '',
      default_vehicle_id: '',
    });
    setIsRequestModalOpen(true);
  };

  const openBookingCsvSetup = () => {
    openServiceProviderRequest();
    setCreationMethod('csv');
  };

  const openServiceProviderBulk = () => {
    setBulkCustomerId('');
    setBulkServiceCode('');
    setBulkRateCardVersionId('');
    setBulkParseError('');
    setBulkRows([]);
    setBulkResult(null);
    if (fileRef.current) fileRef.current.value = '';
    setIsBulkOpen(true);
  };

  const startServiceProviderCreation = (action: BookingCreationAction) => {
    setCreationAction(null);
    if (action === 'request') openServiceProviderRequest();
    else openServiceProviderBulk();
  };

  const beginCreation = (action: BookingCreationAction) => {
    if (serviceConfig.service_provider && serviceConfig.client) {
      setCreationAction(action);
      return;
    }
    if (serviceConfig.service_provider) {
      startServiceProviderCreation(action);
      return;
    }
    setFormError('Client booking requests from a selected service provider are the next workflow to be added.');
  };

  const openAmendment = (booking: Booking) => {
    setFormError('');
    setIsRecurringRoster(false);
    setAmendingBooking(booking);
    const existingPassengers = booking.route_info?.passengers || [];
    setRequestForm({
      ...createEmptyRequest(booking.service_type, 'DRAFT'),
      customer_id: booking.customer_id,
      booking_type: booking.booking_type as BookingType,
      service_type: booking.service_type,
      duty_start_time: booking.duty_start_time ? toLocalDateTimeInput(booking.duty_start_time) : '',
      duty_end_time: booking.duty_end_time ? toLocalDateTimeInput(booking.duty_end_time) : '',
      route_info: { ...booking.route_info, passengers: existingPassengers },
      vehicle_requirements: { ...booking.vehicle_requirements },
      driver_requirements: { ...booking.driver_requirements },
      stops: booking.stops ?? [],
      eway_bill_number: booking.eway_bill_number ?? '',
      eway_bill_valid_until: booking.eway_bill_valid_until ? toLocalDateTimeInput(booking.eway_bill_valid_until) : '',
      escort_required: booking.escort_required,
      escort_guard_name: booking.escort_guard_name ?? '',
      boarding_pin: booking.boarding_pin ?? '',
      operational_instructions: booking.operational_instructions ?? '',
      status: 'DRAFT',
    });
    setRequestCustomValues(
      Object.fromEntries(
        Object.entries(booking.custom_fields ?? {})
          .filter(([, val]) => val !== null && val !== undefined)
          .map(([key, val]) => [key, String(val)]),
      ),
    );
    setShowRequirements(false);
    setShowStops(Boolean(booking.stops?.length));
    setSelectedBooking(null);
    setIsRequestModalOpen(true);
  };

  const openProfile = (b: Booking) => {
    setSelectedBooking(b);
    setGuardNameInput(b.escort_guard_name || '');
    setGuardSaveMsg('');
  };

  useEffect(() => {
    if (initialAction === 'create' && canCreateBookings) startServiceProviderCreation('request');
    if (initialAction === 'export' && canViewBookings) setShowExportMenu(true);
    if (initialAction === 'import' && canCreateBookings) openBookingCsvSetup();
    if (initialAction === 'rosters' && canAccessRosters) setIsRostersOpen(true);
    if (initialAction === 'edit' && canEditBookings) {
      setEditRangeFrom('');
      setEditRangeTo('');
      setEditRangeServiceCode('');
      setEditExportTemplateId('');
      setBulkEditCsvRows([]);
      setBulkEditCsvError('');
      setBulkEditNoChangeCount(0);
      setIsBulkEditOpen(true);
    }
  }, [initialAction, canCreateBookings, canViewBookings, canAccessRosters, canEditBookings]);

  useEffect(() => {
    if (handledInitialBookingIds.current || initialBookingIds.length === 0 || (!modalOnly && !bookingPage)) return;
    handledInitialBookingIds.current = true;
    const cachedBookings = queryClient.getQueryData<Booking[]>(['bookings']) ?? [];
    const currentBookings = new Map([...cachedBookings, ...bookings].map((booking) => [booking.id, booking]));
    const missingIds = initialBookingIds.filter((id) => !currentBookings.has(id));
    void Promise.allSettled(missingIds.map((id) => apiClient<Booking>(`/api/v1/bookings/${id}`))).then((results) => {
      const external = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
      const externalFromCache = initialBookingIds
        .map((id) => currentBookings.get(id))
        .filter((item): item is Booking => Boolean(item) && !bookings.some((b) => b.id === item!.id));
      const availableIds = new Set([...currentBookings.keys(), ...external.map((booking) => booking.id)]);
      setExternalSelectedBookings([...externalFromCache, ...external]);
      setSelectedBookingIds(initialBookingIds.filter((id) => availableIds.has(id)));
    });
  }, [initialBookingIds, modalOnly, bookingPage, bookings, queryClient]);

  useEffect(() => {
    if (!initialBookingId || handledInitialBookingId.current === initialBookingId) return;
    if (!modalOnly && (!bookingPage || isBookingsLoading)) return;
    const cachedBookings = queryClient.getQueryData<Booking[]>(['bookings']) ?? [];
    const booking =
      bookings.find((item) => item.id === initialBookingId) ??
      cachedBookings.find((item) => item.id === initialBookingId);
    handledInitialBookingId.current = initialBookingId;
    const openInitialBooking = (item: Booking) => {
      if (canEditBookings && item.status === 'CONFIRMED') openAmendment(item);
      else openProfile(item);
    };
    if (booking) openInitialBooking(booking);
    else void apiClient<Booking>(`/api/v1/bookings/${initialBookingId}`).then(openInitialBooking).catch(() => {
      toast.error('Could not load the requested booking');
    });
  }, [initialBookingId, modalOnly, bookingPage, isBookingsLoading, bookings, canEditBookings, queryClient]);

  // Passenger & cargo row helpers
  const passengers = requestForm.route_info?.passengers || [];
  const cargoItems = requestForm.route_info?.cargo_items || [];
  const formStops = requestForm.stops || [];

  const updatePassengers = (next: BookingPassengerEntry[]) =>
    setRequestForm((prev) => ({
      ...prev,
      route_info: { ...prev.route_info, passengers: next, count: next.length },
    }));

  const updatePassenger = (index: number, changes: Partial<BookingPassengerEntry>) => {
    const next = passengers.map((passenger, passengerIndex) =>
      passengerIndex === index ? { ...passenger, ...changes } : passenger,
    );
    updatePassengers(next);
  };

  const updateCargoItems = (next: BookingCargoItem[]) =>
    setRequestForm((prev) => ({
      ...prev,
      route_info: { ...prev.route_info, cargo_items: next },
    }));

  const updateStops = (next: BookingStop[]) =>
    setRequestForm((prev) => ({ ...prev, stops: next }));

  // The API returns the requested status/search slice, so the table only filters one page.
  const filteredBookings = bookings;
  const filteredRequests = bookingRequests;

  const selectedExportService = exportServices.find((service) => service.code === exportServiceCode);
  const selectedExportTemplate = exportTemplates.find((template) => template.id === exportTemplateId && template.template_type === 'MIS' && template.service_id === selectedExportService?.id);
  const hasInvalidExportDate = exportFromIso === null || exportToIso === null;
  const selectedIdSet = new Set(selectedBookingIds);
  const toggleBookingSelection = (id: string) =>
    setSelectedBookingIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const toggleSelectVisible = (ids: string[]) => {
    const allChecked = ids.length > 0 && ids.every((id) => selectedIdSet.has(id));
    setSelectedBookingIds((prev) =>
      allChecked ? prev.filter((x) => !ids.includes(x)) : Array.from(new Set([...prev, ...ids])),
    );
  };
  const visibleBookingsList = filteredBookings ?? [];
  const visibleRequestsList = filteredRequests ?? [];
  const selectedBookingsObjs = [...new Map(
    [...visibleBookingsList, ...externalSelectedBookings]
      .filter((booking) => selectedIdSet.has(booking.id))
      .map((booking) => [booking.id, booking]),
  ).values()];
  const selectedDraftOrReqIds = selectedBookingsObjs
    .filter((b) => b.status === 'DRAFT' || b.status === 'REQUESTED')
    .map((b) => b.id);
  const selectedEditableBookingIds = selectedBookingsObjs
    .filter((b) => b.status === 'DRAFT' || b.status === 'REQUESTED' || b.status === 'CONFIRMED')
    .map((b) => b.id);
  const selectedEditableBookings = selectedBookingsObjs.filter(
    (b) => b.status === 'DRAFT' || b.status === 'REQUESTED' || b.status === 'CONFIRMED',
  );
  const editRangeStart = editRangeFrom ? new Date(editRangeFrom).getTime() : Number.NaN;
  const editRangeEnd = editRangeTo ? new Date(editRangeTo).getTime() : Number.NaN;
  const rangeEditableBookings = editRangeBookings.filter((booking) => {
    if (!['DRAFT', 'REQUESTED', 'CONFIRMED'].includes(booking.status)) return false;
    if (editRangeServiceCode && booking.booking_type !== editRangeServiceCode) return false;
    const start = new Date(booking.duty_start_time).getTime();
    return Number.isFinite(editRangeStart) && Number.isFinite(editRangeEnd) && editRangeStart <= editRangeEnd &&
      Number.isFinite(start) && start >= editRangeStart && start <= editRangeEnd;
  });
  const editTargetBookings = selectedEditableBookings.length ? selectedEditableBookings : rangeEditableBookings;
  const editServiceCodes = Array.from(new Set(editTargetBookings.map((booking) => booking.booking_type)));
  const editTemplateService = editServiceCodes.length === 1
    ? exportServices.find((service) => service.code === editServiceCodes[0])
    : undefined;
  const selectedEditTemplate = exportTemplates.find((template) =>
    template.id === editExportTemplateId && template.template_type === 'EDIT' && template.service_id === editTemplateService?.id,
  );
  const editArrayRowModes = selectedEditTemplate?.array_row_modes ?? {};
  const allEditTargetCsvFields = getBookingEditCsvFields(
    { PASSENGER: passengerMasterSheet, CARGO: cargoMasterSheet },
    editTargetBookings,
    editTemplateService,
  );
  const editTargetCsvFields = selectedEditTemplate
    ? selectedEditTemplate.included_columns.flatMap((path) => {
      const field = allEditTargetCsvFields.find((item) => item.path === path);
      return field ? [field] : [];
    })
    : allEditTargetCsvFields;
  const separateEditArrayFields = new Set(editTargetCsvFields.filter((field) => {
    const prefix = getBookingEditArrayPrefix(field.path);
    return Boolean(prefix && (editArrayRowModes[field.path] ?? editArrayRowModes[prefix]) === 'SEPARATE_ROWS');
  }).map((field) => field.path));
  const separateEditArrayPrefixes = Array.from(new Set([...separateEditArrayFields].flatMap((path) => {
    const prefix = getBookingEditArrayPrefix(path);
    return prefix ? [prefix] : [];
  })));
  const exportEditTargetBookings = () => {
    const hasSeparateRows = separateEditArrayFields.size > 0;
    const headerFor = (path: string, fallback: string) => selectedEditTemplate?.column_headers?.[path]?.trim() || fallback;
    const headers = [
      headerFor('booking_id', 'booking_id'),
      headerFor('booking_number', 'booking_number'),
      headerFor('status', 'status'),
      ...(hasSeparateRows ? [ARRAY_ROW_INDEX_COLUMN, ARRAY_ROW_COUNT_COLUMN] : []),
      ...editTargetCsvFields.map((field) => headerFor(field.path, field.path)),
    ];
    downloadCsv(
      headers,
      editTargetBookings.flatMap((booking) => {
        const arrayLengths = Object.fromEntries(separateEditArrayPrefixes.map((prefix) => [prefix, getBookingEditArrayLength(booking, prefix)]));
        const rowCount = hasSeparateRows ? Math.max(1, ...Object.values(arrayLengths)) : 1;
        return Array.from({ length: rowCount }, (_, itemIndex) => [
          booking.id,
          booking.booking_number,
          booking.status,
          ...(hasSeparateRows ? [String(itemIndex), JSON.stringify(arrayLengths)] : []),
          ...editTargetCsvFields.map((field) => {
            if (!field.categories.has(booking.service_type)) return KEEP_CSV_CELL;
            const value = formatBookingEditCell(booking, field, separateEditArrayFields.has(field.path) ? itemIndex : undefined);
            return value === '' ? KEEP_CSV_CELL : value;
          }),
        ]);
      }),
      'selected_bookings_for_edit.csv',
    );
  };
  const readBookingEditCsv = (file?: File) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = parseBulkEditCsv(String(reader.result ?? ''), {
          idColumn: 'booking_id',
          columnHeaders: selectedEditTemplate?.column_headers ?? {},
          editableFields: editTargetCsvFields.map((field) => field.path),
          readonlyFields: [
            'booking_number', 'status',
            ...(separateEditArrayFields.size ? [ARRAY_ROW_INDEX_COLUMN, ARRAY_ROW_COUNT_COLUMN] : []),
          ],
          booleanFields: editTargetCsvFields.filter((field) => field.fieldType === 'boolean').map((field) => field.path),
          numberFields: editTargetCsvFields.filter((field) => field.fieldType === 'number').map((field) => field.path),
          dateFields: editTargetCsvFields.filter((field) => field.fieldType === 'date' && !field.dateTime).map((field) => field.path),
          dateTimeFields: editTargetCsvFields.filter((field) => field.dateTime).map((field) => field.path),
          arrayFields: editTargetCsvFields.filter((field) => field.path.includes('[].')).map((field) => field.path),
          clearableFields: editTargetCsvFields.filter((field) => !field.path.includes('[].') || separateEditArrayFields.has(field.path)).map((field) => field.path),
          arrayRowModes: editArrayRowModes,
          arrayRowIndexColumn: ARRAY_ROW_INDEX_COLUMN,
          arrayRowCountColumn: ARRAY_ROW_COUNT_COLUMN,
          rejectBlankCells: true,
        });
        const selectedStatuses = new Map(editTargetBookings.map((booking) => [booking.id, booking.status]));
        const selectedBookingsById = new Map(editTargetBookings.map((booking) => [booking.id, booking]));
        const changedRows: BulkEditCsvRow[] = [];
        let unchangedCount = 0;
        for (const row of parsed) {
          const status = selectedStatuses.get(row.record_id);
          if (!status) throw new Error(`Booking ${row.record_id} is not in the current editable selection.`);
          const booking = selectedBookingsById.get(row.record_id)!;
          const updates: Record<string, unknown> = {};
          for (const [path, value] of Object.entries(row.updates)) {
            const field = editTargetCsvFields.find((column) => column.path === path);
            if (!field || !field.categories.has(booking.service_type)) {
              throw new Error(`Column ${path} is not editable for booking ${row.record_id}.`);
            }
            const current = getCurrentComparableEditValue(booking, field);
            const resolvedValue = Array.isArray(value) && Array.isArray(current)
              ? value.map((item, index) => item === KEEP_CSV_CELL ? current[index] ?? null : item)
              : value;
            if (JSON.stringify(current) === JSON.stringify(resolvedValue)) continue;
            if (status === 'CONFIRMED' && path !== 'escort_guard_name') {
              throw new Error(`Confirmed booking ${row.record_id} only allows escort guard name edits. Other changes require an amendment.`);
            }
            setBookingUpdatePath(updates, path, resolvedValue);
          }
          if (Object.keys(updates).length) changedRows.push({ record_id: row.record_id, updates });
          else unchangedCount += 1;
        }
        setBulkEditCsvRows(changedRows);
        setBulkEditNoChangeCount(unchangedCount);
        setBulkEditCsvError(changedRows.length ? '' : 'No changes detected in the uploaded CSV.');
      } catch (error) {
        setBulkEditCsvRows([]);
        setBulkEditNoChangeCount(0);
        setBulkEditCsvError(error instanceof Error ? error.message : 'Could not read this CSV file.');
      }
    };
    reader.readAsText(file);
    if (bulkEditFileRef.current) bulkEditFileRef.current.value = '';
  };
  const selectedConfirmedIds = selectedBookingsObjs
    .filter((b) => b.status === 'CONFIRMED')
    .map((b) => b.id);
  const selectedRequestIds = visibleRequestsList.filter((r) => selectedIdSet.has(r.id)).map((r) => r.id);
  const bulkActionPending = bulkConfirmMutation.isPending || bulkCreateDutiesMutation.isPending;

  const nightShiftAuto = isIstNightShift(requestForm.duty_start_time);
  const escortChecked = requestForm.escort_required ?? nightShiftAuto;

  return (
    <div className="space-y-6">
      {!modalOnly && <>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Bookings</h1>
          <p className="text-sm text-slate-400">Manage trip bookings, booking requests, and generate duty rosters.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canAccessRosters && <button
            type="button"
            onClick={() => setIsRostersOpen(true)}
            className="inline-flex items-center gap-2 rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-4 py-2.5 text-sm font-semibold text-indigo-200 hover:bg-indigo-500/20 transition"
          >
            <CalendarClock className="h-4 w-4" />
            Recurring Schedules
          </button>}
          <div className="relative">
            <button
              type="button"
              onClick={() => { setShowExportMenu((open) => !open); setShowImportMenu(false); }}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Download className="h-4 w-4" /> Export Data
            </button>
            {showExportMenu && (
              <div className="absolute right-0 z-40 mt-2 w-[min(24rem,calc(100vw-2rem))] rounded-xl border border-slate-700 bg-slate-900 p-3 shadow-xl">
                <div className="space-y-3">
                  <div>
                    <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-300">Export filters</h2>
                    <p className="mt-1 text-[11px] text-slate-500">Choose the booking date range and service for this export.</p>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1 text-[11px] text-slate-400">
                      <label htmlFor="booking-export-date-from">From</label>
                      <div className="flex gap-1">
                        <input
                          id="booking-export-date-from"
                          type="text"
                          inputMode="numeric"
                          placeholder="dd-mm-yyyy"
                          value={exportDateFrom}
                          maxLength={10}
                          onChange={(event) => setExportDateFrom(event.target.value)}
                          className="min-w-0 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-200 placeholder:text-slate-600"
                        />
                        <button
                          type="button"
                          aria-label="Choose start date from calendar"
                          onClick={() => {
                            const picker = exportFromDatePickerRef.current;
                            if (!picker) return;
                            if (typeof picker.showPicker === 'function') picker.showPicker();
                            else picker.click();
                          }}
                          className="shrink-0 rounded-lg border border-slate-700 bg-slate-950 px-2 text-cyan-300 hover:bg-slate-800"
                        >
                          <CalendarDays className="h-4 w-4" />
                        </button>
                        <input
                          ref={exportFromDatePickerRef}
                          type="date"
                          tabIndex={-1}
                          aria-hidden="true"
                          value={parseExportDate(exportDateFrom) || ''}
                          onChange={(event) => setExportDateFrom(formatExportDateInput(event.target.value))}
                          className="pointer-events-none absolute h-px w-px opacity-0"
                        />
                      </div>
                    </div>
                    <div className="space-y-1 text-[11px] text-slate-400">
                      <label htmlFor="booking-export-date-to">To</label>
                      <div className="flex gap-1">
                        <input
                          id="booking-export-date-to"
                          type="text"
                          inputMode="numeric"
                          placeholder="dd-mm-yyyy"
                          value={exportDateTo}
                          maxLength={10}
                          onChange={(event) => setExportDateTo(event.target.value)}
                          className="min-w-0 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-200 placeholder:text-slate-600"
                        />
                        <button
                          type="button"
                          aria-label="Choose end date from calendar"
                          onClick={() => {
                            const picker = exportToDatePickerRef.current;
                            if (!picker) return;
                            if (typeof picker.showPicker === 'function') picker.showPicker();
                            else picker.click();
                          }}
                          className="shrink-0 rounded-lg border border-slate-700 bg-slate-950 px-2 text-cyan-300 hover:bg-slate-800"
                        >
                          <CalendarDays className="h-4 w-4" />
                        </button>
                        <input
                          ref={exportToDatePickerRef}
                          type="date"
                          tabIndex={-1}
                          aria-hidden="true"
                          value={parseExportDate(exportDateTo) || ''}
                          onChange={(event) => setExportDateTo(formatExportDateInput(event.target.value))}
                          className="pointer-events-none absolute h-px w-px opacity-0"
                        />
                      </div>
                    </div>
                  </div>
                  {(exportDateFrom && exportFromIso === null || exportDateTo && exportToIso === null) && (
                    <p className="text-[11px] text-rose-300">Enter dates in dd-mm-yyyy format.</p>
                  )}
                  {exportFromIso && exportToIso && exportFromIso > exportToIso && (
                    <p className="text-[11px] text-rose-300">The start date must be on or before the end date.</p>
                  )}
                  <label className="block space-y-1 text-[11px] text-slate-400">
                    <span>Service</span>
                    <SearchableSelect
                      aria-label="Filter export by service"
                      value={exportServiceCode}
                      onChange={(event) => { setExportServiceCode(event.target.value); setExportTemplateId(''); }}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-200"
                    >
                      <option value="">All services</option>
                      {exportServices.map((service) => (
                        <option key={service.id} value={service.code}>{service.name}</option>
                      ))}
                    </SearchableSelect>
                  </label>
                  {selectedExportService && <label className="block space-y-1 text-[11px] text-slate-400">
                    <span>Export template</span>
                    <SearchableSelect
                      aria-label="Choose booking export template"
                      value={exportTemplateId}
                      onChange={(event) => setExportTemplateId(event.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-200"
                    >
                      <option value="">Master Sheet defaults</option>
                      {exportTemplates.filter((template) => template.template_type === 'MIS' && template.service_id === selectedExportService.id).map((template) => (
                        <option key={template.id} value={template.id}>{template.name}</option>
                      ))}
                    </SearchableSelect>
                  </label>}
                  <button
                    type="button"
                    disabled={isExportingData || isExportDutiesLoading || hasInvalidExportDate || Boolean(exportFromIso && exportToIso && exportFromIso > exportToIso)}
                    onClick={async () => {
                      setIsExportingData(true);
                      try {
                        const params = new URLSearchParams();
                        if (exportServiceCode) params.set('booking_type', exportServiceCode);
                        if (exportFromIso) params.set('start_date', exportFromIso);
                        if (exportToIso) params.set('end_date', exportToIso);
                        const query = params.toString();
                        const rows = await fetchAllPages<Booking>(query ? `/api/v1/bookings?${query}` : '/api/v1/bookings', 1000);
                        const matchedRows = rows.filter((booking) => {
                          const date = new Date(booking.duty_start_time);
                          if (Number.isNaN(date.getTime())) return !exportFromIso && !exportToIso;
                          const localDate = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
                          return (!exportFromIso || localDate >= exportFromIso) && (!exportToIso || localDate <= exportToIso);
                        });
                        downloadBookingsCSV(matchedRows, customerMap, {
                          PASSENGER: passengerMasterSheet,
                          CARGO: cargoMasterSheet,
                        }, undefined, passengerExportModes, selectedExportService, exportDutiesByBooking, selectedExportTemplate);
                        setShowExportMenu(false);
                      } catch (error) {
                        toast.error(error instanceof Error ? error.message : 'Could not export bookings');
                      } finally {
                        setIsExportingData(false);
                      }
                    }}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-navy-600 px-3 py-2 text-xs font-semibold text-white hover:bg-navy-500 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {isExportingData ? 'Preparing export…' : `Export Data (${bookingPage?.total ?? 0} matching)`}
                  </button>
                </div>
              </div>
            )}
          </div>
          <div className="relative">
            <button
              type="button"
              onClick={() => { setShowImportMenu((open) => !open); setShowExportMenu(false); }}
              className="inline-flex items-center gap-2 rounded-xl bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-amber-500"
            >
              <Upload className="h-4 w-4" /> Import Data
            </button>
            {showImportMenu && (
              <div className="absolute right-0 z-40 mt-2 w-64 rounded-xl border border-slate-700 bg-slate-900 p-1.5 shadow-xl">
                {canCreateBookings && (
                  <button
                    type="button"
                    onClick={() => { setShowImportMenu(false); openBookingCsvSetup(); }}
                    className="w-full rounded-lg px-3 py-2 text-left text-sm text-white hover:bg-slate-800"
                  >
                    Import new bookings
                    <span className="mt-0.5 block text-xs text-slate-400">Create bookings from a CSV file.</span>
                  </button>
                )}
                {canEditBookings && (
                  <button
                    type="button"
                    disabled={selectedEditableBookingIds.length === 0}
                    onClick={() => {
                      setShowImportMenu(false);
                      setEditExportTemplateId('');
                      setBulkEditCsvRows([]);
                      setBulkEditCsvError('');
                      setBulkEditNoChangeCount(0);
                      setIsBulkEditOpen(true);
                    }}
                    className="w-full rounded-lg px-3 py-2 text-left text-sm text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Import edits for selected bookings
                    <span className="mt-0.5 block text-xs text-slate-400">Select editable bookings first ({selectedEditableBookingIds.length} selected).</span>
                  </button>
                )}
              </div>
            )}
          </div>
          {canCreateBookings && <div className="relative">
            <button
              onClick={() => beginCreation('request')}
              className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-navy-800/30 hover:bg-navy-600 transition"
            >
              <Plus className="h-4 w-4" />
              New Booking Request
            </button>
            {creationAction === 'request' && (
              <div className="absolute right-0 z-40 mt-2 w-64 rounded-xl border border-slate-700 bg-slate-900 p-1.5 shadow-xl">
                <button onClick={() => startServiceProviderCreation('request')} className="w-full rounded-lg px-3 py-2 text-left text-sm text-white hover:bg-slate-800">
                  Create as Service Provider
                  <span className="mt-0.5 block text-xs text-slate-400">Select a client, service, and booking template.</span>
                </button>
                <div className="rounded-lg px-3 py-2 text-sm text-slate-500">
                  Create as Client
                  <span className="mt-0.5 block text-xs">Provider selection is next.</span>
                </div>
              </div>
            )}
          </div>}
        </div>
      </div>

      {/* Tabs + Status filter + Search */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex gap-2 p-1 rounded-xl bg-slate-900/60 border border-slate-800 w-fit">
            <button
              onClick={() => {
                setActiveTab('bookings');
                setBookingsSkip(0);
                setSelectedBookingIds([]);
              }}
              className={`px-4 py-2 rounded-lg text-sm font-semibold transition ${
                activeTab === 'bookings' ? 'bg-navy-600 text-white shadow-sm' : 'text-slate-400 hover:text-white'
              }`}
            >
              Bookings
            </button>
            <button
              onClick={() => {
                setActiveTab('requests');
                setBookingsSkip(0);
                setSelectedBookingIds([]);
              }}
              className={`px-4 py-2 rounded-lg text-sm font-semibold transition ${
                activeTab === 'requests' ? 'bg-navy-600 text-white shadow-sm' : 'text-slate-400 hover:text-white'
              }`}
            >
              Booking Requests
            </button>
          </div>

          <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2 max-w-sm w-full">
            <Search className="h-4 w-4 text-slate-500 shrink-0" />
            <input
              type="text"
              placeholder="Search by number, address, or client..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none w-full"
            />
          </div>
        </div>

        {/* Status filter row (bookings tab only) */}
        {activeTab === 'bookings' && (
          <div className="flex items-center gap-2 flex-wrap">
            {STATUS_FILTERS.map((f) => (
              <button
                key={f.value}
                onClick={() => {
                  setStatusFilter(f.value);
                  setBookingsSkip(0);
                }}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  statusFilter === f.value
                    ? 'bg-navy-600 text-white'
                    : 'bg-slate-800 text-slate-400 hover:text-white hover:bg-slate-700'
                }`}
              >
                {f.label}
                {f.value !== 'ALL' && bookingPage && (
                  <span className="ml-1.5 opacity-70">
                    ({bookingPage.status_counts[f.value] ?? 0})
                  </span>
                )}
                {f.value === 'ALL' && bookingPage && (
                  <span className="ml-1.5 opacity-70">({bookingPage.total})</span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* ── Table: Bookings ────────────────────────────────────────────────── */}
      {activeTab === 'bookings' && (
        <div className="space-y-3">
          {visibleBookingsList.length > 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="mr-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Select bookings</span>
                <button
                  type="button"
                  disabled={bulkActionPending}
                  onClick={() =>
                    setSelectedBookingIds(
                      visibleBookingsList.filter((b) => b.status === 'DRAFT' || b.status === 'REQUESTED').map((b) => b.id),
                    )
                  }
                  className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                >
                  Draft / Requested ({visibleBookingsList.filter((b) => b.status === 'DRAFT' || b.status === 'REQUESTED').length})
                </button>
                <button
                  type="button"
                  disabled={bulkActionPending}
                  onClick={() =>
                    setSelectedBookingIds(visibleBookingsList.filter((b) => b.status === 'CONFIRMED').map((b) => b.id))
                  }
                  className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                >
                  Confirmed ({visibleBookingsList.filter((b) => b.status === 'CONFIRMED').length})
                </button>
                {selectedBookingIds.length > 0 && (
                  <button
                    type="button"
                    disabled={bulkActionPending}
                    onClick={() => setSelectedBookingIds([])}
                    className="text-xs text-slate-400 hover:text-white disabled:opacity-40"
                  >
                    Clear selection
                  </button>
                )}
                </div>
                <span className="text-xs font-medium text-slate-300">{selectedBookingIds.length} selected</span>
              </div>
              {selectedBookingIds.length > 0 && (
                <div className="mt-4 grid gap-3 border-t border-slate-800 pt-4 lg:grid-cols-2">
                  {canConfirmBookings && selectedDraftOrReqIds.length > 0 && (
                    <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3">
                      <div>
                        <h2 className="text-xs font-semibold text-cyan-200">Confirm bookings</h2>
                        <p className="mt-1 text-xs text-slate-400">{selectedDraftOrReqIds.length} selected Draft / Requested bookings are ready for confirmation.</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="inline-flex items-center gap-1.5 text-xs text-slate-300">
                          <input
                            type="checkbox"
                            checked={bulkCreateDutiesOnConfirm}
                            disabled={bulkActionPending}
                            onChange={(e) => setBulkCreateDutiesOnConfirm(e.target.checked)}
                            className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900"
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
                          className="inline-flex items-center gap-1.5 rounded-lg bg-navy-600 px-3 py-2 text-xs font-semibold text-white hover:bg-navy-500 disabled:opacity-50"
                        >
                          {bulkActionPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                          Confirm Selected ({selectedDraftOrReqIds.length})
                        </button>
                      </div>
                    </section>
                  )}
                  {canBulkCreateDuties && selectedConfirmedIds.length > 0 && (
                    <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-3">
                      <div>
                        <h2 className="text-xs font-semibold text-emerald-200">Create duties</h2>
                        <p className="mt-1 text-xs text-slate-400">{selectedConfirmedIds.length} selected confirmed bookings can be converted into duties.</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={bulkActionPending}
                          onClick={() =>
                            bulkCreateDutiesMutation.mutate({
                              bookingIds: selectedConfirmedIds,
                            })
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                        >
                          {bulkActionPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CalendarCheck className="h-3.5 w-3.5" />}
                          Create Duties ({selectedConfirmedIds.length})
                        </button>
                      </div>
                    </section>
                  )}
                </div>
              )}
            </div>
          )}
        <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-900/40">
          <table className="w-full text-left text-sm text-slate-300">
            <thead className="border-b border-slate-800 bg-slate-950/80 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <tr>
                <th className="w-10 px-4 py-3.5">
                  <input
                    type="checkbox"
                    aria-label="Select all visible bookings"
                    checked={
                      visibleBookingsList.length > 0 &&
                      visibleBookingsList.every((b) => selectedIdSet.has(b.id))
                    }
                    onChange={() => toggleSelectVisible(visibleBookingsList.map((b) => b.id))}
                    className="h-4 w-4 rounded border-slate-700 bg-slate-900"
                  />
                </th>
                <th className="px-5 py-3.5">Booking # & Client</th>
                <th className="px-5 py-3.5">Type & Service</th>
                <th className="px-5 py-3.5">Route</th>
                <th className="px-5 py-3.5">Duty Start Time</th>
                <th className="px-5 py-3.5">Status</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {isBookingsLoading ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-slate-500">
                    Loading bookings...
                  </td>
                </tr>
              ) : filteredBookings?.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-12 text-center">
                    <div className="flex flex-col items-center justify-center">
                      <CalendarCheck className="h-8 w-8 text-slate-600 mb-2" />
                      <p className="text-sm font-semibold text-slate-300">No bookings found</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {statusFilter !== 'ALL' ? 'Try a different status filter.' : 'Create a booking request and confirm it.'}
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredBookings?.map((booking) => {
                  const paxSummary = getPassengerSummary(booking);
                  const cargoSummary = getCargoSummary(booking);
                  return (
                    <tr key={booking.id} className="hover:bg-slate-800/30 transition">
                      <td className="px-4 py-4">
                        <input
                          type="checkbox"
                          aria-label={`Select booking ${booking.booking_number}`}
                          checked={selectedIdSet.has(booking.id)}
                          onChange={() => toggleBookingSelection(booking.id)}
                          className="h-4 w-4 rounded border-slate-700 bg-slate-900"
                        />
                      </td>
                      <td className="px-5 py-4">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-white">{booking.booking_number}</span>
                          {booking.source && booking.source !== 'MANUAL' && (
                            <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${sourceBadgeClass(booking.source)}`}>
                              {booking.source}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-400 mt-0.5">
                          {customerMap[booking.customer_id] || <span className="text-slate-600 italic">Unknown client</span>}
                        </div>
                      </td>
                      <td className="px-5 py-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-block rounded-md bg-slate-800 px-2 py-0.5 text-xs font-semibold text-slate-300">
                            {booking.booking_type}
                          </span>
                          <span className="inline-block rounded-md bg-navy-900/60 border border-navy-700/40 px-2 py-0.5 text-xs font-semibold text-silver-300">
                            {booking.service_type}
                          </span>
                          {booking.boarding_pin && (
                            <span className="inline-block rounded-md bg-indigo-500/15 border border-indigo-500/30 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-300">
                              PIN {booking.boarding_pin}
                            </span>
                          )}
                          {booking.escort_required && (
                            <span className="inline-block rounded-md bg-rose-500/15 border border-rose-500/30 px-2 py-0.5 text-[11px] font-semibold text-rose-300">
                              🛡 Escort
                            </span>
                          )}
                          {(booking.stops?.length || 0) > 0 && (
                            <span className="inline-block rounded-md bg-cyan-500/10 border border-cyan-500/30 px-2 py-0.5 text-[11px] font-semibold text-cyan-300">
                              📍 {booking.stops!.length} stops
                            </span>
                          )}
                        </div>
                        {booking.service_type === 'PASSENGER' && (paxSummary.leadName || paxSummary.count > 0) && (
                          <div className="mt-1 text-[11px] text-slate-400">
                            {paxSummary.leadName && <span className="text-slate-300 font-medium">{paxSummary.leadName}</span>}
                            {paxSummary.count > 0 && ` · 👤 ${paxSummary.count}`}
                          </div>
                        )}
                        {booking.service_type === 'CARGO' && cargoSummary.label && (
                          <div className="mt-1 text-[11px] text-slate-400 truncate max-w-[220px]">
                            <span className="text-slate-300 font-medium">{cargoSummary.label}</span>
                            {cargoSummary.totalWeight > 0 ? ` · ${cargoSummary.totalWeight} kg` : ''}
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-4 max-w-xs">
                        <div className="flex items-center gap-1.5 text-slate-200 text-xs">
                          <span className="truncate max-w-[120px]">{getRouteAddresses(booking).pickup || '—'}</span>
                          <ArrowRight className="h-3 w-3 flex-shrink-0 text-slate-500" />
                          <span className="truncate max-w-[120px] text-slate-400">{getRouteAddresses(booking).drop || '—'}</span>
                        </div>
                      </td>
                      <td className="px-5 py-4 text-xs text-slate-300">
                        {new Date(booking.duty_start_time).toLocaleString('en-IN')}
                      </td>
                      <td className="px-5 py-4">
                        <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${bookingStatusClass(booking.status)}`}>
                          {booking.status}
                        </span>
                      </td>
                      <td className="px-5 py-4 text-right">
                        <RowActionsMenu
                          items={[
                            {
                              key: 'view',
                              label: 'View Details',
                              icon: <Eye className="h-3.5 w-3.5 text-silver-300" />,
                              onClick: () => openProfile(booking),
                            },
                            {
                              key: 'amend',
                              label: 'Amend Booking',
                              icon: <FileCheck className="h-3.5 w-3.5" />,
                              tone: 'amber',
                              hidden: !canEditBookings || booking.status !== 'CONFIRMED',
                              onClick: () => openAmendment(booking),
                            },
                            {
                              key: 'captain',
                              label: 'Publish to Captains',
                              icon: <Shield className="h-3.5 w-3.5" />,
                              tone: 'cyan',
                              hidden: booking.status !== 'CONFIRMED',
                              onClick: () => setCaptainBooking(booking),
                            },
                            {
                              key: 'cancel',
                              label: 'Cancel Booking',
                              icon: <Ban className="h-3.5 w-3.5" />,
                              tone: 'rose',
                              hidden: booking.status === 'COMPLETED' || booking.status === 'CANCELLED',
                              onClick: () => setCancelConfirm(booking),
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
        </div>
      )}

      {/* ── Table: Booking Requests ────────────────────────────────────────── */}
      {activeTab === 'requests' && (
        <div className="space-y-5">
          {visibleRequestsList.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-2.5 text-xs">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={bulkActionPending}
                  onClick={() => toggleSelectVisible(visibleRequestsList.map((r) => r.id))}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                >
                  {visibleRequestsList.every((r) => selectedIdSet.has(r.id))
                    ? `Deselect All (${visibleRequestsList.length})`
                    : `Select All Requests (${visibleRequestsList.length})`}
                </button>
                {selectedRequestIds.length > 0 && (
                  <span className="text-slate-400">{selectedRequestIds.length} selected</span>
                )}
              </div>
              {canConfirmBookings && selectedRequestIds.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={bulkCreateDutiesOnConfirm}
                      disabled={bulkActionPending}
                      onChange={(e) => setBulkCreateDutiesOnConfirm(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900"
                    />
                    Create duties
                  </label>
                  <button
                    type="button"
                    disabled={bulkActionPending}
                    onClick={() =>
                      bulkConfirmMutation.mutate({
                        bookingIds: selectedRequestIds,
                        createDuties: bulkCreateDutiesOnConfirm,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-navy-600 px-3 py-1.5 font-semibold text-white hover:bg-navy-500 disabled:opacity-50"
                  >
                    {bulkActionPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                    Confirm Selected ({selectedRequestIds.length})
                  </button>
                </div>
              )}
            </div>
          )}
          <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-900/40">
          <table className="w-full text-left text-sm text-slate-300">
            <thead className="border-b border-slate-800 bg-slate-950/80 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <tr>
                <th className="w-10 px-4 py-3.5">
                  <input
                    type="checkbox"
                    aria-label="Select all visible booking requests"
                    checked={
                      visibleRequestsList.length > 0 &&
                      visibleRequestsList.every((r) => selectedIdSet.has(r.id))
                    }
                    onChange={() => toggleSelectVisible(visibleRequestsList.map((r) => r.id))}
                    className="h-4 w-4 rounded border-slate-700 bg-slate-900"
                  />
                </th>
                <th className="px-5 py-3.5">Booking # & Client</th>
                <th className="px-5 py-3.5">Type & Service</th>
                <th className="px-5 py-3.5">Route</th>
                <th className="px-5 py-3.5">Status</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {isRequestsLoading ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-slate-500">
                    Loading booking requests...
                  </td>
                </tr>
              ) : filteredRequests?.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-12 text-center">
                    <div className="flex flex-col items-center justify-center">
                      <FileCheck className="h-8 w-8 text-slate-600 mb-2" />
                      <p className="text-sm font-semibold text-slate-300">No booking requests</p>
                      <p className="text-xs text-slate-500 mt-0.5">Click "New Booking Request" to create one.</p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredRequests?.map((req) => {
                  const paxSummary = getPassengerSummary(req);
                  return (
                    <tr key={req.id} className="hover:bg-slate-800/30 transition">
                      <td className="px-4 py-4">
                        <input
                          type="checkbox"
                          aria-label={`Select request ${req.booking_number}`}
                          checked={selectedIdSet.has(req.id)}
                          onChange={() => toggleBookingSelection(req.id)}
                          className="h-4 w-4 rounded border-slate-700 bg-slate-900"
                        />
                      </td>
                      <td className="px-5 py-4">
                        <div className="font-mono font-semibold text-white">{req.booking_number}</div>
                        <div className="text-xs text-slate-400 mt-0.5">
                          {customerMap[req.customer_id] || <span className="text-slate-600 italic">Unknown client</span>}
                        </div>
                      </td>
                      <td className="px-5 py-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-block rounded-md bg-slate-800 px-2 py-0.5 text-xs font-semibold text-slate-300">
                            {req.booking_type}
                          </span>
                          <span className="inline-block rounded-md bg-navy-900/60 border border-navy-700/40 px-2 py-0.5 text-xs font-semibold text-silver-300">
                            {req.service_type}
                          </span>
                        </div>
                        {req.service_type === 'PASSENGER' && (paxSummary.leadName || paxSummary.count > 0) && (
                          <div className="mt-1 text-[11px] text-slate-400">
                            {paxSummary.leadName && <span className="text-slate-300 font-medium">{paxSummary.leadName}</span>}
                            {paxSummary.count > 0 && ` · 👤 ${paxSummary.count}`}
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-4 max-w-xs">
                        <div className="flex items-center gap-1.5 text-xs text-slate-200">
                          <span className="truncate max-w-[120px]">{getRouteAddresses(req).pickup || '—'}</span>
                          <ArrowRight className="h-3 w-3 flex-shrink-0 text-slate-500" />
                          <span className="truncate max-w-[120px] text-slate-400">{getRouteAddresses(req).drop || '—'}</span>
                        </div>
                      </td>
                      <td className="px-5 py-4">
                        <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${reqStatusClass(req.status)}`}>
                          {req.status}
                        </span>
                      </td>
                      <td className="px-5 py-4 text-right">
                        <RowActionsMenu
                          items={[
                            {
                              key: 'submit',
                              label: 'Submit Request',
                              icon: <Clock className="h-3.5 w-3.5" />,
                              hidden: req.status !== 'DRAFT',
                              disabled: submitRequestMutation.isPending,
                              onClick: () => submitRequestMutation.mutate(req.id),
                            },
                            {
                              key: 'confirm',
                              label: 'Confirm & Create Duty',
                              icon: <CheckCircle2 className="h-3.5 w-3.5" />,
                              tone: 'emerald',
                              hidden: !canConfirmBookings || (req.status !== 'DRAFT' && req.status !== 'REQUESTED'),
                              disabled: confirmRequestMutation.isPending,
                              onClick: () => confirmRequestMutation.mutate(req.id),
                            },
                            {
                              key: 'cancel',
                              label: 'Cancel Booking',
                              icon: <Ban className="h-3.5 w-3.5" />,
                              tone: 'rose',
                              hidden: req.status === 'COMPLETED' || req.status === 'CANCELLED',
                              onClick: () => setCancelConfirm(req),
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
          <YatraaGoIntakePanel />
        </div>
      )}
      {!modalOnly && bookingPage && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/50 px-4 py-3 text-xs text-slate-400">
          <span>
            Showing {bookingPage.total === 0 ? 0 : bookingsSkip + 1}–{bookingsSkip + bookings.length} of {bookingPage.total} bookings
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={bookingsSkip === 0 || isBookingsLoading}
              onClick={() => setBookingsSkip((skip) => Math.max(0, skip - BOOKINGS_PAGE_SIZE))}
              className="rounded-md border border-slate-700 px-3 py-1.5 font-medium text-slate-200 disabled:opacity-40"
            >Previous</button>
            <button
              type="button"
              disabled={isBookingsLoading || bookingsSkip + bookings.length >= bookingPage.total}
              onClick={() => setBookingsSkip((skip) => skip + BOOKINGS_PAGE_SIZE)}
              className="rounded-md border border-slate-700 px-3 py-1.5 font-medium text-slate-200 disabled:opacity-40"
            >Next</button>
          </div>
        </div>
      )}
      </>}

      <RequestCaptainModal booking={captainBooking} onClose={() => setCaptainBooking(null)} />
      <RecurringRostersModal
        isOpen={isRostersOpen}
        onClose={() => setIsRostersOpen(false)}
        customers={customers || []}
        canCreateRosters={canCreateRosters}
        canEditRosters={canEditRosters}
        canGenerateBookings={canGenerateRosterBookings}
      />

      {/* ── Booking Detail Modal ───────────────────────────────────────────── */}
      <BookingDetailModal
        selectedBooking={selectedBooking}
        setSelectedBooking={setSelectedBooking}
        customerMap={customerMap}
        passengerMasterSheet={passengerMasterSheet}
        cargoMasterSheet={cargoMasterSheet}
        passengerExportModes={passengerExportModes}
        exportServices={exportServices}
        exportDutiesByBooking={exportDutiesByBooking}
        bookingDuties={bookingDuties}
        isBookingDutiesLoading={isBookingDutiesLoading}
        dutyVehicles={dutyVehicles}
        canEditBookings={canEditBookings}
        guardNameInput={guardNameInput}
        setGuardNameInput={setGuardNameInput}
        guardSaveMsg={guardSaveMsg}
        updateGuardMutation={updateGuardMutation}
        showAddDutyForm={showAddDutyForm}
        setShowAddDutyForm={setShowAddDutyForm}
        addDutyForm={addDutyForm}
        setAddDutyForm={setAddDutyForm}
        addDutyMutation={addDutyMutation}
        openAmendment={openAmendment}
        setCancelConfirm={setCancelConfirm}
      />
      {/* ── Cancel Confirm Modal ───────────────────────────────────────────── */}
      {cancelConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="w-full max-w-sm rounded-2xl border border-rose-500/30 bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-3">
              <div className="rounded-full bg-rose-500/15 p-2">
                <Ban className="h-5 w-5 text-rose-400" />
              </div>
              <div>
                <h3 className="font-bold text-white">Cancel Booking</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Cancel <span className="font-mono font-semibold text-silver-300">{cancelConfirm.booking_number}</span>?
                </p>
              </div>
            </div>
            <p className="text-sm text-slate-400">This action cannot be undone. Any associated duties must be cancelled separately.</p>
            {formError && (
              <div className="flex items-center gap-2 rounded-xl bg-rose-500/10 border border-rose-500/20 p-3 text-sm text-rose-400">
                <AlertCircle className="h-4 w-4 flex-shrink-0" />
                {formError}
              </div>
            )}
            <div className="flex justify-end gap-3 pt-2 border-t border-slate-800">
              <button
                onClick={() => { setCancelConfirm(null); setFormError(''); }}
                className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
              >
                Keep Booking
              </button>
              <button
                onClick={() => cancelBookingMutation.mutate(cancelConfirm.id)}
                disabled={cancelBookingMutation.isPending}
                className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500 transition disabled:opacity-50"
              >
                {cancelBookingMutation.isPending ? 'Cancelling...' : 'Yes, Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── New Booking Modal ──────────────────────────────────────────────── */}
      <FormModal
        isOpen={isCreateSetupOpen}
        onClose={closeCreationFlow}
        locked={bulkMutation.isPending}
        size="compact"
        title="Create booking"
        subtitle="Choose the booking category and creation method."
        footer={
          <>
            <button type="button" onClick={closeCreationFlow} className="rounded-xl border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800">Cancel</button>
            <button
              type="button"
              disabled={creationMethod === 'csv'
                ? bulkRows.length === 0 || bulkRejectionMessages.length > 0 || !bulkCustomerId || !bulkServiceCode || bulkMutation.isPending || Boolean(bulkResult)
                : !requestForm.customer_id || !requestForm.booking_type}
              onClick={() => {
                if (creationMethod === 'csv') {
                  setBulkParseError('');
                  bulkMutation.mutate(bulkRows);
                } else {
                  setIsCreateSetupOpen(false);
                }
              }}
              className="rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {creationMethod === 'csv'
                ? bulkMutation.isPending ? `Importing (${Math.round(bulkProgress)}%)…` : bulkResult ? 'Import complete' : `Import ${bulkRows.length || ''} bookings`.trim()
                : 'Continue to booking details'}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <fieldset>
            <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Booking category</legend>
            <div className="grid grid-cols-2 gap-2">
              {(['PASSENGER', 'CARGO'] as const).filter((category) => category === 'PASSENGER' ? serviceConfig.passenger : serviceConfig.cargo).map((category) => (
                <button key={category} type="button" onClick={() => { setRequestForm({ ...requestForm, service_type: category, booking_type: '', rate_card_version_id: undefined }); setBulkServiceCode(''); setBulkRateCardVersionId(''); setBulkRows([]); setBulkParseError(''); if (fileRef.current) fileRef.current.value = ''; }}
                  className={`rounded-lg border px-3 py-2.5 text-sm font-semibold ${requestForm.service_type === category ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-white' : 'border-slate-700 text-slate-300 hover:bg-slate-800'}`}>
                  {category === 'PASSENGER' ? 'Passenger booking' : 'Cargo booking'}
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Booking schedule</legend>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setIsRecurringRoster(false)} className={`rounded-lg border px-3 py-2 text-left ${!isRecurringRoster ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-white' : 'border-slate-700 text-slate-300 hover:bg-slate-800'}`}>
                <span className="block text-sm font-semibold">One-time booking</span><span className="mt-0.5 block text-[11px] opacity-75">A single trip booking</span>
              </button>
              <button type="button" onClick={() => { setIsRecurringRoster(true); setCreationMethod('single'); }} className={`rounded-lg border px-3 py-2 text-left ${isRecurringRoster ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-white' : 'border-slate-700 text-slate-300 hover:bg-slate-800'}`}>
                <span className="block text-sm font-semibold">Recurring schedule</span><span className="mt-0.5 block text-[11px] opacity-75">Create a reusable roster</span>
              </button>
            </div>
          </fieldset>

          <div className="grid grid-cols-1 gap-3">
            <label className="text-xs font-medium text-slate-400">Client
              <select value={requestForm.customer_id} onChange={(event) => { const customerId = event.target.value; setRequestForm({ ...requestForm, customer_id: customerId, booking_type: '', rate_card_version_id: undefined }); setBulkCustomerId(customerId); setBulkServiceCode(''); setBulkRateCardVersionId(''); setBulkRows([]); setBulkParseError(''); setBulkResult(null); if (fileRef.current) fileRef.current.value = ''; }} className="mt-1 h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white">
                <option value="">Select client</option>{customers?.map((customer) => <option key={customer.id} value={customer.id}>{customer.zolexora_id || customer.client_code || customer.id} — {customer.name}</option>)}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-400">Booking type
              <select value={requestForm.booking_type} disabled={!requestForm.customer_id} onChange={(event) => { const code = event.target.value; const service = orgServices.find((item) => item.code === code); setRequestForm({ ...requestForm, booking_type: code as BookingType, service_type: service?.service_category ?? requestForm.service_type, rate_card_version_id: undefined }); setBulkServiceCode(code); setBulkRateCardVersionId(''); setBulkRows([]); setBulkParseError(''); setBulkResult(null); if (fileRef.current) fileRef.current.value = ''; }} className="mt-1 h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white disabled:opacity-50">
                <option value="">{requestForm.customer_id ? 'Select booking type' : 'Select a client first'}</option>{orgServices.filter((service) => service.service_category === requestForm.service_type).map((service) => <option key={service.id} value={service.code}>{service.name}</option>)}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-400">Rate card version (optional)
              <select value={requestForm.rate_card_version_id ?? ''} disabled={!requestForm.customer_id || !requestForm.booking_type || isRateCardsLoading} onChange={(event) => { const versionId = event.target.value; setRequestForm({ ...requestForm, rate_card_version_id: versionId || undefined }); setBulkRateCardVersionId(versionId); setBulkRows((rows) => rows.map((row) => ({ ...row, rate_card_version_id: versionId || undefined }))); }} className="mt-1 h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white disabled:opacity-50">
                <option value="">{isRateCardsLoading ? 'Loading rate cards…' : 'Auto-select active rate card on confirm (optional)'}</option>{selectableRateCardVersions.map((version) => <option key={version.id} value={version.id}>{version.cardName} · v{version.version_number} · {version.currency}</option>)}
              </select>
            </label>
          </div>

          <fieldset>
            <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Create using</legend>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setCreationMethod('single')} className={`rounded-lg border px-3 py-2 text-sm font-semibold ${creationMethod === 'single' ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-white' : 'border-slate-700 text-slate-300 hover:bg-slate-800'}`}>Single booking</button>
              <button type="button" disabled={isRecurringRoster} onClick={() => { setCreationMethod('csv'); setBulkCustomerId(requestForm.customer_id); setBulkServiceCode(requestForm.booking_type ?? ''); setBulkRateCardVersionId(requestForm.rate_card_version_id ?? ''); setBulkRows([]); setBulkParseError(''); setBulkResult(null); if (fileRef.current) fileRef.current.value = ''; }} className={`rounded-lg border px-3 py-2 text-sm font-semibold ${creationMethod === 'csv' ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-white' : 'border-slate-700 text-slate-300 hover:bg-slate-800'} disabled:cursor-not-allowed disabled:opacity-40`}>Bulk CSV upload</button>
            </div>
            {isRecurringRoster && <p className="mt-1.5 text-[11px] text-slate-500">Recurring schedules are created as roster templates. CSV booking import supports one-time bookings.</p>}
          </fieldset>

          {creationMethod === 'csv' && <section className="space-y-3 rounded-xl border border-slate-700 bg-slate-950/70 p-3">
            <div className="flex items-center justify-between gap-3">
              <div><h3 className="text-sm font-semibold text-white">Bulk import bookings</h3><p className="mt-0.5 text-[11px] text-slate-400">Download this service’s CSV template, fill it in, then upload it here.</p></div>
              <button type="button" disabled={!bulkCustomerId || !selectedBulkService || isBulkSchemaLoading || bulkAllSpecs.length === 0}
                onClick={() => downloadDynamicBookingTemplate(bulkRequiredSpecs.length > 0 ? bulkRequiredSpecs : bulkAllSpecs, selectedBulkService?.code || 'booking', selectedBulkService?.service_category === 'PASSENGER')}
                className="shrink-0 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-40">Download CSV template</button>
            </div>
            {selectedBulkService && !isBulkSchemaLoading && <p className="text-[11px] text-slate-500">Required columns: {bulkRequiredSpecs.map((spec) => spec.header).join(', ') || 'No required fields configured'}</p>}
            <input ref={fileRef} type="file" accept=".csv,text/csv" disabled={!bulkCustomerId || !selectedBulkService || isBulkSchemaLoading || bulkAllSpecs.length === 0}
              onChange={handleBulkFileChange} className="block w-full rounded-lg border border-slate-700 bg-slate-900 p-2 text-xs text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-slate-700 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white disabled:opacity-40" />
            {bulkParseError && <div className="whitespace-pre-line rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300">{bulkParseError}</div>}
            {bulkRows.length > 0 && <div className={`rounded-lg border p-2.5 text-xs ${bulkRejectionMessages.length ? 'border-rose-500/30 bg-rose-500/10 text-rose-300' : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'}`}>
              {bulkRows.length} booking rows found · {validBulkRows.length} valid{bulkRejectionMessages.length ? ` · ${bulkRejectionMessages.length} rows need corrections` : ''}
              {bulkRejectionMessages.length > 0 && <ul className="mt-1 max-h-24 list-disc overflow-y-auto pl-4">{bulkRejectionMessages.slice(0, 8).map((message, index) => <li key={index}>{message}</li>)}</ul>}
            </div>}
            {bulkResult && <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-300">Import finished: {bulkResult.created_count} bookings created, {bulkResult.failed_count} failed.</p>}
          </section>}
        </div>
      </FormModal>

      <BookingFormModal
        isRequestModalOpen={isRequestModalOpen}
        isCreateSetupOpen={isCreateSetupOpen}
        isCreateMode={isCreateMode}
        amendingBooking={amendingBooking}
        closeCreationFlow={closeCreationFlow}
        requestForm={requestForm}
        setRequestForm={setRequestForm}
        requestCustomValues={requestCustomValues}
        setRequestCustomValues={setRequestCustomValues}
        formError={formError}
        setFormError={setFormError}
        createRequestMutation={createRequestMutation}
        customers={customers}
        orgServices={orgServices}
        rosterDrivers={rosterDrivers}
        rosterVehicles={rosterVehicles}
        serviceConfig={serviceConfig}
        canCreateRosters={canCreateRosters}
        isRecurringRoster={isRecurringRoster}
        setIsRecurringRoster={setIsRecurringRoster}
        rosterFields={rosterFields}
        setRosterFields={setRosterFields}
        hasServiceSelection={hasServiceSelection}
        isRateCardsLoading={isRateCardsLoading}
        isSchemaLoading={isSchemaLoading}
        selectableRateCardVersions={selectableRateCardVersions}
        resolvedRequestSchema={resolvedRequestSchema}
        passengers={passengers}
        cargoItems={cargoItems}
        formStops={formStops}
        updatePassengers={updatePassengers}
        updatePassenger={updatePassenger}
        updateCargoItems={updateCargoItems}
        updateStops={updateStops}
        nightShiftAuto={nightShiftAuto}
        escortChecked={escortChecked}
        showRequirements={showRequirements}
        setShowRequirements={setShowRequirements}
        showStops={showStops}
        setShowStops={setShowStops}
        effectiveShowRequirements={effectiveShowRequirements}
        effectiveShowStops={effectiveShowStops}
        hasVisibleRouteSection={hasVisibleRouteSection}
        hasVisiblePaxFields={hasVisiblePaxFields}
        hasVisibleCargoFields={hasVisibleCargoFields}
        hasVisibleVehicleSubFields={hasVisibleVehicleSubFields}
        hasVisibleDriverSubFields={hasVisibleDriverSubFields}
        hasVisibleStopsSubFields={hasVisibleStopsSubFields}
        isStandardFieldVisible={isStandardFieldVisible}
        isStandardFieldRequired={isStandardFieldRequired}
        isSubFieldVisible={isSubFieldVisible}
        isSubFieldRequired={isSubFieldRequired}
        pVis={pVis}
        pReq={pReq}
        cVis={cVis}
        cReq={cReq}
        sVis={sVis}
        sReq={sReq}
      />

      {/* ── Bulk Import Bookings Modal ─────────────────────────────────────── */}
      <BulkImportBookingsModal
        isBulkOpen={isBulkOpen}
        closeBulk={closeBulk}
        bulkMutation={bulkMutation}
        bulkResult={bulkResult}
        setBulkResult={setBulkResult}
        bulkRows={bulkRows}
        setBulkRows={setBulkRows}
        validBulkRows={validBulkRows}
        bulkRejectionMessages={bulkRejectionMessages}
        bulkParseError={bulkParseError}
        setBulkParseError={setBulkParseError}
        bulkProgress={bulkProgress}
        bulkCustomerId={bulkCustomerId}
        setBulkCustomerId={setBulkCustomerId}
        bulkServiceCode={bulkServiceCode}
        setBulkServiceCode={setBulkServiceCode}
        bulkRateCardVersionId={bulkRateCardVersionId}
        setBulkRateCardVersionId={setBulkRateCardVersionId}
        bulkOrgServices={bulkOrgServices}
        selectedBulkService={selectedBulkService}
        selectableBulkRateCardVersions={selectableBulkRateCardVersions}
        bulkRequiredSpecs={bulkRequiredSpecs}
        isBulkSchemaLoading={isBulkSchemaLoading}
        isRateCardsLoading={isRateCardsLoading}
        customers={customers}
        serviceConfig={serviceConfig}
        fileRef={fileRef}
        handleBulkFileChange={handleBulkFileChange}
      />

      {isBulkEditOpen && (
        <FormModal onClose={() => { setIsBulkEditOpen(false); onActionClose?.(); setBulkEditCsvRows([]); setBulkEditCsvError(''); setBulkEditNoChangeCount(0); if (bulkEditFileRef.current) bulkEditFileRef.current.value = ''; }} title="Edit bookings" subtitle="Choose the bookings to edit, download their CSV, then upload your amended file." size="compact">
          <div className="space-y-4">
            <p className="text-xs text-slate-400">
              The CSV contains editable booking fields from the master sheet. System-managed, calculated, and rate-card value fields are excluded. Blank cells are rejected: use {KEEP_CSV_CELL} to keep a value and {CLEAR_CSV_CELL} to clear an optional text field. For list fields, separate values with |. Keep all exported repeated-item rows and their row metadata. Confirmed bookings allow escort guard name changes only; other changes require an amendment.
            </p>
            {selectedEditableBookings.length === 0 && <div className="space-y-3 rounded-xl border border-slate-700 bg-slate-950/70 p-3">
              <div className="flex items-center justify-between gap-2"><span className="text-xs font-medium text-slate-300">Select booking date and time range</span><DateTimeRangePicker from={editRangeFrom} to={editRangeTo} onApply={(from, to) => { setEditRangeFrom(from); setEditRangeTo(to); setBulkEditCsvRows([]); setBulkEditCsvError(''); setBulkEditNoChangeCount(0); if (bulkEditFileRef.current) bulkEditFileRef.current.value = ''; }} /></div>
              <label className="block text-xs font-medium text-slate-400">Service
                <select value={editRangeServiceCode} onChange={(event) => { setEditRangeServiceCode(event.target.value); setEditExportTemplateId(''); setBulkEditCsvRows([]); setBulkEditCsvError(''); setBulkEditNoChangeCount(0); if (bulkEditFileRef.current) bulkEditFileRef.current.value = ''; }} className="mt-1 h-9 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-sm text-white">
                  <option value="">All services</option>{exportServices.map((service) => <option key={service.id} value={service.code}>{service.name}</option>)}
                </select>
              </label>
            </div>}
            {editTemplateService && <label className="block text-xs font-medium text-slate-400">Edit export template
              <select value={editExportTemplateId} onChange={(event) => { setEditExportTemplateId(event.target.value); setBulkEditCsvRows([]); setBulkEditCsvError(''); setBulkEditNoChangeCount(0); if (bulkEditFileRef.current) bulkEditFileRef.current.value = ''; }} className="mt-1 h-9 w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-sm text-white">
                <option value="">All editable fields</option>
                {exportTemplates.filter((template) => template.template_type === 'EDIT' && template.service_id === editTemplateService.id).map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
              </select>
            </label>}
            {editTargetBookings.length > 0 && editServiceCodes.length > 1 && <p className="text-xs text-slate-500">Edit export templates are service-specific. Select bookings from one service to use a template; this selection includes multiple services.</p>}
            <div className="rounded-lg border border-[var(--border)] bg-[var(--page-bg)] px-3 py-2 text-xs text-[var(--muted)]">
              {selectedEditableBookings.length > 0
                ? `${selectedEditableBookings.length} manually selected editable booking${selectedEditableBookings.length === 1 ? '' : 's'}`
                : editRangeFrom && editRangeTo
                  ? `${editTargetBookings.length} editable booking${editTargetBookings.length === 1 ? '' : 's'} match this range`
                  : 'Choose a date/time range to load editable bookings.'}
            </div>
            <button type="button" disabled={editTargetBookings.length === 0} onClick={exportEditTargetBookings} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-40"><Download className="h-3.5 w-3.5" />Download bookings CSV ({editTargetBookings.length})</button>
            <input
              ref={bulkEditFileRef}
              type="file"
              accept=".csv,text/csv"
              disabled={editTargetBookings.length === 0}
              className="block w-full text-xs text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-800 file:px-3 file:py-2 file:font-semibold file:text-slate-200"
              onChange={(event) => readBookingEditCsv(event.target.files?.[0])}
            />
            <p className="text-[11px] text-slate-500">Edit the downloaded rows in your spreadsheet, then upload that amended CSV here.</p>
            {bulkEditCsvError && <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 text-xs text-rose-300">{bulkEditCsvError}</p>}
            {bulkEditCsvRows.length > 0 && (
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-300">
                Ready to import {bulkEditCsvRows.length} booking rows and {bulkEditCsvRows.reduce((n, row) => n + Object.keys(row.updates).length, 0)} field changes.{bulkEditNoChangeCount > 0 ? ` ${bulkEditNoChangeCount} unchanged rows will be skipped.` : ''}
              </div>
            )}
            <div className="flex justify-end gap-2 border-t border-slate-800 pt-3">
              <button type="button" onClick={() => { setIsBulkEditOpen(false); onActionClose?.(); setBulkEditCsvRows([]); setBulkEditCsvError(''); if (bulkEditFileRef.current) bulkEditFileRef.current.value = ''; }} className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800">Cancel</button>
              <button
                type="button"
                disabled={bulkEditMutation.isPending || bulkEditCsvRows.length === 0}
                onClick={() => bulkEditMutation.mutate({ items: bulkEditCsvRows.map((row) => ({ booking_id: row.record_id, updates: row.updates })) })}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
              >
                {bulkEditMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Import {bulkEditCsvRows.length} Booking Edits
              </button>
            </div>
          </div>
        </FormModal>
      )}

      <CsvImportProgressOverlay
        active={(isBulkOpen || (isCreateSetupOpen && creationMethod === 'csv')) && bulkMutation.isPending}
        title={`Importing ${bulkRows.length} booking${bulkRows.length === 1 ? '' : 's'}`}
        subtitle={`${bulkRows.reduce((sum, r) => sum + Number(r._employeeCount ?? 1), 0)} employee record(s)`}
        progress={bulkProgress}
        elapsedSeconds={bulkElapsedSeconds}
        stages={[
          'Validating CSV rows and required fields...',
          'Checking Master Sheet rules and formulas...',
          'Saving bookings atomically to database...',
        ]}
      />
    </div>
  );
}
