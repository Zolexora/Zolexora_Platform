import React, { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Download,
  Link2,
  Pencil,
  Plus,
  Search,
  Trash2,
  Truck,
  Unlink,
  Upload,
  User,
} from 'lucide-react';
import { apiClient } from '../../lib/api';
import { CsvImportProgressOverlay } from '../../components/CsvImportProgressOverlay';
import { FormModal } from '../../components/FormModal';
import type { Driver, Vehicle, VehicleDriverAssignment } from '../../types';
import { SearchableSelect } from '../../components/SearchableSelect';

type TabMode = 'active' | 'all';
type ModalMode = 'create' | 'edit' | 'end';

interface BulkPairingItem {
  vehicle_registration?: string;
  driver_zolexora_id?: string;
  driver_phone?: string;
  driver_code?: string;
  driver_email?: string;
  driver_identifier?: string;
  assigned_at?: string;
  unassigned_at?: string;
  notes?: string;
}

interface BulkPairingError {
  row: number;
  vehicle_registration?: string | null;
  driver?: string | null;
  error: string;
}

interface BulkPairingResult {
  total: number;
  succeeded: number;
  failed: number;
  errors: BulkPairingError[];
}

const PAIRING_TEMPLATE_HEADERS = [
  'vehicle_registration',
  'driver_zolexora_id',
  'driver_phone',
  'assigned_at',
  'unassigned_at',
  'notes',
];

const PAIRING_HEADER_ALIASES: Record<string, keyof BulkPairingItem> = {
  vehicle_registration: 'vehicle_registration',
  'vehicle registration': 'vehicle_registration',
  registration_number: 'vehicle_registration',
  'registration number': 'vehicle_registration',
  registration: 'vehicle_registration',
  vehicle_no: 'vehicle_registration',
  'vehicle no': 'vehicle_registration',
  vehicle: 'vehicle_registration',
  driver_zolexora_id: 'driver_zolexora_id',
  'driver zolexora id': 'driver_zolexora_id',
  zolexora_id: 'driver_zolexora_id',
  'zolexora id': 'driver_zolexora_id',
  driver_phone: 'driver_phone',
  'driver phone': 'driver_phone',
  phone: 'driver_phone',
  mobile: 'driver_phone',
  'driver mobile': 'driver_phone',
  driver_code: 'driver_code',
  'driver code': 'driver_code',
  driver_email: 'driver_email',
  'driver email': 'driver_email',
  email: 'driver_email',
  driver: 'driver_identifier',
  driver_identifier: 'driver_identifier',
  'driver identifier': 'driver_identifier',
  assigned_at: 'assigned_at',
  'assigned at': 'assigned_at',
  start_time: 'assigned_at',
  'start time': 'assigned_at',
  unassigned_at: 'unassigned_at',
  'unassigned at': 'unassigned_at',
  end_time: 'unassigned_at',
  'end time': 'unassigned_at',
  notes: 'notes',
  note: 'notes',
  remarks: 'notes',
  remark: 'notes',
};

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

