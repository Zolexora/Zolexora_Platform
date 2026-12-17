import { useState, useRef, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Truck, Plus, Search, AlertCircle, X, Navigation, ShieldCheck, Upload, Download, CheckCircle2, Building2, Pencil, Eye, ArrowRightLeft, Check } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, fetchAllPages } from '../../lib/api';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useAuth } from '../auth/useAuth';
import { useApplicationRuntime } from '../../providers/ApplicationRuntimeProvider';
import { resolveServiceConfig } from '../../lib/serviceConfig';
import type { Vehicle, VehicleBodyType, VehicleCreate, VehicleTransferRequest, Vendor } from '../../types';
import { EntityComplianceManager } from '../compliance/EntityComplianceManager';
import { DownloadChoiceModal, type DownloadTarget } from '../../components/DownloadChoiceModal';
import { CsvImportProgressOverlay } from '../../components/CsvImportProgressOverlay';
import { FormModal } from '../../components/FormModal';
import { OperatingUnitSelectFields } from '../../components/OperatingUnitSelectFields';
import { RowActionsMenu } from '../../components/RowActionsMenu';
import { SearchableSelect } from '../../components/SearchableSelect';
import {
  buildOperatingUnitMap,
  formatOperatingUnitLabel,
  getRootOperatingUnitId,
  getRootOperatingUnits,
  type OperatingUnitOption,
} from '../../lib/operatingUnitHierarchy';

// ── Vehicle Type Options (Public Transport default + Cargo + Custom) ─────────

const PUBLIC_TRANSPORT_TYPES: { value: VehicleBodyType; label: string }[] = [
  { value: 'SEDAN', label: 'Sedan / Cab (4+1)' },
  { value: 'HATCHBACK', label: 'Hatchback' },
  { value: 'SUV', label: 'SUV / MUV (6+1 / 7+1)' },
  { value: 'TEMPO_TRAVELLER', label: 'Tempo Traveller (12-26 Seater)' },
  { value: 'MINI_BUS', label: 'Mini Bus' },
  { value: 'BUS', label: 'Bus / Coach' },
  { value: 'AUTO_RICKSHAW', label: 'Auto Rickshaw / 3-Wheeler' },
  { value: 'EV_CAB', label: 'Electric Cab (EV)' },
];

const CARGO_TYPES: { value: VehicleBodyType; label: string }[] = [
  { value: 'TRUCK', label: 'Open Truck' },
  { value: 'CONTAINER', label: 'Container Body' },
  { value: 'TRAILER', label: 'Semi-Trailer' },
  { value: 'TANKER', label: 'Fuel Tanker' },
  { value: 'TIPPER', label: 'Tipper / Dumper' },
  { value: 'TEMPO', label: 'Tempo / LCV' },
  { value: 'PICKUP', label: 'Pickup' },
];

// ── CSV Helpers (aligned 1-to-1 with Single Entry) ───────────────────────────

const TEMPLATE_HEADERS = [
  'Registration Number',
  'Vehicle Type',
  'Operating Unit Code',
  'Sub Operating Unit Code',
  'Vendor Zolexora ID',
  'Make',
  'Model',
  'Year',
  'Fuel Type',
  'Capacity',
  'Odometer (KM)',
  'FASTag ID',
  'GPS Device ID',
];

const HEADER_ALIASES: Record<string, string> = {
  'registration number': 'registration_number',
  'registration no': 'registration_number',
  'reg no': 'registration_number',
  'reg number': 'registration_number',
  'vehicle number': 'registration_number',
  'vehicle no': 'registration_number',
  'vehicle type': 'vehicle_type',
  'custom type': 'custom_vehicle_type',
  'custom vehicle type': 'custom_vehicle_type',
  'operating unit': 'operating_unit_code',
  'operating unit code': 'operating_unit_code',
  'operating unit name': 'operating_unit_code',
  'unit': 'operating_unit_code',
  'unit code': 'operating_unit_code',
  'unit name': 'operating_unit_code',
  'ou': 'operating_unit_code',
  'ou code': 'operating_unit_code',
  'sub operating unit': 'sub_operating_unit_code',
  'sub operating unit code': 'sub_operating_unit_code',
  'sub operating unit name': 'sub_operating_unit_code',
  'operating sub unit': 'sub_operating_unit_code',
  'operating sub unit code': 'sub_operating_unit_code',
  'operating sub unit name': 'sub_operating_unit_code',
  'sub unit': 'sub_operating_unit_code',
  'sub unit code': 'sub_operating_unit_code',
  'sub unit name': 'sub_operating_unit_code',
  'sub ou': 'sub_operating_unit_code',
  'sub ou code': 'sub_operating_unit_code',
  'ownership': 'ownership_type',
  'ownership type': 'ownership_type',
  'status': 'status',
  'rc number': 'rc_number',
  'vendor code': 'vendor_code',
  'vendor zolexora id': 'vendor_zolexora_id',
  'make': 'make',
  'model': 'model',
  'year': 'year',
  'fuel type': 'fuel_type',
  'capacity': 'payload_capacity_kg',
  'payload capacity kg': 'payload_capacity_kg',
  'odometer (km)': 'odometer_km',
  'odometer km': 'odometer_km',
  'odometer': 'odometer_km',
  'fastag id': 'fastag_id',
  'gps device id': 'gps_device_id',
};

const IGNORED_EXPORT_HEADERS = new Set(['vendor name', 'vendor pan', 'created at', 'id']);

function normalizeCsvHeader(raw: string): string {
  return raw.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
}

type BulkRow = Record<string, string>;
interface BulkResult {
  succeeded: number;
  failed: number;
  errors: { row: number; registration_number?: string; error: string }[];
}