function escapeCsvCell(val?: string | null): string {
  const s = val ?? '';
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function parseAssignmentCsv(text: string): { rows: BulkPairingItem[]; error?: string } {
  const cleaned = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = cleaned.split('\n').filter((l) => l.trim() !== '');
  if (lines.length < 2) {
    return { rows: [], error: 'CSV must have a header row and at least one data row.' };
  }
  const cols = splitCsvLine(lines[0]).map((c) => {
    const norm = c.toLowerCase().trim();
    return PAIRING_HEADER_ALIASES[norm] ?? norm;
  });
  if (!cols.includes('vehicle_registration')) {
    return { rows: [], error: 'CSV must include a vehicle_registration (or Registration) column.' };
  }
  const hasDriverCol = cols.some((c) =>
    ['driver_zolexora_id', 'driver_phone', 'driver_code', 'driver_email', 'driver_identifier'].includes(
      String(c),
    ),
  );
  if (!hasDriverCol) {
    return {
      rows: [],
      error: 'CSV must include at least one driver column (driver_zolexora_id, driver_phone, driver_code, driver_email, or driver).',
    };
  }

  const rows: BulkPairingItem[] = [];
  for (const line of lines.slice(1)) {
    const vals = splitCsvLine(line);
    const item: BulkPairingItem = {};
    cols.forEach((col, i) => {
      const v = vals[i]?.trim();
      if (v) {
        (item as Record<string, string>)[String(col)] = v;
      }
    });
    if (Object.keys(item).length > 0) rows.push(item);
  }
  return { rows };
}

function normReg(val?: string): string {
  return (val || '').replace(/[\s-]+/g, '').toUpperCase();
}

function digitsOnly(val?: string): string {
  return (val || '').replace(/\D+/g, '');
}

function downloadPairingTemplate(sampleVehicle?: Vehicle, sampleDriver?: Driver) {
  const reg = sampleVehicle?.registration_number || 'KA01AB1234';
  const zid = sampleDriver?.zolexora_id || 'drv-001';
  const phone = sampleDriver?.phone || '+919900001111';
  const sampleRows = [
    `${reg},${zid},${phone},,,Morning shift`,
    `DL01CD5678,,+919811223344,2026-12-12 09:00,,Permanent allocation`,
  ];
  const content = [PAIRING_TEMPLATE_HEADERS.join(','), ...sampleRows].join('\n');
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'driver_vehicle_pairing_template.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

function exportAssignmentsCsv(rows: VehicleDriverAssignment[]) {
  const headers = [
    'Vehicle Registration',
    'Vehicle Type',
    'Driver Name',
    'Driver Zolexora ID',
    'Driver Phone',
    'Assigned At',
    'Unassigned At',
    'Status',
    'Notes',
  ];
  const lines = [
    headers.join(','),
    ...rows.map((r) =>
      [
        r.vehicle_registration || r.vehicle_id,
        r.vehicle_type || '',
        r.driver_name || r.driver_id,
        r.driver_zolexora_id || '',
        r.driver_phone || '',
        r.assigned_at,
        r.unassigned_at || '',
        r.is_active ? 'Active' : 'Ended',
        r.notes || '',
      ]
        .map(escapeCsvCell)
        .join(','),
    ),
  ];
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'driver_vehicle_pairings_export.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

function toLocalDatetimeInput(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toUtcIso(localValue: string): string | undefined {
  if (!localValue.trim()) return undefined;
  const d = new Date(localValue);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toISOString();
}

function formatDisplayDateTime(iso?: string | null): string {
  if (!iso) return 'Active';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function VehicleDriverAssignmentsPage() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<TabMode>('active');
  const [search, setSearch] = useState('');
  const [modalMode, setModalMode] = useState<ModalMode>('create');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedRow, setSelectedRow] = useState<VehicleDriverAssignment | null>(null);
  const [formError, setFormError] = useState('');

  // Bulk CSV pairing state
  const bulkFileRef = useRef<HTMLInputElement | null>(null);
  const [isBulkOpen, setIsBulkOpen] = useState(false);
  const [bulkRows, setBulkRows] = useState<BulkPairingItem[]>([]);
  const [bulkParseError, setBulkParseError] = useState('');
  const [bulkResult, setBulkResult] = useState<BulkPairingResult | null>(null);

  const [formData, setFormData] = useState({
    vehicle_id: '',
    driver_id: '',
    assigned_at: '',
    unassigned_at: '',
    notes: '',
  });

  const { data: assignments = [], isLoading } = useQuery({
    queryKey: ['vehicle-driver-assignments'],
    queryFn: () =>
      apiClient<VehicleDriverAssignment[]>(
        '/api/v1/operations/vehicle-driver-assignments?limit=500',
      ),
  });

  const { data: vehicles = [] } = useQuery({
    queryKey: ['vehicles-all'],
    queryFn: () => apiClient<Vehicle[]>('/api/v1/vehicles?limit=200'),
  });

  const { data: drivers = [] } = useQuery({
    queryKey: ['drivers-all'],
    queryFn: () => apiClient<Driver[]>('/api/v1/drivers?limit=200'),
  });

  const activeByVehicle = useMemo(() => {
    const map = new Map<string, VehicleDriverAssignment>();
    for (const a of assignments) {
      if (a.is_active) map.set(a.vehicle_id, a);
    }
    return map;
  }, [assignments]);

  const activeByDriver = useMemo(() => {
    const map = new Map<string, VehicleDriverAssignment>();
    for (const a of assignments) {
      if (a.is_active) map.set(a.driver_id, a);
    }
    return map;
  }, [assignments]);

  const vehicleByReg = useMemo(() => {
    const map = new Map<string, Vehicle>();
    for (const v of vehicles) {
      const norm = normReg(v.registration_number);
      if (norm) map.set(norm, v);
    }
    return map;
  }, [vehicles]);

  const driverLookups = useMemo(() => {
    const byZid = new Map<string, Driver>();
    const byCode = new Map<string, Driver>();
    const byEmail = new Map<string, Driver>();
    const byPhone = new Map<string, Driver>();
    const byPhoneLast10 = new Map<string, Driver[]>();
    for (const d of drivers) {
      if (d.zolexora_id) byZid.set(d.zolexora_id.trim().toLowerCase(), d);
      if (d.driver_code) byCode.set(d.driver_code.trim().toLowerCase(), d);
      if (d.email) byEmail.set(d.email.trim().toLowerCase(), d);
      if (d.phone) {
        const cleaned = d.phone.replace(/[\s()-]+/g, '');
        const digits = digitsOnly(cleaned);
        byPhone.set(cleaned, d);
        if (digits) byPhone.set(digits, d);
        if (digits.length >= 10) {
          const last10 = digits.slice(-10);
          byPhoneLast10.set(last10, [...(byPhoneLast10.get(last10) || []), d]);
        }
      }
    }
    return { byZid, byCode, byEmail, byPhone, byPhoneLast10 };
  }, [drivers]);

  const matchBulkDriver = (item: BulkPairingItem): Driver | undefined => {
    const { byZid, byCode, byEmail, byPhone, byPhoneLast10 } = driverLookups;
    const matchPhone = (raw?: string) => {
      if (!raw?.trim()) return undefined;
      const cleaned = raw.trim().replace(/[\s()-]+/g, '');
      const exact = byPhone.get(cleaned) || byPhone.get(digitsOnly(cleaned));
      if (exact) return exact;
      const d = digitsOnly(cleaned);
      if (d.length >= 10) {
        const list = byPhoneLast10.get(d.slice(-10)) || [];
        if (list.length === 1) return list[0];
      }
      return undefined;
    };
    if (item.driver_zolexora_id) {
      const m = byZid.get(item.driver_zolexora_id.trim().toLowerCase());
      if (m) return m;
    }
    if (item.driver_code) {
      const m = byCode.get(item.driver_code.trim().toLowerCase());
      if (m) return m;
    }
    if (item.driver_email) {
      const m = byEmail.get(item.driver_email.trim().toLowerCase());
      if (m) return m;
    }
    const ph = matchPhone(item.driver_phone);
    if (ph) return ph;
    if (item.driver_identifier) {
      const low = item.driver_identifier.trim().toLowerCase();
      return byZid.get(low) || byCode.get(low) || byEmail.get(low) || matchPhone(item.driver_identifier);
    }
    return undefined;
  };

  const getBulkRowValidationError = (item: BulkPairingItem): string | null => {
    if (!item.vehicle_registration?.trim()) return 'Missing vehicle_registration';
    const hasDriver = Boolean(
      item.driver_zolexora_id ||
        item.driver_phone ||
        item.driver_code ||
        item.driver_email ||
        item.driver_identifier,
    );
    if (!hasDriver) return 'Missing driver identifier';
    return null;
  };

  const validBulkCount = useMemo(
    () => bulkRows.filter((r) => !getBulkRowValidationError(r)).length,
    [bulkRows],
  );

  const resetModal = () => {
    setIsModalOpen(false);
    setSelectedRow(null);
    setFormError('');
  };

  const openCreateModal = () => {
    setModalMode('create');
    setSelectedRow(null);
    setFormData({
      vehicle_id: '',
      driver_id: '',
      assigned_at: toLocalDatetimeInput(),
      unassigned_at: '',
      notes: '',
    });
    setFormError('');
    setIsModalOpen(true);
  };

  const openEditModal = (row: VehicleDriverAssignment) => {
    setModalMode('edit');
    setSelectedRow(row);
    setFormData({
      vehicle_id: row.vehicle_id,
      driver_id: row.driver_id,
      assigned_at: toLocalDatetimeInput(row.assigned_at),
      unassigned_at: row.unassigned_at ? toLocalDatetimeInput(row.unassigned_at) : '',
      notes: row.notes || '',
    });
    setFormError('');
    setIsModalOpen(true);
  };

  const openEndModal = (row: VehicleDriverAssignment) => {
    setModalMode('end');
    setSelectedRow(row);
    setFormData({
      vehicle_id: row.vehicle_id,
      driver_id: row.driver_id,
      assigned_at: toLocalDatetimeInput(row.assigned_at),
      unassigned_at: toLocalDatetimeInput(),
      notes: row.notes || '',
    });
    setFormError('');
    setIsModalOpen(true);
  };

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['vehicle-driver-assignments'] });
    queryClient.invalidateQueries({ queryKey: ['vehicle-driver-assignments-active'] });
    queryClient.invalidateQueries({ queryKey: ['duties'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
  };

  const createMutation = useMutation({
    mutationFn: (payload: {
      vehicle_id: string;
      driver_id: string;
      assigned_at?: string;
      unassigned_at?: string;
      notes?: string;
    }) =>
      apiClient<VehicleDriverAssignment>('/api/v1/operations/vehicle-driver-assignments', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      invalidateAll();
      resetModal();
    },
    onError: (err: any) => setFormError(err.message || 'Failed to assign vehicle and driver'),
  });

  const updateMutation = useMutation({
    mutationFn: ({
      id,
      payload,
    }: {
      id: string;
      payload: {
        vehicle_id: string;
        driver_id: string;
        assigned_at?: string;
        unassigned_at: string | null;
        notes: string | null;
      };
    }) =>
      apiClient<VehicleDriverAssignment>(`/api/v1/operations/vehicle-driver-assignments/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      invalidateAll();
      resetModal();
    },
    onError: (err: any) => setFormError(err.message || 'Failed to update assignment'),
  });

  const endMutation = useMutation({
    mutationFn: ({
      id,
      payload,
    }: {
      id: string;
      payload: { unassigned_at?: string; notes?: string };
    }) =>
      apiClient<VehicleDriverAssignment>(
        `/api/v1/operations/vehicle-driver-assignments/${id}/end`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      ),
    onSuccess: () => {
      invalidateAll();
      resetModal();
    },
    onError: (err: any) => setFormError(err.message || 'Failed to end assignment'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      apiClient<void>(`/api/v1/operations/vehicle-driver-assignments/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: invalidateAll,
  });

  const bulkMutation = useMutation({
    mutationFn: (items: BulkPairingItem[]) =>
      apiClient<BulkPairingResult>('/api/v1/operations/vehicle-driver-assignments/bulk', {
        method: 'POST',
        body: JSON.stringify({ assignments: items }),
      }),
    onSuccess: (res) => {
      setBulkResult(res);
      if (res.succeeded > 0) invalidateAll();
    },
    onError: (err: any) => {
      setBulkParseError(err?.message || 'Bulk driver pairing failed');
    },
  });

  const closeBulkModal = () => {
    setIsBulkOpen(false);
    setBulkRows([]);
    setBulkParseError('');
    setBulkResult(null);
    if (bulkFileRef.current) bulkFileRef.current.value = '';
  };

  const handleBulkFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setBulkParseError('');
    setBulkResult(null);
    setBulkRows([]);
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const { rows, error } = parseAssignmentCsv(String(ev.target?.result || ''));
      if (error) {
        setBulkParseError(error);
        return;
      }
      if (rows.length === 0) {
        setBulkParseError('No data rows found in CSV.');
        return;
      }
      if (rows.length > 5000) {
        setBulkParseError('Max 5,000 pairing rows per CSV import.');
        return;
      }
      setBulkRows(rows);
    };
    reader.readAsText(file);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (modalMode === 'end' && selectedRow) {
      endMutation.mutate({
        id: selectedRow.id,
        payload: {
          unassigned_at: toUtcIso(formData.unassigned_at),
          notes: formData.notes.trim() || undefined,
        },
      });
      return;
    }

    if (!formData.vehicle_id || !formData.driver_id) {
      setFormError('Both Vehicle and Driver are required');
      return;
    }

    const assignedIso = toUtcIso(formData.assigned_at);
    const unassignedIso = toUtcIso(formData.unassigned_at);

    if (modalMode === 'edit' && selectedRow) {
      updateMutation.mutate({
        id: selectedRow.id,
        payload: {
          vehicle_id: formData.vehicle_id,
          driver_id: formData.driver_id,
          assigned_at: assignedIso,
          unassigned_at: unassignedIso ?? null,
          notes: formData.notes.trim() || null,
        },
      });
      return;
    }

    createMutation.mutate({
      vehicle_id: formData.vehicle_id,
      driver_id: formData.driver_id,
      assigned_at: assignedIso,
      unassigned_at: unassignedIso,
      notes: formData.notes.trim() || undefined,
    });
  };

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return assignments.filter((row) => {
      if (tab === 'active' && !row.is_active) return false;
      if (!q) return true;
      return (
        (row.vehicle_registration || '').toLowerCase().includes(q) ||
        (row.driver_name || '').toLowerCase().includes(q) ||
        (row.driver_phone || '').toLowerCase().includes(q) ||
        (row.driver_zolexora_id || '').toLowerCase().includes(q) ||
        (row.notes || '').toLowerCase().includes(q)
      );
    });
  }, [assignments, tab, search]);

  const existingVehicleConflict =
    modalMode === 'create' && formData.vehicle_id
      ? activeByVehicle.get(formData.vehicle_id)
      : undefined;
  const existingDriverConflict =
    modalMode === 'create' && formData.driver_id
      ? activeByDriver.get(formData.driver_id)
      : undefined;

  const isPending = createMutation.isPending || updateMutation.isPending || endMutation.isPending;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <Link2 className="h-6 w-6 text-silver-400" />
            Driver-Vehicle Pairing
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Assign drivers to vehicles with automatic, editable timestamps. Paired drivers auto-fill when assigning vehicles to duties.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => exportAssignmentsCsv(visibleRows)}
            disabled={visibleRows.length === 0}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900/70 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-800 disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => setIsBulkOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900/70 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-800"
          >
            <Upload className="h-4 w-4" />
            Bulk Pair (CSV)
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-2 rounded-lg bg-navy-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-navy-500"
          >
            <Plus className="h-4 w-4" />
            Assign Vehicle &amp; Driver
          </button>
        </div>
      </div>

      {/* Tabs & Search */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="inline-flex rounded-xl border border-slate-800 bg-slate-900/60 p-1">
          <button
            type="button"
            onClick={() => setTab('active')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
              tab === 'active' ? 'bg-navy-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            Active Pairings ({assignments.filter((a) => a.is_active).length})
          </button>
          <button
            type="button"
            onClick={() => setTab('all')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
              tab === 'all' ? 'bg-navy-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            All History ({assignments.length})
          </button>
        </div>

        <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-1.5 sm:w-80">
          <Search className="h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search vehicle, driver, or notes..."
            className="flex-1 bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/40">
        {isLoading ? (
          <div className="py-12 text-center text-sm text-slate-400">Loading pairings...</div>
        ) : visibleRows.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">
            No {tab === 'active' ? 'active ' : ''}vehicle-driver pairings found. Click &ldquo;Assign Vehicle &amp; Driver&rdquo; to link one.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-800 text-sm">
              <thead className="bg-slate-900/80 text-xs uppercase text-slate-400">
                <tr>
                  <th className="px-4 py-3 text-left font-semibold">Vehicle</th>
                  <th className="px-4 py-3 text-left font-semibold">Driver</th>
                  <th className="px-4 py-3 text-left font-semibold">Assigned At</th>
                  <th className="px-4 py-3 text-left font-semibold">Unassigned At</th>
                  <th className="px-4 py-3 text-left font-semibold">Notes</th>
                  <th className="px-4 py-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {visibleRows.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-800/30 transition">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <Truck className="h-4 w-4 text-amber-400 shrink-0" />
                        <div>
                          <div className="font-semibold text-white">
                            {row.vehicle_registration || row.vehicle_id}
                          </div>
                          {row.vehicle_type && (
                            <div className="text-xs text-slate-400">{row.vehicle_type}</div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <User className="h-4 w-4 text-cyan-400 shrink-0" />
                        <div>
                          <div className="font-medium text-white">
                            {row.driver_name || row.driver_id}
                          </div>
                          <div className="text-xs text-slate-400">
                            {[row.driver_zolexora_id, row.driver_phone].filter(Boolean).join(' · ') || '—'}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-200 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5">
                        <Clock className="h-3.5 w-3.5 text-slate-400" />
                        {formatDisplayDateTime(row.assigned_at)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs whitespace-nowrap">
                      {row.is_active ? (
                        <span className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                          Active Now
                        </span>
                      ) : (
                        <span className="text-slate-400">
                          {formatDisplayDateTime(row.unassigned_at)}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-400 max-w-xs truncate">
                      {row.notes || '—'}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditModal(row)}
                          title="Edit assignment & timestamps"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800"
                        >
                          <Pencil className="h-3 w-3" />
                          Edit
                        </button>
                        {row.is_active && (
                          <button
                            type="button"
                            onClick={() => openEndModal(row)}
                            title="End assignment"
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-200 hover:bg-amber-500/20"
                          >
                            <Unlink className="h-3 w-3" />
                            Unassign
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (window.confirm('Delete this pairing record?')) {
                              deleteMutation.mutate(row.id);
                            }
                          }}
                          title="Delete record"
                          className="inline-flex items-center rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <FormModal
        isOpen={isModalOpen}
        onClose={resetModal}
        size="compact"
        title={
          modalMode === 'edit'
            ? 'Edit Vehicle-Driver Pairing'
            : modalMode === 'end'
            ? 'End Vehicle-Driver Pairing'
            : 'Assign Vehicle to Driver'
        }
        subtitle={
          modalMode === 'end'
            ? `${selectedRow?.vehicle_registration || ''} ↔ ${selectedRow?.driver_name || ''}`
            : 'Timestamps default to now automatically and can be edited anytime.'
        }
        error={formError}
        onSubmit={handleSubmit}
        footer={
          <>
            <button
              type="button"
              onClick={resetModal}
              className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isPending}
              className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-navy-500 disabled:opacity-50"
            >
              {isPending
                ? 'Saving...'
                : modalMode === 'edit'
                ? 'Save Changes'
                : modalMode === 'end'
                ? 'Confirm Unassign'
                : 'Assign Pairing'}
            </button>
          </>
        }
      >
        {modalMode !== 'end' && (
          <>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Vehicle *</label>
              <SearchableSelect
                required
                aria-label="Vehicle"
                value={formData.vehicle_id}
                onChange={(e) => setFormData({ ...formData, vehicle_id: e.target.value })}
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
              >
                <option value="">Select vehicle...</option>
                {vehicles.map((v) => {
                  const paired = activeByVehicle.get(v.id);
                  return (
                    <option key={v.id} value={v.id}>
                      {v.registration_number} — {v.vehicle_type}
                      {paired ? ` (Currently: ${paired.driver_name})` : ''}
                    </option>
                  );
                })}
              </SearchableSelect>
              {existingVehicleConflict && (
                <p className="mt-1 text-[11px] text-amber-300">
                  Currently paired with {existingVehicleConflict.driver_name}. Assigning a new driver will auto-close the previous pairing at your Assigned At timestamp.
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Driver *</label>
              <SearchableSelect
                required
                aria-label="Driver"
                value={formData.driver_id}
                onChange={(e) => setFormData({ ...formData, driver_id: e.target.value })}
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
              >
                <option value="">Select driver...</option>
                {drivers.map((d) => {
                  const paired = activeByDriver.get(d.id);
                  return (
                    <option key={d.id} value={d.id}>
                      {d.full_name} ({d.phone})
                      {paired ? ` (Currently: ${paired.vehicle_registration})` : ''}
                    </option>
                  );
                })}
              </SearchableSelect>
              {existingDriverConflict && (
                <p className="mt-1 text-[11px] text-amber-300">
                  Driver is currently paired with {existingDriverConflict.vehicle_registration}. Previous pairing will auto-close at Assigned At timestamp.
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">
                Assigned At (Auto Timestamp, Editable) *
              </label>
              <input
                type="datetime-local"
                required
                value={formData.assigned_at}
                onChange={(e) => setFormData({ ...formData, assigned_at: e.target.value })}
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
              />
            </div>
          </>
        )}

        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="block text-xs font-medium text-slate-400">
              Unassigned At {modalMode === 'end' ? '*' : '(Optional — leave blank if active)'}
            </label>
            {modalMode !== 'end' && formData.unassigned_at && (
              <button
                type="button"
                onClick={() => setFormData({ ...formData, unassigned_at: '' })}
                className="text-[11px] text-cyan-400 hover:underline"
              >
                Clear (Keep Active)
              </button>
            )}
          </div>
          <input
            type="datetime-local"
            required={modalMode === 'end'}
            value={formData.unassigned_at}
            onChange={(e) => setFormData({ ...formData, unassigned_at: e.target.value })}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">Notes (Optional)</label>
          <input
            type="text"
            value={formData.notes}
            onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
            placeholder="e.g. Day shift handover, permanent allocation..."
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
          />
        </div>
      </FormModal>

      <FormModal
        isOpen={isBulkOpen}
        onClose={closeBulkModal}
        locked={bulkMutation.isPending}
        size="wide"
        title="Bulk Driver-Vehicle Pairing (CSV)"
        subtitle="Upload a CSV to pair drivers to vehicles in bulk. Blank Assigned At defaults to now; existing active pairings auto-close on handover."
        footer={
          <>
            <button
              type="button"
              onClick={closeBulkModal}
              className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
            >
              {bulkResult ? 'Close' : 'Cancel'}
            </button>
            {!bulkResult && (
              <button
                type="button"
                disabled={bulkRows.length === 0 || bulkMutation.isPending}
                onClick={() => bulkMutation.mutate(bulkRows)}
                className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition"
              >
                {bulkMutation.isPending ? 'Pairing...' : `Pair ${bulkRows.length} Row${bulkRows.length === 1 ? '' : 's'}`}
              </button>
            )}
          </>
        }
      >
        {!bulkResult ? (
          <div className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3 text-xs">
              <span className="text-slate-400">
                Match vehicles by registration and drivers by Zolexora ID, phone, email, or driver code (up to 5,000 rows). Dates accept ISO 8601 or DD-MM-YYYY HH:MM.
              </span>
              <button
                type="button"
                onClick={() => downloadPairingTemplate(vehicles[0], drivers[0])}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 font-medium text-silver-300 hover:bg-slate-700 hover:text-white transition shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                Download Template
              </button>
            </div>

            <div>
              <input
                ref={bulkFileRef}
                type="file"
                accept=".csv,text/csv"
                onChange={handleBulkFileChange}
                className="block w-full text-xs text-slate-400 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-800 file:px-4 file:py-2 file:text-xs file:font-semibold file:text-white hover:file:bg-slate-700 cursor-pointer"
              />
              {bulkParseError && (
                <p className="mt-2 flex items-center gap-1 text-xs text-red-400">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  {bulkParseError}
                </p>
              )}
            </div>

            {bulkRows.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs text-slate-400">
                  Previewing {Math.min(5, bulkRows.length)} of{' '}
                  <span className="font-semibold text-white">{bulkRows.length}</span> row{bulkRows.length !== 1 ? 's' : ''} (
                  <span className="text-emerald-300">{validBulkCount} ready</span>)
                </p>
                <div className="overflow-x-auto rounded-lg border border-slate-800">
                  <table className="w-full text-left text-xs text-slate-300">
                    <thead className="bg-slate-800/80 text-slate-400">
                      <tr>
                        <th className="px-3 py-2">Vehicle</th>
                        <th className="px-3 py-2">Driver</th>
                        <th className="px-3 py-2">Assigned At</th>
                        <th className="px-3 py-2">Unassigned At</th>
                        <th className="px-3 py-2">Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {bulkRows.slice(0, 5).map((row, i) => {
                        const rowErr = getBulkRowValidationError(row);
                        const matchedVeh = row.vehicle_registration
                          ? vehicleByReg.get(normReg(row.vehicle_registration))
                          : undefined;
                        const matchedDrv = matchBulkDriver(row);
                        const drvDisplay =
                          row.driver_zolexora_id ||
                          row.driver_phone ||
                          row.driver_code ||
                          row.driver_email ||
                          row.driver_identifier;
                        return (
                          <tr key={i} className={rowErr ? 'bg-red-500/10' : ''}>
                            <td className="px-3 py-2">
                              <div className="font-mono text-white">
                                {row.vehicle_registration || <span className="text-red-400">(missing)</span>}
                              </div>
                              {row.vehicle_registration && (
                                <div className={`text-[10px] ${matchedVeh ? 'text-emerald-300' : 'text-amber-300'}`}>
                                  {matchedVeh ? matchedVeh.vehicle_type : 'Will verify on server'}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-mono text-white">
                                {drvDisplay || <span className="text-red-400">(missing)</span>}
                              </div>
                              {drvDisplay && (
                                <div className={`text-[10px] ${matchedDrv ? 'text-emerald-300' : 'text-amber-300'}`}>
                                  {matchedDrv
                                    ? `${matchedDrv.full_name} · ${matchedDrv.phone}`
                                    : 'Will verify on server'}
                                </div>
                              )}
                              {rowErr && <div className="text-[10px] text-red-400">{rowErr}</div>}
                            </td>
                            <td className="px-3 py-2 font-mono">{row.assigned_at || 'Auto (Now)'}</td>
                            <td className="px-3 py-2 font-mono">{row.unassigned_at || 'Active'}</td>
                            <td className="px-3 py-2 text-slate-400 max-w-xs truncate">{row.notes || '—'}</td>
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
              <CheckCircle2 className="h-6 w-6 text-emerald-400 shrink-0" />
              <div>
                <p className="font-semibold text-white">Bulk Pairing Complete</p>
                <p className="text-xs text-slate-400">
                  <span className="text-emerald-400 font-bold">{bulkResult.succeeded} paired</span>
                  {bulkResult.failed > 0 && (
                    <span>
                      , <span className="text-red-400 font-bold">{bulkResult.failed} failed</span>
                    </span>
                  )}
                </p>
              </div>
            </div>
            {bulkResult.errors.length > 0 && (
              <div className="max-h-60 overflow-y-auto rounded-lg border border-slate-800">
                <table className="w-full text-left text-xs text-slate-300">
                  <thead className="bg-slate-800/80 text-slate-400">
                    <tr>
                      <th className="px-3 py-2">Row</th>
                      <th className="px-3 py-2">Vehicle</th>
                      <th className="px-3 py-2">Driver</th>
                      <th className="px-3 py-2">Error</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {bulkResult.errors.map((err, i) => (
                      <tr key={i}>
                        <td className="px-3 py-2 font-mono">{err.row}</td>
                        <td className="px-3 py-2 font-mono">{err.vehicle_registration || '—'}</td>
                        <td className="px-3 py-2 font-mono">{err.driver || '—'}</td>
                        <td className="px-3 py-2 text-red-400">{err.error}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </FormModal>
      <CsvImportProgressOverlay
        active={isBulkOpen && bulkMutation.isPending}
        title={`Pairing ${bulkRows.length} driver-vehicle row${bulkRows.length === 1 ? '' : 's'}`}
        subtitle={`${bulkRows.length} pairing row(s)`}
        stages={[
          'Validating vehicle registrations and driver IDs...',
          'Checking operating unit scope and active handovers...',
          'Saving driver-vehicle pairings to database...',
        ]}
      />
    </div>
  );
}