function splitCsvLine(line: string): string[] {
  const cols: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

function parseVehicleCSV(text: string): { rows: BulkRow[]; unknownHeaders: string[]; hasUpdatableColumn: boolean } {
  const cleaned = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = cleaned.split('\n').filter(Boolean);
  if (lines.length < 2) return { rows: [], unknownHeaders: [], hasUpdatableColumn: false };
  const rawCols = splitCsvLine(lines[0]);
  const unknownHeaders: string[] = [];
  const cols = rawCols.map((c) => {
    const norm = normalizeCsvHeader(c);
    if (HEADER_ALIASES[norm]) return HEADER_ALIASES[norm];
    if (IGNORED_EXPORT_HEADERS.has(norm) || !norm) return '';
    unknownHeaders.push(c);
    return norm;
  });
  const hasUpdatableColumn = cols.some((col) => Boolean(col) && col !== 'registration_number' && !unknownHeaders.includes(col));
  const rows = lines.slice(1).map((row) => {
    const vals = splitCsvLine(row);
    const obj: BulkRow = {};
    cols.forEach((col, i) => {
      if (col && vals[i] !== undefined && vals[i] !== '') obj[col] = vals[i];
    });
    return obj;
  });
  return { rows, unknownHeaders, hasUpdatableColumn };
}

function downloadCSVTemplate(sampleVendorId?: string, sampleOuCode?: string) {
  const vendorId = sampleVendorId || '';
  const ouCode = sampleOuCode || '';
  const sampleRows = [
    `MH12AB1234,SEDAN,${ouCode},,${vendorId},Maruti Suzuki,Dzire Tour S,2023,CNG,4,12000,,`,
    `DL01CD5678,BUS,${ouCode},,${vendorId},Tata Motors,Starbus 32,2022,DIESEL,32,45000,,`,
  ].join('\n');
  const content = TEMPLATE_HEADERS.join(',') + '\n' + sampleRows;
  const blob = new Blob([content], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'vehicles_bulk_template.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

const EXPORT_HEADERS = [
  'Registration Number', 'Vehicle Type', 'Custom Type', 'Ownership', 'Status',
  'Operating Unit Code', 'Sub Operating Unit Code', 'Vendor Zolexora ID', 'Vendor Name', 'Vendor PAN',
  'Make', 'Model', 'Year', 'Fuel Type', 'Capacity', 'Odometer (KM)',
  'FASTag ID', 'GPS Device ID', 'Created At',
];

function escapeCsvField(val: string | number | undefined): string {
  const s = val !== undefined && val !== null ? String(val) : '';
  if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function downloadVehicleCSV(
  rows: Vehicle[],
  filename = 'vehicles_export.csv',
  unitMap?: Map<string, OperatingUnitOption>,
) {
  const lines = [EXPORT_HEADERS.join(',')];
  for (const v of rows) {
    let parentOuCode = v.operating_unit_code || v.operating_unit_name || '';
    let subOuCode = '';
    if (v.operating_unit_id && unitMap) {
      const assignedOu = unitMap.get(v.operating_unit_id);
      if (assignedOu?.parent_operating_unit_id) {
        const rootOuId = getRootOperatingUnitId(unitMap, assignedOu.id);
        const rootOu = unitMap.get(rootOuId);
        parentOuCode = rootOu?.code || rootOu?.name || parentOuCode;
        subOuCode = assignedOu.code || assignedOu.name || '';
      } else if (assignedOu) {
        parentOuCode = assignedOu.code || assignedOu.name || parentOuCode;
      }
    }
    lines.push([
      v.registration_number, v.vehicle_type, v.custom_vehicle_type, v.ownership_type, v.status,
      parentOuCode, subOuCode, v.vendor_zolexora_id || v.vendor_code, v.vendor_name, v.vendor_pan,
      v.make, v.model, v.year, v.fuel_type, v.payload_capacity_kg, v.odometer_km,
      v.fastag_id, v.gps_device_id,
      new Date(v.created_at).toLocaleDateString('en-IN'),
    ].map(escapeCsvField).join(','));
  }
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const EMPTY_FORM: VehicleCreate = {
  registration_number: '',
  vehicle_type: 'SEDAN',
  custom_vehicle_type: '',
  operating_unit_id: undefined,
  vendor_id: '',
  vendor_code: '',
  vendor_zolexora_id: '',
  ownership_type: 'ATTACHED',
  make: '',
  model: '',
  year: undefined,
  fuel_type: 'DIESEL',
  payload_capacity_kg: '',
  odometer_km: '0.00',
  fastag_id: '',
  gps_device_id: '',
};

export function VehiclesPage() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 300);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [formError, setFormError] = useState('');
  const [downloadTarget, setDownloadTarget] = useState<DownloadTarget | null>(null);

  // ── View modal (merged Details + Docs) ──────────────────────────────────────
  const [profileVehicle, setProfileVehicle] = useState<Vehicle | null>(null);
  const [profileTab, setProfileTab] = useState<'details' | 'docs'>('details');
  const [isEditingVehicle, setIsEditingVehicle] = useState(false);
  const [editFormData, setEditFormData] = useState<VehicleCreate & { status?: Vehicle['status'] }>(EMPTY_FORM);
  const [selectedCreateParentOuId, setSelectedCreateParentOuId] = useState('');
  const [selectedEditParentOuId, setSelectedEditParentOuId] = useState('');
  const [editError, setEditError] = useState('');

  const openProfile = (v: Vehicle) => {
    setProfileVehicle(v);
    setProfileTab('details');
    setIsEditingVehicle(false);
    setEditError('');
  };

  const { authMe, isCommander, hasPermission } = useAuth();
  const runtime = useApplicationRuntime();
  const serviceConfig = resolveServiceConfig(runtime, authMe?.workspace_type);

  const canViewAllUnits = isCommander || hasPermission('fleet', 'vehicles', 'view_all');
  const canCreateVehicle = isCommander || hasPermission('fleet', 'vehicles', 'create');
  const canEditVehicle = isCommander || hasPermission('fleet', 'vehicles', 'edit');
  const canRequestTransfer = isCommander || hasPermission('fleet', 'vehicles', 'transfer_request') || canEditVehicle;
  const canViewTransfers =
    canRequestTransfer ||
    hasPermission('fleet', 'vehicles', 'transfer_approve') ||
    hasPermission('fleet', 'vehicles', 'view') ||
    canViewAllUnits;

  const [activeTab, setActiveTab] = useState<'vehicles' | 'transfers'>('vehicles');
  const [unitViewFilter, setUnitViewFilter] = useState<'all' | 'mine'>('all');
  const [transferTargetVehicle, setTransferTargetVehicle] = useState<Vehicle | null>(null);
  const [transferParentOuId, setTransferParentOuId] = useState('');
  const [transferToOuId, setTransferToOuId] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [transferError, setTransferError] = useState('');

  const [formData, setFormData] = useState<VehicleCreate>(EMPTY_FORM);

  const { data: operatingUnits = [] } = useQuery({
    queryKey: ['operating-units'],
    queryFn: () => apiClient<OperatingUnitOption[]>('/api/v1/operations/operating-units'),
  });
  const operatingUnitMap = useMemo(() => buildOperatingUnitMap(operatingUnits), [operatingUnits]);
  const rootOperatingUnits = useMemo(
    () => getRootOperatingUnits(operatingUnits.filter((ou) => ou.status === 'ACTIVE')),
    [operatingUnits],
  );
  const ouLabels = useMemo(
    () => new Map(operatingUnits.map((ou) => [ou.id, formatOperatingUnitLabel(operatingUnitMap, ou.id)])),
    [operatingUnits, operatingUnitMap],
  );

  const startEdit = (v: Vehicle) => {
    setEditFormData({
      registration_number: v.registration_number,
      vehicle_type: v.vehicle_type,
      custom_vehicle_type: v.custom_vehicle_type || '',
      operating_unit_id: v.operating_unit_id || undefined,
      vendor_code: v.vendor_code || '',
      vendor_zolexora_id: v.vendor_zolexora_id || '',
      vendor_id: v.vendor_id,
      ownership_type: v.ownership_type,
      make: v.make || '',
      model: v.model || '',
      year: v.year,
      fuel_type: v.fuel_type,
      payload_capacity_kg: v.payload_capacity_kg || '',
      odometer_km: v.odometer_km,
      fastag_id: v.fastag_id || '',
      gps_device_id: v.gps_device_id || '',
      status: v.status,
    });
    setSelectedEditParentOuId(getRootOperatingUnitId(operatingUnitMap, v.operating_unit_id));
    setEditError('');
    setIsEditingVehicle(true);
  };

  // Bulk import / bulk edit state
  const [isBulkOpen, setIsBulkOpen] = useState(false);
  const [bulkMode, setBulkMode] = useState<'create' | 'edit'>('create');
  const [createMissingInBulkEdit, setCreateMissingInBulkEdit] = useState(false);
  const [bulkRows, setBulkRows] = useState<BulkRow[]>([]);
  const [bulkResult, setBulkResult] = useState<BulkResult | null>(null);
  const [bulkError, setBulkError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  // Real-time list of vendor profiles for Zolexora ID dropdown & bulk preview lookup
  const {
    data: vendors = [],
    isLoading: vendorsLoading,
    isError: vendorsError,
    error: vendorsQueryError,
    refetch: refetchVendors,
  } = useQuery({
    queryKey: ['vendors', 'dropdown'],
    queryFn: () => apiClient<Vendor[]>('/api/v1/vendors?limit=200'),
    enabled: isModalOpen || isBulkOpen || isEditingVehicle,
    refetchOnMount: 'always',
    staleTime: 0,
  });

  const vendorByCode = useMemo(() => {
    const map = new Map<string, Vendor>();
    vendors.forEach((v) => {
      if (v.vendor_code) map.set(v.vendor_code.toUpperCase(), v);
    });
    return map;
  }, [vendors]);

  const vendorByZolexoraId = useMemo(() => {
    const map = new Map<string, Vendor>();
    vendors.forEach((v) => {
      const publicId = v.zolexora_id?.trim();
      if (publicId) map.set(publicId.toUpperCase(), v);
    });
    return map;
  }, [vendors]);

  const resolveSelectedVendor = (publicId: string) => {
    const normalized = publicId.toUpperCase();
    return vendorByZolexoraId.get(normalized) || vendorByCode.get(normalized) || vendors.find((v) => v.id === publicId);
  };

  const selectedVendor = useMemo(
    () => formData.vendor_zolexora_id
      ? resolveSelectedVendor(formData.vendor_zolexora_id)
      : (formData.vendor_code ? vendorByCode.get(formData.vendor_code.toUpperCase()) : undefined),
    [formData.vendor_code, formData.vendor_zolexora_id, vendorByCode, vendorByZolexoraId]
  );

  const { data: vehicles, isLoading } = useQuery({
    queryKey: ['vehicles', debouncedSearch, canViewAllUnits],
    queryFn: () => {
      const params = new URLSearchParams({ limit: '1000' });
      if (debouncedSearch) params.set('search', debouncedSearch);
      if (canViewAllUnits) params.set('include_all_units', 'true');
      return apiClient<Vehicle[]>(`/api/v1/vehicles?${params.toString()}`);
    },
  });

  const { data: transferRequests = [], isLoading: transfersLoading } = useQuery({
    queryKey: ['vehicle-transfer-requests'],
    queryFn: () => fetchAllPages<VehicleTransferRequest>('/api/v1/vehicles/transfer-requests', 200, 100),
    enabled: canViewTransfers,
  });

  const pendingTransferByVehicleId = useMemo(() => {
    const map = new Map<string, VehicleTransferRequest>();
    transferRequests.forEach((tr) => {
      if (tr.status === 'PENDING') map.set(tr.vehicle_id, tr);
    });
    return map;
  }, [transferRequests]);

  const pendingTransferCount = useMemo(
    () => transferRequests.filter((tr) => tr.status === 'PENDING').length,
    [transferRequests],
  );

  const visibleVehicles = useMemo(() => {
    if (!vehicles) return [];
    if (canViewAllUnits && !isCommander && unitViewFilter === 'mine') {
      return vehicles.filter((v) => v.in_scope !== false);
    }
    return vehicles;
  }, [vehicles, canViewAllUnits, isCommander, unitViewFilter]);

  const openTransferModal = (v: Vehicle) => {
    const singleDefaultOuId = !isCommander && rootOperatingUnits.length === 1 ? rootOperatingUnits[0].id : '';
    setTransferTargetVehicle(v);
    setTransferParentOuId(singleDefaultOuId);
    setTransferToOuId(singleDefaultOuId);
    setTransferReason('');
    setTransferError('');
  };

  const createTransferMutation = useMutation({
    mutationFn: (payload: { vehicle_id: string; to_operating_unit_id: string; reason?: string }) =>
      apiClient<VehicleTransferRequest>('/api/v1/vehicles/transfer-requests', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vehicle-transfer-requests'] });
      setTransferTargetVehicle(null);
      setTransferError('');
      toast.success('Transfer request submitted');
    },
    onError: (err: any) => setTransferError(err.message || 'Failed to request vehicle transfer'),
  });

  const reviewTransferMutation = useMutation({
    mutationFn: ({ id, action, review_note }: { id: string; action: 'APPROVE' | 'REJECT'; review_note?: string }) =>
      apiClient<VehicleTransferRequest>(`/api/v1/vehicles/transfer-requests/${id}/review`, {
        method: 'POST',
        body: JSON.stringify({ action, ...(review_note ? { review_note } : {}) }),
      }),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['vehicle-transfer-requests'] });
      queryClient.invalidateQueries({ queryKey: ['vehicles'] });
      queryClient.invalidateQueries({ queryKey: ['vehicles-all'] });
      toast.success(updated.status === 'APPROVED' ? 'Vehicle transferred cleanly' : 'Transfer request rejected');
    },
    onError: (err: any) => toast.error(err.message || 'Failed to review transfer request'),
  });

  const cancelTransferMutation = useMutation({
    mutationFn: (id: string) =>
      apiClient<VehicleTransferRequest>(`/api/v1/vehicles/transfer-requests/${id}/cancel`, {
        method: 'POST',
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vehicle-transfer-requests'] });
      toast.success('Transfer request cancelled');
    },
    onError: (err: any) => toast.error(err.message || 'Failed to cancel transfer request'),
  });

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    setBulkResult(null);
    setBulkError('');
    setBulkRows([]);
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const { rows, unknownHeaders, hasUpdatableColumn } = parseVehicleCSV(ev.target?.result as string);
        if (rows.length === 0) { setBulkError('No data rows found in CSV.'); return; }
        if (rows.length > 5000) { setBulkError('Max 5000 rows per import.'); return; }
        if (unknownHeaders.length > 0 && !hasUpdatableColumn) {
          setBulkRows([]);
          setBulkError(`Unrecognized CSV column(s): ${unknownHeaders.join(', ')}. Use template headers such as Operating Unit Code and Sub Operating Unit Code.`);
          return;
        }
        if (unknownHeaders.length > 0) {
          setBulkError(`Note: ignored unrecognized column(s): ${unknownHeaders.join(', ')}`);
        }
        setBulkRows(rows);
      } catch {
        setBulkError('Failed to parse CSV. Ensure it matches the template format.');
      }
    };
    reader.readAsText(file);
  }

  const bulkMutation = useMutation({
    mutationFn: (vehiclesPayload: BulkRow[]) =>
      bulkMode === 'edit'
        ? apiClient<BulkResult>('/api/v1/vehicles/bulk-update', {
            method: 'POST',
            body: JSON.stringify({
              vehicles: vehiclesPayload,
              create_missing: createMissingInBulkEdit,
            }),
          })
        : apiClient<BulkResult>('/api/v1/vehicles/bulk', {
            method: 'POST',
            body: JSON.stringify({ vehicles: vehiclesPayload }),
          }),
    onSuccess: (res) => {
      setBulkResult(res);
      if (res.succeeded > 0) {
        setBulkError('');
        queryClient.invalidateQueries({ queryKey: ['vehicles'] });
        queryClient.invalidateQueries({ queryKey: ['vehicles-all'] });
      }
    },
    onError: (err: any) => setBulkError(err.message || (bulkMode === 'edit' ? 'Bulk edit failed' : 'Bulk import failed')),
  });

  function closeBulkModal() {
    setIsBulkOpen(false);
    setBulkMode('create');
    setCreateMissingInBulkEdit(false);
    setBulkRows([]);
    setBulkResult(null);
    setBulkError('');
    if (fileRef.current) fileRef.current.value = '';
  }

  const createMutation = useMutation({
    mutationFn: (data: VehicleCreate) =>
      apiClient<Vehicle>('/api/v1/vehicles', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vehicles'] });
      queryClient.invalidateQueries({ queryKey: ['vehicles-all'] });
      setIsModalOpen(false);
      setFormData(EMPTY_FORM);
      setSelectedCreateParentOuId('');
      setFormError('');
    },
    onError: (err: any) => {
      setFormError(err.message || 'Failed to create vehicle');
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<Omit<VehicleCreate, 'operating_unit_id'>> & { operating_unit_id?: string | null; status?: Vehicle['status'] } }) =>
      apiClient<Vehicle>(`/api/v1/vehicles/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['vehicles'] });
      queryClient.invalidateQueries({ queryKey: ['vehicles-all'] });
      setProfileVehicle(updated);
      setIsEditingVehicle(false);
      setSelectedEditParentOuId('');
      setEditError('');
    },
    onError: (err: any) => setEditError(err.message || 'Failed to update vehicle'),
  });

  const handleEditVehicleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileVehicle) return;
    if (editFormData.vehicle_type === 'OTHER' && !editFormData.custom_vehicle_type?.trim()) {
      setEditError('Please specify the custom vehicle type.');
      return;
    }
    const resolvedVendor = editFormData.vendor_zolexora_id
      ? resolveSelectedVendor(editFormData.vendor_zolexora_id)
      : (editFormData.vendor_code
        ? vendorByCode.get(editFormData.vendor_code.toUpperCase())
        : (editFormData.vendor_id ? vendors.find((v) => v.id === editFormData.vendor_id) : undefined));
    const targetVendorId = resolvedVendor?.id || editFormData.vendor_id;
    if (!targetVendorId) {
      setEditError('Select a vendor before saving this vehicle.');
      return;
    }
    updateMutation.mutate({
      id: profileVehicle.id,
      data: {
        vehicle_type: editFormData.vehicle_type,
        custom_vehicle_type: editFormData.vehicle_type === 'OTHER' ? editFormData.custom_vehicle_type?.trim() : undefined,
        operating_unit_id: editFormData.operating_unit_id || null,
        vendor_code: editFormData.vendor_code || undefined,
        vendor_zolexora_id: resolvedVendor?.zolexora_id || editFormData.vendor_zolexora_id || undefined,
        vendor_id: targetVendorId,
        ownership_type: editFormData.ownership_type || 'ATTACHED',
        make: editFormData.make || undefined,
        model: editFormData.model || undefined,
        year: editFormData.year ? Number(editFormData.year) : undefined,
        fuel_type: editFormData.fuel_type,
        payload_capacity_kg: editFormData.payload_capacity_kg || undefined,
        odometer_km: editFormData.odometer_km,
        fastag_id: editFormData.fastag_id || undefined,
        gps_device_id: editFormData.gps_device_id || undefined,
        status: editFormData.status,
      },
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.registration_number.trim()) {
      setFormError('Registration number is required.');
      return;
    }
    if (formData.vehicle_type === 'OTHER' && !formData.custom_vehicle_type?.trim()) {
      setFormError('Please specify the custom vehicle type.');
      return;
    }
    if (!selectedVendor?.id) {
      setFormError('Select a vendor before creating this vehicle.');
      return;
    }

    const cleanedPlate = formData.registration_number.toUpperCase().replace(/\s+/g, '');

    createMutation.mutate({
      ...formData,
      registration_number: cleanedPlate,
      custom_vehicle_type: formData.vehicle_type === 'OTHER' ? formData.custom_vehicle_type?.trim() : undefined,
      operating_unit_id: formData.operating_unit_id || undefined,
      vendor_id: selectedVendor!.id,
      vendor_code: formData.vendor_code || undefined,
      vendor_zolexora_id: selectedVendor?.zolexora_id || formData.vendor_zolexora_id || undefined,
      ownership_type: 'ATTACHED',
      year: formData.year ? Number(formData.year) : undefined,
      payload_capacity_kg: formData.payload_capacity_kg ? formData.payload_capacity_kg.toString() : undefined,
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Vehicle Compliance</h1>
          <p className="text-sm text-slate-400">Manage vehicle compliance documents, tracking devices, and fleet registrations.</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() =>
              visibleVehicles.length > 0 &&
              setDownloadTarget({
                title: 'All Vehicles',
                entityType: 'VEHICLE',
                onDownloadDetails: () => downloadVehicleCSV(visibleVehicles, 'vehicles_export.csv', operatingUnitMap),
                fallbackZipName: 'vehicle_all_docs.zip',
              })
            }
            disabled={visibleVehicles.length === 0}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-slate-700 transition disabled:opacity-40 disabled:cursor-not-allowed"
            title="Export vehicle details or compliance docs"
          >
            <Download className="h-4 w-4" />
            Export All
          </button>
          {(canCreateVehicle || canEditVehicle) && (
            <button
              onClick={() => setIsBulkOpen(true)}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-slate-700 transition"
            >
              <Upload className="h-4 w-4" />
              Bulk Import / Edit
            </button>
          )}
          {canCreateVehicle && (
            <button
              onClick={() => {
                const singleDefaultOuId = !isCommander && rootOperatingUnits.length === 1 ? rootOperatingUnits[0].id : '';
                setFormData({ ...EMPTY_FORM, operating_unit_id: singleDefaultOuId || undefined });
                setSelectedCreateParentOuId(singleDefaultOuId);
                setFormError('');
                setIsModalOpen(true);
                void refetchVendors();
              }}
              className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-navy-800/30 hover:bg-navy-600 transition"
            >
              <Plus className="h-4 w-4" />
              Add Vehicle
            </button>
          )}
        </div>
      </div>

      {canViewTransfers && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-xl border border-slate-800 bg-slate-900/60 p-1">
            <button
              type="button"
              onClick={() => setActiveTab('vehicles')}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                activeTab === 'vehicles' ? 'bg-navy-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Fleet Vehicles ({visibleVehicles.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('transfers')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                activeTab === 'transfers' ? 'bg-navy-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <ArrowRightLeft className="h-3.5 w-3.5" />
              Transfer Requests
              {pendingTransferCount > 0 && (
                <span className="rounded-full bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                  {pendingTransferCount}
                </span>
              )}
            </button>
          </div>
          {activeTab === 'vehicles' && canViewAllUnits && !isCommander && (
            <div className="inline-flex rounded-xl border border-slate-800 bg-slate-900/60 p-1 text-xs">
              <button
                type="button"
                onClick={() => setUnitViewFilter('all')}
                className={`rounded-lg px-3 py-1 font-medium transition ${
                  unitViewFilter === 'all' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                All Units
              </button>
              <button
                type="button"
                onClick={() => setUnitViewFilter('mine')}
                className={`rounded-lg px-3 py-1 font-medium transition ${
                  unitViewFilter === 'mine' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                My Unit Only
              </button>
            </div>
          )}
        </div>
      )}

      {activeTab === 'vehicles' ? (
      <>
      <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2 max-w-md">
        <Search className="h-4 w-4 text-slate-500" />
        <input
          type="text"
          placeholder="Search by registration number..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none w-full"
        />
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/40">
        <table className="w-full text-left text-sm text-slate-300">
          <thead className="bg-slate-800/80 text-xs uppercase text-slate-400">
            <tr>
              <th className="px-5 py-4 font-semibold">Registration</th>
              <th className="px-5 py-4 font-semibold">Type &amp; Unit</th>
              <th className="px-5 py-4 font-semibold">Specs</th>
              <th className="px-5 py-4 font-semibold">Telematics</th>
              <th className="px-5 py-4 font-semibold">Odometer</th>
              <th className="px-5 py-4 font-semibold">Status</th>
              <th className="px-5 py-4 font-semibold">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {isLoading ? (
              <tr>
                <td colSpan={7} className="px-5 py-8 text-center text-xs text-slate-500">
                  Loading vehicles...
                </td>
              </tr>
            ) : visibleVehicles.length > 0 ? (
              visibleVehicles.map((v) => {
                const pendingTransfer = pendingTransferByVehicleId.get(v.id);
                const inScope = v.in_scope !== false;
                return (
                <tr key={v.id} className="hover:bg-slate-800/30 transition">
                  <td className="px-5 py-4">
                    <div className="font-mono font-bold text-white text-base">{v.registration_number}</div>
                    <div className="text-xs text-slate-400">{v.make || ''} {v.model || ''} {v.year ? `(${v.year})` : ''}</div>
                  </td>
                  <td className="px-5 py-4 text-xs">
                    <div className="font-medium text-slate-200">
                      {v.custom_vehicle_type || v.vehicle_type.replace(/_/g, ' ')}
                    </div>
                    {v.operating_unit_id ? (
                      <div className="text-[11px] text-cyan-300/90 mt-0.5 flex flex-wrap items-center gap-1.5">
                        <span>
                          {v.operating_unit_label || ouLabels.get(v.operating_unit_id) || `${v.operating_unit_name || 'Operating Unit'}${v.operating_unit_code ? ` (${v.operating_unit_code})` : ''}`}
                        </span>
                        {!inScope && (
                          <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                            Other Unit
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="text-[11px] text-slate-500 mt-0.5">Unassigned Unit</div>
                    )}
                    {(v.vendor_code || v.vendor_name) ? (
                      <div className="text-silver-300 text-[11px] font-mono mt-0.5">
                        {[v.vendor_code, v.vendor_name].filter(Boolean).join(' · ')}
                      </div>
                    ) : (
                      <div className="text-rose-300 text-[11px] mt-0.5">Vendor assignment missing</div>
                    )}
                  </td>
                  <td className="px-5 py-4 text-xs">
                    <div>{v.payload_capacity_kg ? `${v.payload_capacity_kg}` : 'Standard'}</div>
                    <div className="text-slate-500">{v.fuel_type}</div>
                  </td>
                  <td className="px-5 py-4 text-xs font-mono">
                    <div className="flex items-center gap-1 text-slate-300">
                      <Navigation className="h-3 w-3 text-navy-300" />
                      {v.gps_device_id || 'No GPS'}
                    </div>
                    <div className="text-[11px] text-slate-500">{v.fastag_id ? `FASTag: ${v.fastag_id.slice(-6)}` : ''}</div>
                  </td>
                  <td className="px-5 py-4 font-mono text-xs text-slate-300">
                    {Number(v.odometer_km).toLocaleString('en-IN')} KM
                  </td>
                  <td className="px-5 py-4">
                    <span
                      className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        v.status === 'AVAILABLE'
                          ? 'bg-silver-900/60 text-silver-300 border border-silver-700/30'
                          : v.status === 'ON_DUTY'
                          ? 'bg-silver-900/30 text-silver-500 border border-silver-700/20'
                          : 'bg-red-500/10 text-red-400 border border-red-500/20'
                      }`}
                    >
                      {v.status}
                    </span>
                  </td>
                  <td className="px-5 py-4">
                    <RowActionsMenu
                      align="left"
                      items={[
                        {
                          key: 'view',
                          label: 'View Details & Compliance',
                          icon: <Eye className="h-3.5 w-3.5 text-silver-300" />,
                          onClick: () => openProfile(v),
                        },
                        {
                          key: 'download',
                          label: 'Download Details / Docs',
                          icon: <Download className="h-3.5 w-3.5" />,
                          hidden: !inScope,
                          onClick: () =>
                            setDownloadTarget({
                              title: v.registration_number,
                              entityType: 'VEHICLE',
                              entityId: v.id,
                              onDownloadDetails: () => downloadVehicleCSV([v], `vehicle_${v.registration_number}.csv`, operatingUnitMap),
                              fallbackZipName: `${v.registration_number}_docs.zip`,
                            }),
                        },
                        {
                          key: 'transfer-pending',
                          label: 'View Pending Transfer',
                          icon: <ArrowRightLeft className="h-3.5 w-3.5" />,
                          tone: 'amber',
                          hidden: !(canRequestTransfer && (!inScope || isCommander) && Boolean(pendingTransfer)),
                          onClick: () => setActiveTab('transfers'),
                        },
                        {
                          key: 'transfer-request',
                          label: 'Request Transfer',
                          icon: <ArrowRightLeft className="h-3.5 w-3.5" />,
                          tone: 'cyan',
                          hidden: !(canRequestTransfer && (!inScope || isCommander) && !pendingTransfer),
                          onClick: () => openTransferModal(v),
                        },
                      ]}
                    />
                  </td>
                </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={7} className="px-5 py-12 text-center">
                  <div className="flex flex-col items-center justify-center text-center">
                    <Truck className="h-8 w-8 text-slate-600 mb-2" />
                    <p className="text-sm font-semibold text-slate-300">No vehicles registered</p>
                    <p className="text-xs text-slate-500 mt-0.5">Click 'Add Vehicle' to register public transport or commercial vehicles.</p>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      </>
      ) : (
      <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/40">
        <table className="w-full text-left text-sm text-slate-300">
          <thead className="bg-slate-800/80 text-xs uppercase text-slate-400">
            <tr>
              <th className="px-5 py-4 font-semibold">Vehicle</th>
              <th className="px-5 py-4 font-semibold">Current Unit → Target Unit</th>
              <th className="px-5 py-4 font-semibold">Requested By</th>
              <th className="px-5 py-4 font-semibold">Reason / Review</th>
              <th className="px-5 py-4 font-semibold">Status</th>
              <th className="px-5 py-4 font-semibold text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {transfersLoading ? (
              <tr>
                <td colSpan={6} className="px-5 py-8 text-center text-xs text-slate-500">
                  Loading transfer requests...
                </td>
              </tr>
            ) : transferRequests.length > 0 ? (
              transferRequests.map((tr) => (
                <tr key={tr.id} className="hover:bg-slate-800/30 transition">
                  <td className="px-5 py-4">
                    <div className="font-mono font-bold text-white">{tr.vehicle_registration || tr.vehicle_id.slice(0, 8)}</div>
                    {tr.vehicle_type && <div className="text-[11px] text-slate-400">{tr.vehicle_type.replace(/_/g, ' ')}</div>}
                  </td>
                  <td className="px-5 py-4 text-xs">
                    <span className="text-slate-400">
                      {tr.from_operating_unit_label || (tr.from_operating_unit_name ? `${tr.from_operating_unit_name} (${tr.from_operating_unit_code || ''})` : 'Unassigned')}
                    </span>
                    <span className="mx-2 text-slate-500">→</span>
                    <span className="font-semibold text-cyan-300">
                      {tr.to_operating_unit_label || `${tr.to_operating_unit_name || 'Unit'}${tr.to_operating_unit_code ? ` (${tr.to_operating_unit_code})` : ''}`}
                    </span>
                  </td>
                  <td className="px-5 py-4 text-xs">
                    <div className="text-slate-200">{tr.requested_by_name || 'Member'}</div>
                    <div className="text-[11px] text-slate-500">{new Date(tr.created_at).toLocaleString('en-IN')}</div>
                  </td>
                  <td className="px-5 py-4 text-xs text-slate-300 max-w-xs">
                    <div>{tr.reason || <span className="text-slate-500 italic">No reason noted</span>}</div>
                    {tr.reviewed_by_name && (
                      <div className="text-[11px] text-slate-500 mt-1">
                        Reviewed by {tr.reviewed_by_name}
                        {tr.review_note ? ` · ${tr.review_note}` : ''}
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-4">
                    <span
                      className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold border ${
                        tr.status === 'PENDING'
                          ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                          : tr.status === 'APPROVED'
                          ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                          : tr.status === 'REJECTED'
                          ? 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                          : 'bg-slate-800 text-slate-400 border-slate-700'
                      }`}
                    >
                      {tr.status}
                    </span>
                  </td>
                  <td className="px-5 py-4 text-right">
                    <RowActionsMenu
                      items={[
                        {
                          key: 'approve',
                          label: 'Approve Transfer',
                          icon: <Check className="h-3.5 w-3.5" />,
                          tone: 'emerald',
                          hidden: !tr.can_approve,
                          disabled: reviewTransferMutation.isPending,
                          onClick: () => reviewTransferMutation.mutate({ id: tr.id, action: 'APPROVE' }),
                        },
                        {
                          key: 'reject',
                          label: 'Reject Transfer',
                          icon: <X className="h-3.5 w-3.5" />,
                          tone: 'rose',
                          hidden: !tr.can_approve,
                          disabled: reviewTransferMutation.isPending,
                          onClick: () => reviewTransferMutation.mutate({ id: tr.id, action: 'REJECT' }),
                        },
                        {
                          key: 'cancel',
                          label: 'Cancel Request',
                          icon: <X className="h-3.5 w-3.5" />,
                          hidden: !tr.can_cancel,
                          disabled: cancelTransferMutation.isPending,
                          onClick: () => cancelTransferMutation.mutate(tr.id),
                        },
                      ]}
                      fallback={<span className="text-xs text-slate-500">—</span>}
                    />
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={6} className="px-5 py-12 text-center">
                  <div className="flex flex-col items-center justify-center text-center">
                    <ArrowRightLeft className="h-8 w-8 text-slate-600 mb-2" />
                    <p className="text-sm font-semibold text-slate-300">No transfer requests</p>
                    <p className="text-xs text-slate-500 mt-0.5">Supervisors can request transfers from the Fleet Vehicles tab.</p>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      )}

      {/* Bulk Import Modal */}
      <FormModal
        isOpen={isBulkOpen}
        onClose={closeBulkModal}
        locked={bulkMutation.isPending}
        size="compact"
        title={
          <span className="inline-flex items-center gap-2">
            <Upload className="h-5 w-5 text-navy-400" />
            {bulkMode === 'edit' ? 'Bulk Edit Existing Vehicles' : 'Bulk Import Vehicles'}
          </span>
        }
        footer={
          !bulkResult ? (
            <>
              <button
                type="button"
                onClick={closeBulkModal}
                className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={bulkRows.length === 0 || bulkMutation.isPending}
                onClick={() => {
                  if (bulkMode === 'create') {
                    const missingIdx = bulkRows.findIndex(
                      (row) => !row.vendor_zolexora_id?.trim() && !row.vendor_code?.trim(),
                    );
                    if (missingIdx >= 0) {
                      const reg = bulkRows[missingIdx]?.registration_number || `row ${missingIdx + 1}`;
                      setBulkError(`Row ${missingIdx + 1} (${reg}): Vendor Zolexora ID is required for new vehicles.`);
                      return;
                    }
                  }
                  bulkMutation.mutate(bulkRows);
                }}
                className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition"
              >
                {bulkMutation.isPending
                  ? bulkMode === 'edit'
                    ? 'Updating...'
                    : 'Importing...'
                  : bulkMode === 'edit'
                    ? `Update ${bulkRows.length || ''} Vehicles`
                    : `Import ${bulkRows.length || ''} Vehicles`}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={closeBulkModal}
              className="rounded-xl bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-500 transition"
            >
              Done
            </button>
          )
        }
      >

            {!bulkResult ? (
              <div className="space-y-4 text-sm">
                <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800 bg-slate-950 p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setBulkMode('create');
                      setBulkError('');
                    }}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      bulkMode === 'create' ? 'bg-navy-600 text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Import New Vehicles
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBulkMode('edit');
                      setBulkError('');
                    }}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      bulkMode === 'edit' ? 'bg-navy-600 text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Bulk Edit Existing
                  </button>
                </div>

                <div className="rounded-lg border border-slate-700 bg-slate-800/50 p-3 text-xs text-slate-400 space-y-1">
                  {bulkMode === 'edit' ? (
                    <>
                      <p>Matches existing vehicles by <span className="font-mono text-white">Registration Number</span> (up to <span className="text-white font-semibold">5000 rows</span>). Only non-blank cells in your CSV are updated.</p>
                      <p>Supports <span className="font-mono text-slate-200">Operating Unit Code</span>, <span className="font-mono text-slate-200">Sub Operating Unit Code</span>, <span className="font-mono text-slate-200">Status</span>, <span className="font-mono text-slate-200">Ownership</span>, and exported CSV files directly.</p>
                    </>
                  ) : (
                    <>
                      <p>Upload a CSV file aligned with single vehicle entry (up to <span className="text-white font-semibold">5000 vehicles</span>).</p>
                      <p>Public Transport types (default <span className="font-mono text-slate-200">SEDAN</span>): SEDAN, HATCHBACK, SUV, TEMPO_TRAVELLER, MINI_BUS, BUS, AUTO_RICKSHAW, EV_CAB — or enter any custom type name.</p>
                    </>
                  )}
                  <p><span className="font-mono text-slate-200">Vendor Zolexora ID</span>: required for new vehicles; blank keeps the current vendor when editing. Example: <span className="font-mono text-slate-300">{vendors[0]?.zolexora_id || vendors[0]?.vendor_code || 'user@zolexora.com'}</span>.</p>
                </div>

                {bulkMode === 'edit' && (
                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={createMissingInBulkEdit}
                      onChange={(e) => setCreateMissingInBulkEdit(e.target.checked)}
                      className="rounded border-slate-600 bg-slate-900 text-navy-500 focus:ring-0"
                    />
                    Create new vehicle if Registration Number does not exist yet
                  </label>
                )}

                <button
                  type="button"
                  onClick={() =>
                    downloadCSVTemplate(
                      vendors[0]?.zolexora_id || vendors[0]?.vendor_code,
                      rootOperatingUnits[0]?.code,
                    )
                  }
                  className="inline-flex items-center gap-2 text-xs text-navy-400 hover:text-navy-300 underline underline-offset-2"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download CSV Template
                </button>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Select CSV File</label>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleFileChange}
                    className="w-full text-xs text-slate-400 file:mr-3 file:rounded file:border-0 file:bg-slate-700 file:px-3 file:py-1 file:text-xs file:text-slate-200 file:cursor-pointer hover:file:bg-slate-600"
                  />
                </div>

                {bulkError && (
                  <p className="flex items-center gap-1 text-xs text-red-400">
                    <AlertCircle className="h-3.5 w-3.5" /> {bulkError}
                  </p>
                )}

                {bulkRows.length > 0 && (
                  <div>
                    <p className="text-xs text-slate-400 mb-2">
                      Preview — <span className="text-white font-semibold">{bulkRows.length} row{bulkRows.length !== 1 ? 's' : ''}</span> detected
                      {bulkRows.length > 5 ? ` (showing first 5)` : ''}
                    </p>
                    <div className="overflow-x-auto rounded border border-slate-700">
                      <table className="w-full text-xs text-slate-300">
                        <thead className="bg-slate-800 text-slate-400">
                          <tr>
                            <th className="px-3 py-2 text-left font-medium">Registration</th>
                            <th className="px-3 py-2 text-left font-medium">Vehicle Type</th>
                            <th className="px-3 py-2 text-left font-medium">Unit / Sub-Unit</th>
                            <th className="px-3 py-2 text-left font-medium">Vendor Zolexora ID (Name / PAN)</th>
                            <th className="px-3 py-2 text-left font-medium">Make / Model</th>
                            <th className="px-3 py-2 text-left font-medium">Fuel</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800">
                          {bulkRows.slice(0, 5).map((row, i) => {
                            const publicVendorId = (row.vendor_zolexora_id || row.vendor_code)?.toUpperCase();
                            const matchedVendor = publicVendorId
                              ? (vendorByZolexoraId.get(publicVendorId) || vendorByCode.get(publicVendorId))
                              : undefined;
                            return (
                              <tr key={i}>
                                <td className="px-3 py-2 font-mono">{row.registration_number || '—'}</td>
                                <td className="px-3 py-2 font-mono">{row.vehicle_type || (bulkMode === 'edit' ? '—' : 'SEDAN')}</td>
                                <td className="px-3 py-2 font-mono">
                                  {[row.operating_unit_code, row.sub_operating_unit_code].filter(Boolean).join(' / ') || '—'}
                                </td>
                                <td className="px-3 py-2">
                                  {publicVendorId ? (
                                    matchedVendor ? (
                                      <div>
                                        <span className="font-mono text-white">{publicVendorId}</span>
                                        <div className="text-[10px] text-silver-400">
                                          {matchedVendor.name} · {matchedVendor.zolexora_id || matchedVendor.vendor_code || '—'} · PAN: {matchedVendor.pan || '—'}
                                        </div>
                                      </div>
                                    ) : (
                                      <span className="font-mono text-red-400">{publicVendorId} (not found)</span>
                                    )
                                  ) : bulkMode === 'edit' ? (
                                    <span className="text-slate-400">
                                      {createMissingInBulkEdit ? 'Vendor required if new' : 'Keep current vendor'}
                                    </span>
                                  ) : (
                                    <span className="text-rose-300">Vendor required</span>
                                  )}
                                </td>
                                <td className="px-3 py-2">{[row.make, row.model, row.year].filter(Boolean).join(' ') || '—'}</td>
                                <td className="px-3 py-2 font-mono">{row.fuel_type || 'DIESEL'}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4 text-sm">
                <div className="flex items-center gap-3">
                  <CheckCircle2 className="h-6 w-6 text-green-400 shrink-0" />
                  <div>
                    <p className="font-semibold text-white">Import Complete</p>
                    <p className="text-xs text-slate-400">
                      <span className="text-green-400 font-bold">{bulkResult.succeeded} succeeded</span>
                      {bulkResult.failed > 0 && <span>, <span className="text-red-400 font-bold">{bulkResult.failed} failed</span></span>}
                    </p>
                  </div>
                </div>
                {bulkResult.errors.length > 0 && (
                  <div className="overflow-x-auto rounded border border-slate-700">
                    <table className="w-full text-xs text-slate-300">
                      <thead className="bg-slate-800 text-slate-400">
                        <tr>
                          <th className="px-3 py-2 text-left">Row</th>
                          <th className="px-3 py-2 text-left">Registration</th>
                          <th className="px-3 py-2 text-left">Error</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800">
                        {bulkResult.errors.map((e, i) => (
                          <tr key={i}>
                            <td className="px-3 py-2 font-mono">{e.row}</td>
                            <td className="px-3 py-2 font-mono">{e.registration_number || '—'}</td>
                            <td className="px-3 py-2 text-red-400">{e.error}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
      </FormModal>

      {/* ── Merged Vehicle Profile & Compliance Modal ─────────────────────── */}
      {profileVehicle && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl space-y-4 my-8">
            {/* Header */}
            <div className="flex items-start justify-between border-b border-slate-800 pb-4">
              <div>
                <div className="flex items-center gap-2.5">
                  <h2 className="text-lg font-bold text-white font-mono">{profileVehicle.registration_number}</h2>
                  <span
                    className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      profileVehicle.status === 'AVAILABLE'
                        ? 'bg-silver-900/60 text-silver-300 border border-silver-700/30'
                        : profileVehicle.status === 'ON_DUTY'
                        ? 'bg-silver-900/30 text-silver-500 border border-silver-700/20'
                        : 'bg-red-500/10 text-red-400 border border-red-500/20'
                    }`}
                  >
                    {profileVehicle.status}
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-400">
                  {profileVehicle.custom_vehicle_type || profileVehicle.vehicle_type.replace(/_/g, ' ')}
                  {profileVehicle.make && ` · ${profileVehicle.make} ${profileVehicle.model || ''} ${profileVehicle.year ? `(${profileVehicle.year})` : ''}`}
                </div>
              </div>
              <button onClick={() => setProfileVehicle(null)} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Tabs */}
            <div className="flex items-center gap-2 border-b border-slate-800 pb-2">
              <button
                type="button"
                onClick={() => setProfileTab('details')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  profileTab === 'details' ? 'bg-navy-600 text-white' : 'text-slate-400 hover:text-white hover:bg-slate-800'
                }`}
              >
                Vehicle Details
              </button>
              {profileVehicle.in_scope !== false && (
                <button
                  type="button"
                  onClick={() => { setProfileTab('docs'); setIsEditingVehicle(false); }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    profileTab === 'docs' ? 'bg-navy-600 text-white' : 'text-slate-400 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Compliance Docs
                </button>
              )}
            </div>

            {profileTab === 'details' ? (
              isEditingVehicle ? (
                <form onSubmit={handleEditVehicleSubmit} className="space-y-4 text-sm">
                  {/* Vehicle Type + Vendor */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-300">Vehicle Type</label>
                      <SearchableSelect
                        value={editFormData.vehicle_type}
                        onChange={(e) => setEditFormData({ ...editFormData, vehicle_type: e.target.value as VehicleBodyType })}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                      >
                        {serviceConfig.passenger && (
                          <optgroup label="Public Transport Vehicles">
                            {PUBLIC_TRANSPORT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                          </optgroup>
                        )}
                        {serviceConfig.cargo && (
                          <optgroup label="Commercial / Cargo">
                            {CARGO_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                          </optgroup>
                        )}
                        <option value="OTHER">Other (Add Custom Type)</option>
                      </SearchableSelect>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-300">Vendor Zolexora ID *</label>
                      <SearchableSelect
                        value={editFormData.vendor_zolexora_id || editFormData.vendor_code || editFormData.vendor_id || ''}
                        onChange={(e) => {
                          const vendor = resolveSelectedVendor(e.target.value);
                          setEditFormData({
                            ...editFormData,
                            vendor_code: vendor?.vendor_code || '',
                            vendor_zolexora_id: vendor?.zolexora_id || e.target.value || '',
                            vendor_id: vendor?.id || '',
                          });
                        }}
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                      >
                        <option value="" disabled>Choose a vendor…</option>
                        {vendors.map((v) => (
                          <option key={v.id} value={v.zolexora_id || v.vendor_code || v.id}>{v.zolexora_id || v.vendor_code ? `${v.zolexora_id || v.vendor_code} — ${v.name}` : v.name}</option>
                        ))}
                        {!vendorsLoading && !vendorsError && vendors.length === 0 && (
                          <option value="" disabled>No Fleet vendor profiles found</option>
                        )}
                      </SearchableSelect>
                      <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
                        {vendorsLoading ? (
                          <span className="text-slate-500">Loading vendor profiles…</span>
                        ) : vendorsError ? (
                          <span className="text-rose-300">
                            {vendorsQueryError instanceof Error ? vendorsQueryError.message : 'Unable to load vendors.'}
                          </span>
                        ) : vendors.length === 0 ? (
                          <span className="text-amber-300">No linked Fleet profile. Open Compliance → Vendors and select Create Fleet profile.</span>
                        ) : (
                          <span className="text-slate-500">{vendors.length} vendor profile{vendors.length === 1 ? '' : 's'} available</span>
                        )}
                        {vendorsError && (
                          <button type="button" onClick={() => void refetchVendors()} className="font-semibold text-cyan-300 hover:text-cyan-200">
                            Retry
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  {editFormData.vehicle_type === 'OTHER' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-300">Custom Vehicle Type *</label>
                      <input
                        type="text"
                        required
                        value={editFormData.custom_vehicle_type || ''}
                        onChange={(e) => setEditFormData({ ...editFormData, custom_vehicle_type: e.target.value })}
                        placeholder="e.g. Sleeper Coach, Electric Van"
                        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                      />
                    </div>
                  )}
                  <OperatingUnitSelectFields
                    layout="grid"
                    operatingUnits={operatingUnits}
                    selectedParentOuId={selectedEditParentOuId}
                    operatingUnitId={editFormData.operating_unit_id || ''}
                    onParentChange={setSelectedEditParentOuId}
                    onOperatingUnitChange={(nextOuId) =>
                      setEditFormData((prev) => ({ ...prev, operating_unit_id: nextOuId || undefined }))
                    }
                    required={!isCommander && rootOperatingUnits.length > 0}
                    selectClassName="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                    labelClassName="block text-xs font-medium text-slate-300"
                  />
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-300">Make</label>
                      <input type="text" value={editFormData.make} onChange={(e) => setEditFormData({ ...editFormData, make: e.target.value })} placeholder="Maruti Suzuki" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-300">Model</label>
                      <input type="text" value={editFormData.model} onChange={(e) => setEditFormData({ ...editFormData, model: e.target.value })} placeholder="Dzire Tour S" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-300">Year</label>
                      <input type="number" min={1970} max={2050} value={editFormData.year || ''} onChange={(e) => setEditFormData({ ...editFormData, year: e.target.value ? Number(e.target.value) : undefined })} placeholder="2023" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none" />
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-300">Fuel Type</label>
                      <SearchableSelect value={editFormData.fuel_type} onChange={(e) => setEditFormData({ ...editFormData, fuel_type: e.target.value as any })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none">
                        <option value="DIESEL">Diesel</option>
                        <option value="CNG">CNG</option>
                        <option value="ELECTRIC">Electric</option>
                        <option value="PETROL">Petrol</option>
                      </SearchableSelect>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-300">Capacity (Seats / KG)</label>
                      <input type="number" value={editFormData.payload_capacity_kg} onChange={(e) => setEditFormData({ ...editFormData, payload_capacity_kg: e.target.value })} placeholder="4" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-300">Odometer (KM)</label>
                      <input type="number" value={editFormData.odometer_km} onChange={(e) => setEditFormData({ ...editFormData, odometer_km: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-300">FASTag ID</label>
                      <input type="text" value={editFormData.fastag_id} onChange={(e) => setEditFormData({ ...editFormData, fastag_id: e.target.value.toUpperCase() })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono text-xs focus:border-navy-500 focus:outline-none" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-300">GPS Device IMEI / ID</label>
                      <input type="text" value={editFormData.gps_device_id} onChange={(e) => setEditFormData({ ...editFormData, gps_device_id: e.target.value.toUpperCase() })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono text-xs focus:border-navy-500 focus:outline-none" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300">Status</label>
                    <SearchableSelect value={editFormData.status || profileVehicle.status} onChange={(e) => setEditFormData({ ...editFormData, status: e.target.value as Vehicle['status'] })} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none">
                      <option value="AVAILABLE">AVAILABLE</option>
                      <option value="ON_DUTY">ON_DUTY</option>
                      <option value="MAINTENANCE">MAINTENANCE</option>
                      <option value="DECOMMISSIONED">DECOMMISSIONED</option>
                    </SearchableSelect>
                  </div>
                  {editError && (
                    <p className="flex items-center gap-1 text-xs text-red-400">
                      <AlertCircle className="h-3.5 w-3.5" /> {editError}
                    </p>
                  )}
                  <div className="flex justify-end gap-3 pt-3 border-t border-slate-800">
                    <button type="button" onClick={() => { setIsEditingVehicle(false); setEditError(''); }} className="rounded-lg px-4 py-2 text-sm text-slate-400 hover:text-white">Cancel</button>
                    <button type="submit" disabled={updateMutation.isPending} className="inline-flex items-center gap-2 rounded-lg bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-600 disabled:opacity-50 transition">
                      {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                    {/* Left card: Vehicle Info */}
                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Vehicle Info</h3>
                      <div>
                        <div className="text-[11px] text-slate-500">Type</div>
                        <div className="text-white">{profileVehicle.custom_vehicle_type || profileVehicle.vehicle_type.replace(/_/g, ' ')}</div>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <div className="text-[11px] text-slate-500">Make</div>
                          <div className="text-white">{profileVehicle.make || '—'}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500">Model</div>
                          <div className="text-white">{profileVehicle.model || '—'}</div>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <div className="text-[11px] text-slate-500">Year</div>
                          <div className="text-white">{profileVehicle.year || '—'}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500">Fuel</div>
                          <div className="text-white">{profileVehicle.fuel_type}</div>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <div className="text-[11px] text-slate-500">Capacity</div>
                          <div className="text-white font-mono">{profileVehicle.payload_capacity_kg || '—'}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500">Odometer</div>
                          <div className="text-white font-mono">{Number(profileVehicle.odometer_km).toLocaleString('en-IN')} KM</div>
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Ownership</div>
                        <div className="text-white">{profileVehicle.ownership_type}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Operating Unit</div>
                        <div className="text-white">
                          {profileVehicle.operating_unit_id
                            ? profileVehicle.operating_unit_label ||
                              ouLabels.get(profileVehicle.operating_unit_id) ||
                              `${profileVehicle.operating_unit_name || 'Operating Unit'}${profileVehicle.operating_unit_code ? ` (${profileVehicle.operating_unit_code})` : ''}`
                            : 'Unassigned'}
                        </div>
                      </div>
                    </div>

                    {/* Right card: Vendor & Telematics */}
                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Vendor & Telematics</h3>
                      {(profileVehicle.vendor_zolexora_id || profileVehicle.vendor_code) ? (
                        <div className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-2.5 flex items-center gap-3">
                          <Building2 className="h-4 w-4 text-silver-300 shrink-0" />
                          <div>
                            <div className="text-[10px] text-slate-500 font-mono">{profileVehicle.vendor_zolexora_id || profileVehicle.vendor_code}</div>
                            <div className="font-semibold text-white text-sm">{profileVehicle.vendor_name || '—'}</div>
                            <div className="text-[11px] text-slate-400">PAN: {profileVehicle.vendor_pan || 'Not provided'}</div>
                          </div>
                        </div>
                      ) : (
                        <div className="text-xs text-rose-300">Vendor assignment missing</div>
                      )}
                      <div>
                        <div className="text-[11px] text-slate-500">GPS Device ID</div>
                        <div className="text-white font-mono flex items-center gap-1.5">
                          <Navigation className="h-3 w-3 text-navy-300" />
                          {profileVehicle.gps_device_id || 'Not fitted'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">FASTag ID</div>
                        <div className="text-white font-mono">{profileVehicle.fastag_id || '—'}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Added On</div>
                        <div className="text-xs text-slate-300">{new Date(profileVehicle.created_at).toLocaleDateString('en-IN')}</div>
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-end gap-3 pt-3 border-t border-slate-800">
                    {profileVehicle.in_scope !== false && (
                      <button
                        type="button"
                        onClick={() =>
                          setDownloadTarget({
                            title: profileVehicle.registration_number,
                            entityType: 'VEHICLE',
                            entityId: profileVehicle.id,
                            onDownloadDetails: () =>
                              downloadVehicleCSV([profileVehicle], `vehicle_${profileVehicle.registration_number}.csv`, operatingUnitMap),
                            fallbackZipName: `${profileVehicle.registration_number}_docs.zip`,
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700 transition"
                        title="Download details or compliance docs"
                      >
                        <Download className="h-4 w-4 text-silver-300" />
                        Download
                      </button>
                    )}
                    {canEditVehicle && profileVehicle.in_scope !== false && (
                      <button
                        type="button"
                        onClick={() => startEdit(profileVehicle)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700 transition"
                      >
                        <Pencil className="h-4 w-4 text-silver-300" />
                        Edit Details
                      </button>
                    )}
                    {canRequestTransfer && (profileVehicle.in_scope === false || isCommander) && !pendingTransferByVehicleId.has(profileVehicle.id) && (
                      <button
                        type="button"
                        onClick={() => {
                          const v = profileVehicle;
                          setProfileVehicle(null);
                          openTransferModal(v);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-4 py-2 text-sm font-medium text-cyan-200 hover:bg-cyan-500/20 transition"
                      >
                        <ArrowRightLeft className="h-4 w-4" />
                        Request Transfer
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setProfileVehicle(null)}
                      className="rounded-lg bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-600 transition"
                    >
                      Close
                    </button>
                  </div>
                </>
              )
            ) : (
              <div className="space-y-4">
                <div className="dark">
                  <EntityComplianceManager entityType="VEHICLE" entityId={profileVehicle.id} />
                </div>
                <div className="flex justify-end pt-3 border-t border-slate-800">
                  <button type="button" onClick={() => setProfileVehicle(null)} className="rounded-lg bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-600 transition">
                    Close
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Single Vehicle Modal */}
      <FormModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        size="compact"
        title="Register Vehicle"
        error={formError}
        onSubmit={handleSubmit}
        bodyClassName="space-y-4 text-sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={createMutation.isPending}
              className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition"
            >
              {createMutation.isPending ? 'Registering...' : 'Register Vehicle'}
            </button>
          </>
        }
      >
              <div>
                <label className="block text-xs font-medium text-slate-300">Registration Number (Number Plate) *</label>
                <input
                  type="text"
                  required
                  value={formData.registration_number}
                  onChange={(e) => setFormData({ ...formData, registration_number: e.target.value.toUpperCase().replace(/\s+/g, '') })}
                  placeholder="e.g. MH12AB1234"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono font-bold text-sm tracking-wider focus:border-navy-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300">Vehicle Type</label>
                  <SearchableSelect
                    value={formData.vehicle_type}
                    onChange={(e) => setFormData({ ...formData, vehicle_type: e.target.value as VehicleBodyType })}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                  >
                    {serviceConfig.passenger && (
                      <optgroup label="Public Transport Vehicles">
                        {PUBLIC_TRANSPORT_TYPES.map((t) => (
                          <option key={t.value} value={t.value}>{t.label}</option>
                        ))}
                      </optgroup>
                    )}
                    {serviceConfig.cargo && (
                      <optgroup label="Commercial / Cargo">
                        {CARGO_TYPES.map((t) => (
                          <option key={t.value} value={t.value}>{t.label}</option>
                        ))}
                      </optgroup>
                    )}
                    <option value="OTHER">Other (Add Custom Type)</option>
                  </SearchableSelect>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300">Vendor Zolexora ID *</label>
                  <SearchableSelect
                    value={formData.vendor_zolexora_id || formData.vendor_code || formData.vendor_id || ''}
                    onChange={(e) => {
                      const vendor = resolveSelectedVendor(e.target.value);
                      setFormData({
                        ...formData,
                        vendor_code: vendor?.vendor_code || '',
                        vendor_zolexora_id: vendor?.zolexora_id || e.target.value || '',
                        vendor_id: vendor?.id || '',
                      });
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                  >
                    <option value="" disabled>Choose a vendor…</option>
                    {vendors.map((v) => (
                      <option key={v.id} value={v.zolexora_id || v.vendor_code || v.id}>
                        {v.zolexora_id || v.vendor_code ? `${v.zolexora_id || v.vendor_code} — ${v.name}` : v.name}
                      </option>
                    ))}
                    {!vendorsLoading && !vendorsError && vendors.length === 0 && (
                      <option value="" disabled>No Fleet vendor profiles found</option>
                    )}
                  </SearchableSelect>
                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
                    {vendorsLoading ? (
                      <span className="text-slate-500">Loading vendor profiles…</span>
                    ) : vendorsError ? (
                      <span className="text-rose-300">
                        {vendorsQueryError instanceof Error ? vendorsQueryError.message : 'Unable to load vendors.'}
                      </span>
                    ) : vendors.length === 0 ? (
                      <span className="text-amber-300">No linked Fleet profile. Open Compliance → Vendors and select Create Fleet profile.</span>
                    ) : (
                      <span className="text-slate-500">{vendors.length} vendor profile{vendors.length === 1 ? '' : 's'} available</span>
                    )}
                    {vendorsError && (
                      <button type="button" onClick={() => void refetchVendors()} className="font-semibold text-cyan-300 hover:text-cyan-200">
                        Retry
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {formData.vehicle_type === 'OTHER' && (
                <div>
                  <label className="block text-xs font-medium text-slate-300">Custom Vehicle Type *</label>
                  <input
                    type="text"
                    required
                    value={formData.custom_vehicle_type || ''}
                    onChange={(e) => setFormData({ ...formData, custom_vehicle_type: e.target.value })}
                    placeholder="e.g. Sleeper Coach, Electric Van, Shuttle"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                  />
                </div>
              )}

              <OperatingUnitSelectFields
                layout="grid"
                operatingUnits={operatingUnits}
                selectedParentOuId={selectedCreateParentOuId}
                operatingUnitId={formData.operating_unit_id || ''}
                onParentChange={setSelectedCreateParentOuId}
                onOperatingUnitChange={(nextOuId) =>
                  setFormData((prev) => ({ ...prev, operating_unit_id: nextOuId || undefined }))
                }
                required={!isCommander && rootOperatingUnits.length > 0}
                selectClassName="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                labelClassName="block text-xs font-medium text-slate-300"
              />

              {selectedVendor && (
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2">
                    <Building2 className="h-4 w-4 text-silver-300 shrink-0" />
                    <div>
                      <div className="text-slate-400 text-[10px]">Selected Vendor</div>
                      <div className="font-semibold text-white">{selectedVendor.name}</div>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-slate-400 text-[10px]">PAN</div>
                    <div className="font-mono text-silver-300">{selectedVendor.pan || 'Not provided'}</div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300">Make</label>
                  <input
                    type="text"
                    value={formData.make}
                    onChange={(e) => setFormData({ ...formData, make: e.target.value })}
                    placeholder="Maruti Suzuki"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300">Model</label>
                  <input
                    type="text"
                    value={formData.model}
                    onChange={(e) => setFormData({ ...formData, model: e.target.value })}
                    placeholder="Dzire Tour S"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300">Year</label>
                  <input
                    type="number"
                    min={1970}
                    max={2050}
                    value={formData.year || ''}
                    onChange={(e) => setFormData({ ...formData, year: e.target.value ? Number(e.target.value) : undefined })}
                    placeholder="2023"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300">Fuel Type</label>
                  <SearchableSelect
                    value={formData.fuel_type}
                    onChange={(e) => setFormData({ ...formData, fuel_type: e.target.value as any })}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                  >
                    <option value="DIESEL">Diesel</option>
                    <option value="CNG">CNG</option>
                    <option value="ELECTRIC">Electric</option>
                    <option value="PETROL">Petrol</option>
                  </SearchableSelect>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300">Capacity (Seats / KG)</label>
                  <input
                    type="number"
                    value={formData.payload_capacity_kg}
                    onChange={(e) => setFormData({ ...formData, payload_capacity_kg: e.target.value })}
                    placeholder="4"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300">Odometer (KM)</label>
                  <input
                    type="number"
                    value={formData.odometer_km}
                    onChange={(e) => setFormData({ ...formData, odometer_km: e.target.value })}
                    placeholder="0"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300">FASTag ID / Barcode</label>
                  <input
                    type="text"
                    value={formData.fastag_id}
                    onChange={(e) => setFormData({ ...formData, fastag_id: e.target.value.toUpperCase() })}
                    placeholder="34161FA123456"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono text-xs focus:border-navy-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300">GPS Device IMEI / ID</label>
                  <input
                    type="text"
                    value={formData.gps_device_id}
                    onChange={(e) => setFormData({ ...formData, gps_device_id: e.target.value.toUpperCase() })}
                    placeholder="GPS-TRACK-9988"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono text-xs focus:border-navy-500 focus:outline-none"
                  />
                </div>
              </div>
      </FormModal>

      <DownloadChoiceModal target={downloadTarget} onClose={() => setDownloadTarget(null)} />

      {/* Request Vehicle Unit Transfer Modal */}
      {transferTargetVehicle && (
        <FormModal
          isOpen
          onClose={() => !createTransferMutation.isPending && setTransferTargetVehicle(null)}
          locked={createTransferMutation.isPending}
          size="compact"
          title="Request Vehicle Unit Transfer"
          subtitle={
            <>
              Request moving <span className="font-mono font-semibold text-white">{transferTargetVehicle.registration_number}</span>
              {transferTargetVehicle.operating_unit_label || transferTargetVehicle.operating_unit_name
                ? ` from ${transferTargetVehicle.operating_unit_label || transferTargetVehicle.operating_unit_name}`
                : ' from Unassigned'}
            </>
          }
          error={transferError}
          onSubmit={(e) => {
            e.preventDefault();
            if (!transferToOuId) {
              setTransferError('Select a target Operating Unit.');
              return;
            }
            createTransferMutation.mutate({
              vehicle_id: transferTargetVehicle.id,
              to_operating_unit_id: transferToOuId,
              reason: transferReason.trim() || undefined,
            });
          }}
          footer={
            <>
              <button
                type="button"
                disabled={createTransferMutation.isPending}
                onClick={() => setTransferTargetVehicle(null)}
                className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-40 transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={createTransferMutation.isPending || !transferToOuId}
                className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition"
              >
                <ArrowRightLeft className="h-4 w-4" />
                {createTransferMutation.isPending ? 'Submitting...' : 'Submit Transfer Request'}
              </button>
            </>
          }
        >
          <OperatingUnitSelectFields
            layout="grid"
            operatingUnits={operatingUnits}
            selectedParentOuId={transferParentOuId}
            operatingUnitId={transferToOuId}
            onParentChange={setTransferParentOuId}
            onOperatingUnitChange={(nextOuId) => setTransferToOuId(nextOuId)}
            required
            selectClassName="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
            labelClassName="block text-xs font-medium text-slate-300"
          />
          <div>
            <label className="block text-xs font-medium text-slate-300">Reason / Notes</label>
            <textarea
              rows={3}
              value={transferReason}
              onChange={(e) => setTransferReason(e.target.value)}
              placeholder="e.g. Shifted to Unit A for AI ETS morning roster..."
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-navy-500 focus:outline-none"
            />
          </div>
        </FormModal>
      )}

      <CsvImportProgressOverlay
        active={isBulkOpen && bulkMutation.isPending}
        title={`${bulkMode === 'edit' ? 'Updating' : 'Importing'} ${bulkRows.length} vehicle${bulkRows.length === 1 ? '' : 's'}`}
        subtitle={`${bulkRows.length} CSV row(s)`}
        stages={[
          'Validating vehicle registrations and body types...',
          'Resolving operating units and vendors...',
          bulkMode === 'edit' ? 'Applying bulk vehicle updates to database...' : 'Saving vehicles to database...',
        ]}
      />
    </div>
  );
}
