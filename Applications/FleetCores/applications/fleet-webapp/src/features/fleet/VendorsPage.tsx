import { Fragment, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, Plus, Search, AlertCircle, X, ShieldCheck, Upload, Download, CheckCircle2, Eye, Pencil, History } from 'lucide-react';
import { apiClient, fetchAllPages } from '../../lib/api';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useAuth } from '../auth/useAuth';
import { canManageMembers, hasAnyPermission } from '../../lib/permissions';
import type { Vendor, VendorCreate, VendorBulkCreateResponse, VendorBulkItemError, VendorAuditHistoryEntry } from '../../types';
import { EntityComplianceManager } from '../compliance/EntityComplianceManager';
import { complianceMemberName, downloadComplianceRoleMembersCSV, matchesComplianceMember, useComplianceRoleMembers, type CentralMember } from '../compliance/complianceMembers';
import { DownloadChoiceModal, type DownloadTarget } from '../../components/DownloadChoiceModal';
import { CsvImportProgressOverlay } from '../../components/CsvImportProgressOverlay';
import { FormModal } from '../../components/FormModal';
import { RowActionsMenu } from '../../components/RowActionsMenu';
import { ZolexoraIdStatus } from '../../components/ZolexoraIdStatus';
import { SearchableSelect } from '../../components/SearchableSelect';

// ── CSV helpers ──────────────────────────────────────────────────────────────

// Display headers used in the downloaded CSV template
const TEMPLATE_HEADERS = [
  'Zolexora ID', 'Vendor / Supplier Legal Name', 'Vendor Type', 'Contact Person', 'Email', 'Phone',
  'Address', 'GSTIN / Aadhaar No', 'PAN', 'Bank Account Name', 'Bank Account Number',
  'Bank IFSC', 'Bank Name',
];

// Map friendly display headers → internal field keys (case-insensitive)
const HEADER_ALIASES: Record<string, string> = {
  'zolexora id': 'zolexora_id',
  'zolexora_id': 'zolexora_id',
  'vendor / supplier legal name': 'name',
  'vendor / supplier name': 'name',
  'vendor/supplier legal name': 'name',
  'vendor/supplier name': 'name',
  'vendor type': 'vendor_type',
  'contact person': 'contact_person',
  'email': 'email',
  'phone': 'phone',
  'address': 'address',
  'gstin / aadhaar no': 'gstin',
  'gstin/aadhaar no': 'gstin',
  'pan': 'pan',
  'bank account name': 'bank_account_name',
  'bank account number': 'bank_account_number',
  'bank ifsc': 'bank_ifsc',
  'bank name': 'bank_name',
};

const VENDOR_TYPES = ['FLEET_SUPPLIER', 'DCO', 'EMI_DRIVER', 'WORKSHOP', 'FUEL_PARTNER', 'BROKER', 'OTHER'] as const;

function matchesCentralVendor(vendor: Vendor, member: CentralMember): boolean {
  return matchesComplianceMember(member, vendor);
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

function isValidGstinOrAadhaar(val?: string): boolean {
  if (!val) return true;
  return /^\d{12}$/.test(val) || /^[A-Z0-9]{15}$/.test(val);
}

function auditDisplayValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'object') return JSON.stringify(value) ?? String(value);
  return String(value);
}

function auditFieldLabel(field: string): string {
  return field.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function getBulkRowError(r: VendorCreate): string | null {
  if (r.name.trim().length < 2) return 'Name too short';
  if (r.gstin && !isValidGstinOrAadhaar(r.gstin)) return 'GSTIN/Aadhaar must be 12 digits or 15 chars';
  if (r.pan && r.pan.length > 10) return 'PAN max 10 chars';
  return null;
}

function parseCsv(text: string): { rows: VendorCreate[]; error?: string } {
  const cleaned = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = cleaned.split('\n').filter(Boolean);
  if (lines.length < 2) return { rows: [], error: 'CSV must have a header row and at least one data row.' };

  // Normalise header: lowercase, resolve friendly display names → field keys
  const header = splitCsvLine(lines[0]).map((h) => {
    const normalised = h.toLowerCase();
    return HEADER_ALIASES[normalised] ?? normalised;
  });
  const nameIdx = header.indexOf('name');
  if (nameIdx === -1) return { rows: [], error: 'CSV must have a "name" column.' };

  const rows: VendorCreate[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const get = (field: string) => {
      const idx = header.indexOf(field);
      return idx !== -1 ? cols[idx] || '' : '';
    };
    const rawType = get('vendor_type').toUpperCase();
    const vendor_type = (VENDOR_TYPES as readonly string[]).includes(rawType)
      ? (rawType as VendorCreate['vendor_type'])
      : 'FLEET_SUPPLIER';
    rows.push({
      zolexora_id: get('zolexora_id') || undefined,
      name: get('name'),
      vendor_type,
      contact_person: get('contact_person') || undefined,
      email: get('email') || undefined,
      phone: get('phone') || undefined,
      address: get('address') || undefined,
      gstin: get('gstin').toUpperCase() || undefined,
      pan: get('pan').toUpperCase() || undefined,
      bank_account_name: get('bank_account_name') || undefined,
      bank_account_number: get('bank_account_number') || undefined,
      bank_ifsc: get('bank_ifsc').toUpperCase() || undefined,
      bank_name: get('bank_name') || undefined,
    });
  }
  return { rows };
}

// ── Export vendor(s) as CSV ───────────────────────────────────────────────────

const EXPORT_HEADERS = [
  'Zolexora ID', 'Vendor Code', 'Vendor / Supplier Legal Name', 'Vendor Type', 'Status',
  'Contact Person', 'Email', 'Phone', 'Address',
  'GSTIN / Aadhaar No', 'PAN',
  'Bank Account Name', 'Bank Account Number', 'Bank IFSC', 'Bank Name',
  'Created At',
];

function escapeCsvField(val: string | undefined): string {
  const s = val ?? '';
  if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function vendorsToCSV(rows: Vendor[]): string {
  const lines = [EXPORT_HEADERS.join(',')];
  for (const v of rows) {
    lines.push([
      v.zolexora_id, v.vendor_code, v.name, v.vendor_type, v.status,
      v.contact_person, v.email, v.phone, v.address,
      v.gstin, v.pan,
      v.bank_account_name, v.bank_account_number, v.bank_ifsc, v.bank_name,
      new Date(v.created_at).toLocaleDateString('en-IN'),
    ].map(escapeCsvField).join(','));
  }
  return lines.join('\n');
}

function downloadVendorCSV(rows: Vendor[], filename = 'vendors_export.csv') {
  const blob = new Blob([vendorsToCSV(rows)], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

function downloadTemplate() {
  const exampleRow = [
    'vendor-001', 'Western Fleet Logistics', 'FLEET_SUPPLIER', 'Rajesh Sharma',
    'rajesh@wfl.in', '+919811223344', 'Mumbai',
    '07AAAAA0000A1Z5', 'AAAPA1234A', 'Western Fleet Logistics',
    '918273645019', 'HDFC0001234', 'HDFC Bank',
  ].join(',');
  const csv = [TEMPLATE_HEADERS.join(','), exampleRow].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = 'vendor_bulk_template.csv';
  a.click();
}

// ── Main component ───────────────────────────────────────────────────────────

const EMPTY_VENDOR_FORM: VendorCreate = {
  zolexora_id: '',
  name: '',
  vendor_type: 'FLEET_SUPPLIER',
  contact_person: '',
  email: '',
  phone: '',
  address: '',
  gstin: '',
  pan: '',
  bank_account_name: '',
  bank_account_number: '',
  bank_ifsc: '',
  bank_name: '',
};

function VendorFormFields({
  value,
  onChange,
  originalZolexoraId,
}: {
  value: VendorCreate;
  onChange: (next: VendorCreate) => void;
  originalZolexoraId?: string | null;
}) {
  return (
    <>
      <div>
        <label className="block text-xs font-medium text-slate-300">Zolexora ID (Public)</label>
        <input
          type="text"
          value={value.zolexora_id || ''}
          onChange={(e) => onChange({ ...value, zolexora_id: e.target.value.trim() })}
          placeholder="e.g. vendor-001 or vendor@zolexora.com"
          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-navy-500 focus:outline-none"
        />
        <ZolexoraIdStatus
          value={value.zolexora_id}
          originalValue={originalZolexoraId}
          mode="claim"
        />
      </div>

      <div>
        <label className="block text-xs font-medium text-slate-300">Vendor / Supplier Legal Name *</label>
        <input
          type="text"
          required
          value={value.name}
          onChange={(e) => onChange({ ...value, name: e.target.value })}
          placeholder="e.g. Western Fleet Logistics"
          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
        />
      </div>

      <div>
        <label className="block text-xs font-medium text-slate-300">Vendor Type</label>
        <SearchableSelect
          value={value.vendor_type}
          onChange={(e) => onChange({ ...value, vendor_type: e.target.value as VendorCreate['vendor_type'] })}
          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
        >
          <option value="FLEET_SUPPLIER">Fleet Supplier (Market Vehicles)</option>
          <option value="DCO">DCO</option>
          <option value="EMI_DRIVER">EMI Driver</option>
          <option value="WORKSHOP">Maintenance Workshop</option>
          <option value="FUEL_PARTNER">Fuel Partner</option>
          <option value="BROKER">Logistics Broker</option>
          <option value="OTHER">Other Service Provider</option>
        </SearchableSelect>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-300">Contact Person</label>
          <input
            type="text"
            value={value.contact_person || ''}
            onChange={(e) => onChange({ ...value, contact_person: e.target.value })}
            placeholder="e.g. Rajesh Sharma"
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-300">Email</label>
          <input
            type="email"
            value={value.email || ''}
            onChange={(e) => onChange({ ...value, email: e.target.value })}
            placeholder="rajesh@wfl.in"
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-300">Phone</label>
          <input
            type="text"
            value={value.phone || ''}
            onChange={(e) => onChange({ ...value, phone: e.target.value })}
            placeholder="+919811223344"
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-300">Address</label>
          <input
            type="text"
            value={value.address || ''}
            onChange={(e) => onChange({ ...value, address: e.target.value })}
            placeholder="Mumbai"
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-300">GSTIN / Aadhaar No</label>
          <input
            type="text"
            value={value.gstin || ''}
            onChange={(e) => onChange({ ...value, gstin: e.target.value.toUpperCase() })}
            placeholder="07AAAAA0000A1Z5 / 12-digit Aadhaar"
            maxLength={15}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono text-xs focus:border-navy-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-300">PAN</label>
          <input
            type="text"
            value={value.pan || ''}
            onChange={(e) => onChange({ ...value, pan: e.target.value.toUpperCase() })}
            placeholder="AAAPA1234A"
            maxLength={10}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono text-xs focus:border-navy-500 focus:outline-none"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-300">Bank Account Name</label>
          <input
            type="text"
            value={value.bank_account_name || ''}
            onChange={(e) => onChange({ ...value, bank_account_name: e.target.value })}
            placeholder="Western Fleet Logistics"
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-300">Bank Account Number</label>
          <input
            type="text"
            value={value.bank_account_number || ''}
            onChange={(e) => onChange({ ...value, bank_account_number: e.target.value })}
            placeholder="918273645019"
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono text-xs focus:border-navy-500 focus:outline-none"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-300">Bank IFSC</label>
          <input
            type="text"
            value={value.bank_ifsc || ''}
            onChange={(e) => onChange({ ...value, bank_ifsc: e.target.value.toUpperCase() })}
            placeholder="HDFC0001234"
            maxLength={11}
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono text-xs focus:border-navy-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-300">Bank Name</label>
          <input
            type="text"
            value={value.bank_name || ''}
            onChange={(e) => onChange({ ...value, bank_name: e.target.value })}
            placeholder="HDFC Bank"
            className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
          />
        </div>
      </div>
    </>
  );
}

export function VendorsPage({
  complianceOnly = false,
  onboardingOnly = false,
}: { complianceOnly?: boolean; onboardingOnly?: boolean } = {}) {
  const auth = useAuth();
  const canCreateVendor =
    !complianceOnly &&
    hasAnyPermission(auth, [['crm', 'vendors', 'create'], ['identity', 'users', 'manage']]);
  const canEditVendor = hasAnyPermission(auth, [
    ['crm', 'vendors', 'edit'],
    ['compliance', 'records', 'verify'],
    ['identity', 'users', 'manage'],
  ]);
  const canProvisionVendorProfile = hasAnyPermission(auth, [
    ['crm', 'vendors', 'create'],
    ['identity', 'users', 'manage'],
  ]);
  const showOnboardingShortcut = complianceOnly && canManageMembers(auth);
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);

  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 300);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [profileVendor, setProfileVendor] = useState<Vendor | null>(null);
  const [selectedRoleMember, setSelectedRoleMember] = useState<CentralMember | null>(null);
  const [profileTab, setProfileTab] = useState<'details' | 'docs' | 'history'>('details');
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [editFormData, setEditFormData] = useState<VendorCreate & { status: Vendor['status'] }>({
    ...EMPTY_VENDOR_FORM,
    status: 'ACTIVE',
  });
  const [editError, setEditError] = useState('');
  const [formError, setFormError] = useState('');
  const [downloadTarget, setDownloadTarget] = useState<DownloadTarget | null>(null);

  // Bulk state
  const [isBulkOpen, setIsBulkOpen] = useState(false);
  const [bulkRows, setBulkRows] = useState<VendorCreate[]>([]);
  const [bulkParseError, setBulkParseError] = useState('');
  const [bulkResult, setBulkResult] = useState<VendorBulkCreateResponse | null>(null);

  const [formData, setFormData] = useState<VendorCreate>(EMPTY_VENDOR_FORM);

  const { data: vendors, isLoading } = useQuery({
    queryKey: ['vendors', debouncedSearch],
    queryFn: () => {
      const q = debouncedSearch ? `?search=${encodeURIComponent(debouncedSearch)}` : '';
      return apiClient<Vendor[]>(`/api/v1/vendors${q}`);
    },
  });
  const { data: vendorHistory = [], isLoading: historyLoading, isError: historyIsError } = useQuery({
    queryKey: ['vendor-history', profileVendor?.id],
    queryFn: () => fetchAllPages<VendorAuditHistoryEntry>(`/api/v1/vendors/${profileVendor!.id}/history`, 100),
    enabled: Boolean(profileVendor && profileTab === 'history'),
  });
  const { data: roleMembers = [] } = useComplianceRoleMembers('vendor', complianceOnly);
  const visibleRoleMembers = complianceOnly ? roleMembers : [];
  const vendorByRoleMemberId = useMemo(() => {
    const linked = new Map<string, Vendor>();
    for (const member of visibleRoleMembers) {
      const vendor = vendors?.find((candidate) => matchesCentralVendor(candidate, member));
      if (vendor) linked.set(member.id, vendor);
    }
    return linked;
  }, [vendors, visibleRoleMembers]);
  const unmatchedRoleMembers = visibleRoleMembers.filter((member) => !vendorByRoleMemberId.has(member.id));

  const createMutation = useMutation({
    mutationFn: (data: VendorCreate) =>
      apiClient<Vendor>('/api/v1/vendors', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vendors'] });
      setIsModalOpen(false);
      setFormData(EMPTY_VENDOR_FORM);
      setFormError('');
    },
    onError: (err: any) => {
      setFormError(err.message || 'Failed to create vendor');
    },
  });

  // New Client/Driver/Vendor members are provisioned from Members & Logins.
  // Keep this idempotent recovery action for members created before automatic
  // sync, or when a previous sync was interrupted.
  const provisionRoleMemberMutation = useMutation({
    mutationFn: (member: CentralMember) =>
      apiClient<Vendor>('/api/v1/vendors', {
        method: 'POST',
        body: JSON.stringify({
          zolexora_id: member.zolexora_id,
          name: complianceMemberName(member),
          vendor_type: 'FLEET_SUPPLIER',
          contact_person: complianceMemberName(member),
          email: member.email || undefined,
          phone: member.phone_number || undefined,
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['vendors'] });
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<VendorCreate> & { status?: Vendor['status'] } }) =>
      apiClient<Vendor>(`/api/v1/vendors/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    onSuccess: (updated) => {
      queryClient.invalidateQueries({ queryKey: ['vendors'] });
      queryClient.invalidateQueries({ queryKey: ['vendor-history', updated.id] });
      setProfileVendor(updated);
      setIsEditingProfile(false);
      setEditError('');
    },
    onError: (err: any) => {
      setEditError(err.message || 'Failed to update vendor');
    },
  });

  const openProfile = (v: Vendor) => {
    setProfileVendor(v);
    setProfileTab(complianceOnly ? 'docs' : 'details');
    setIsEditingProfile(false);
    setEditError('');
  };

  const startEditProfile = (v: Vendor) => {
    setEditFormData({
      zolexora_id: v.zolexora_id || '',
      name: v.name,
      vendor_type: v.vendor_type,
      contact_person: v.contact_person || '',
      email: v.email || '',
      phone: v.phone || '',
      address: v.address || '',
      gstin: v.gstin || '',
      pan: v.pan || '',
      bank_account_name: v.bank_account_name || '',
      bank_account_number: v.bank_account_number || '',
      bank_ifsc: v.bank_ifsc || '',
      bank_name: v.bank_name || '',
      status: v.status,
    });
    setEditError('');
    setIsEditingProfile(true);
  };

  const handleEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileVendor) return;
    if (!editFormData.name.trim()) {
      setEditError('Vendor name is required.');
      return;
    }
    const cleanGstin = editFormData.gstin?.trim().toUpperCase();
    if (cleanGstin && !isValidGstinOrAadhaar(cleanGstin)) {
      setEditError('GSTIN / Aadhaar No must be a 12-digit Aadhaar number or a 15-character GSTIN.');
      return;
    }
    updateMutation.mutate({
      id: profileVendor.id,
      data: {
        zolexora_id: editFormData.zolexora_id?.trim() || undefined,
        name: editFormData.name.trim(),
        vendor_type: editFormData.vendor_type,
        contact_person: editFormData.contact_person?.trim() || undefined,
        email: editFormData.email?.trim() || undefined,
        phone: editFormData.phone?.trim() || undefined,
        address: editFormData.address?.trim() || undefined,
        gstin: cleanGstin || undefined,
        pan: editFormData.pan?.trim().toUpperCase() || undefined,
        bank_account_name: editFormData.bank_account_name?.trim() || undefined,
        bank_account_number: editFormData.bank_account_number?.trim() || undefined,
        bank_ifsc: editFormData.bank_ifsc?.trim().toUpperCase() || undefined,
        bank_name: editFormData.bank_name?.trim() || undefined,
        status: editFormData.status,
      },
    });
  };

  const bulkMutation = useMutation({
    mutationFn: (vendors: VendorCreate[]) =>
      apiClient<VendorBulkCreateResponse>('/api/v1/vendors/bulk', {
        method: 'POST',
        body: JSON.stringify({ vendors }),
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['vendors'] });
      setBulkResult(res);
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name.trim()) {
      setFormError('Vendor name is required.');
      return;
    }
    const cleanGstin = formData.gstin?.trim().toUpperCase();
    if (cleanGstin && !isValidGstinOrAadhaar(cleanGstin)) {
      setFormError('GSTIN / Aadhaar No must be a 12-digit Aadhaar number or a 15-character GSTIN.');
      return;
    }
    createMutation.mutate({
      ...formData,
      gstin: cleanGstin || undefined,
      pan: formData.pan?.trim().toUpperCase() || undefined,
      bank_ifsc: formData.bank_ifsc?.trim().toUpperCase() || undefined,
    });
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      const { rows, error } = parseCsv(text);
      setBulkParseError(error || '');
      setBulkRows(rows);
      setBulkResult(null);
    };
    reader.readAsText(file);
  };

  const closeBulk = () => {
    setIsBulkOpen(false);
    setBulkRows([]);
    setBulkParseError('');
    setBulkResult(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const validBulkRows = bulkRows.filter((r) => !getBulkRowError(r));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">
            {onboardingOnly ? 'Vendor Onboarding' : complianceOnly ? 'Vendor Compliance & Management' : 'Vendors & Partners'}
          </h1>
          <p className="text-sm text-slate-400">
            {onboardingOnly
              ? 'Create new vendors/suppliers (single or bulk CSV) and invite them as Zolexora Fleetcores users. Ongoing profile and compliance management happens in Compliance Dashboard.'
              : complianceOnly
                ? 'Manage vendor profiles, bank/KYC details, compliance documents, and verification status.'
                : 'Market suppliers, agencies, and maintenance partners.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {showOnboardingShortcut && (
            <Link
              to="/settings/members?tab=vendors"
              className="inline-flex items-center gap-2 rounded-xl border border-cyan-700/40 bg-cyan-950/30 px-4 py-2.5 text-sm font-semibold text-cyan-300 hover:bg-cyan-900/40 transition"
            >
              <Plus className="h-4 w-4" />
              Onboard in Members &amp; Access
            </Link>
          )}
          {onboardingOnly && (
            <Link
              to="/compliance/vendors"
              className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-300 hover:bg-slate-700 hover:text-white transition"
            >
              <ShieldCheck className="h-4 w-4" />
              Manage in Compliance
            </Link>
          )}
          <button
            onClick={() => {
              if (vendors && vendors.length > 0) {
                setDownloadTarget({
                  title: 'All Vendors',
                  entityType: 'VENDOR',
                  onDownloadDetails: () => downloadVendorCSV(vendors),
                  fallbackZipName: 'vendor_all_docs.zip',
                });
              } else if (unmatchedRoleMembers.length > 0) {
                downloadComplianceRoleMembersCSV(unmatchedRoleMembers, 'vendor_role_members.csv');
              }
            }}
            disabled={(!vendors || vendors.length === 0) && unmatchedRoleMembers.length === 0}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-300 hover:bg-slate-700 hover:text-white transition disabled:opacity-40 disabled:cursor-not-allowed"
            title="Export vendor details or compliance docs"
          >
            <Download className="h-4 w-4" />
            Export All
          </button>
          {canCreateVendor && (
            <>
              <button
                onClick={() => setIsBulkOpen(true)}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-slate-300 hover:bg-slate-700 hover:text-white transition"
              >
                <Upload className="h-4 w-4" />
                Bulk Import
              </button>
              <button
                onClick={() => setIsModalOpen(true)}
                className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-navy-800/30 hover:bg-navy-600 transition"
              >
                <Plus className="h-4 w-4" />
                Add Vendor
              </button>
            </>
          )}
        </div>
      </div>

      {/* Search */}
      <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2 max-w-md">
        <Search className="h-4 w-4 text-slate-500" />
        <input
          type="text"
          placeholder="Search vendors by name or GSTIN..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="bg-transparent text-sm text-white placeholder-slate-500 focus:outline-none w-full"
        />
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/40">
        <table className="w-full text-left text-sm text-slate-300">
          <thead className="bg-slate-800/80 text-xs uppercase text-slate-400">
            <tr>
              <th className="px-5 py-4 font-semibold">Vendor Name</th>
              <th className="px-5 py-4 font-semibold">Type</th>
              <th className="px-5 py-4 font-semibold">Contact</th>
              <th className="px-5 py-4 font-semibold">Bank Settlement</th>
              <th className="px-5 py-4 font-semibold">Status</th>
              <th className="px-5 py-4 font-semibold">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {isLoading ? (
              <tr>
                <td colSpan={6} className="px-5 py-8 text-center text-xs text-slate-500">
                  Loading vendors...
                </td>
              </tr>
            ) : (
              <>
                {unmatchedRoleMembers.map((member) => (
                  <Fragment key={`role-${member.id}`}>
                    <tr className="bg-cyan-950/10 hover:bg-cyan-950/20 transition">
                      <td className="px-5 py-4">
                        <div className="font-semibold text-white">{complianceMemberName(member)}</div>
                        <div className="text-xs text-slate-400 font-mono">{member.zolexora_id}</div>
                      </td>
                      <td className="px-5 py-4 text-xs text-cyan-300">Vendor role</td>
                      <td className="px-5 py-4 text-xs">{member.phone_number || member.email || 'No contact'}</td>
                      <td className="px-5 py-4 text-xs text-cyan-300">Compliance profile</td>
                      <td className="px-5 py-4">
                        <span className="inline-flex rounded-full border border-cyan-700/40 bg-cyan-950/40 px-2.5 py-0.5 text-xs font-semibold text-cyan-300">
                          {member.status}
                        </span>
                      </td>
                      <td className="px-5 py-4">
                        <RowActionsMenu
                          align="left"
                          items={[
                            {
                              key: 'fleet-profile',
                              label: 'Open Fleet Profile',
                              icon: <Eye className="h-3.5 w-3.5 text-silver-300" />,
                              hidden: !vendorByRoleMemberId.get(member.id),
                              onClick: () => openProfile(vendorByRoleMemberId.get(member.id)!),
                            },
                            {
                              key: 'sync-profile',
                              label:
                                provisionRoleMemberMutation.isPending && provisionRoleMemberMutation.variables?.id === member.id
                                  ? 'Syncing…'
                                  : 'Sync Fleet Profile',
                              icon: <CheckCircle2 className="h-3.5 w-3.5" />,
                              tone: 'cyan',
                              hidden: Boolean(vendorByRoleMemberId.get(member.id)) || !canProvisionVendorProfile,
                              disabled: provisionRoleMemberMutation.isPending,
                              onClick: () => provisionRoleMemberMutation.mutate(member),
                            },
                            {
                              key: 'compliance',
                              label: 'Manage Compliance',
                              icon: <ShieldCheck className="h-3.5 w-3.5" />,
                              tone: 'cyan',
                              onClick: () => setSelectedRoleMember(member),
                            },
                          ]}
                        />
                        {provisionRoleMemberMutation.isError && provisionRoleMemberMutation.variables?.id === member.id && (
                          <p className="mt-1 max-w-xs text-[11px] text-rose-300">
                            {provisionRoleMemberMutation.error instanceof Error
                              ? provisionRoleMemberMutation.error.message
                              : 'Could not create the Fleet vendor profile.'}
                          </p>
                        )}
                      </td>
                    </tr>
                    {selectedRoleMember?.id === member.id && (
                      <tr>
                        <td colSpan={6} className="bg-slate-950/60 p-5">
                          <EntityComplianceManager entityType="VENDOR" entityId={member.id} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
                {vendors?.map((v) => (
                <tr key={v.id} className="hover:bg-slate-800/30 transition">
                  <td className="px-5 py-4">
                    <div className="font-semibold text-white flex items-center gap-2">
                      <span>{v.name}</span>
                    </div>
                    <div className="text-xs text-slate-400 font-mono flex items-center gap-2 mt-0.5">
                      {v.zolexora_id && <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-silver-300">ZX ID: {v.zolexora_id}</span>}
                      {v.vendor_code && <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">Code: {v.vendor_code}</span>}
                      <span>{v.gstin || 'No GSTIN / Aadhaar'}</span>
                    </div>
                  </td>
                  <td className="px-5 py-4">
                    <span className="rounded-md bg-navy-800/40 px-2 py-0.5 text-xs font-medium text-silver-300 border border-navy-600/20">
                      {(v.vendor_type || 'VENDOR').replace(/_/g, ' ')}
                    </span>
                  </td>
                  <td className="px-5 py-4 text-xs">
                    <div>{v.contact_person || '---'}</div>
                    <div className="text-slate-500 font-mono">{v.phone || '---'}</div>
                  </td>
                  <td className="px-5 py-4 text-xs">
                    <div className="text-slate-400">NEFT / RTGS</div>
                    <div className="text-slate-500 font-mono text-[10px] mt-0.5">Pending setup</div>
                  </td>
                  <td className="px-5 py-4">
                    <span
                      className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                        v.status === 'ACTIVE'
                          ? 'bg-silver-900/60 text-silver-300 border border-silver-700/30'
                          : 'bg-slate-700/20 text-slate-400'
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
                          label: 'View Profile & Compliance Docs',
                          icon: <Eye className="h-3.5 w-3.5 text-silver-300" />,
                          onClick: () => openProfile(v),
                        },
                        {
                          key: 'download',
                          label: 'Download Details / Docs',
                          icon: <Download className="h-3.5 w-3.5" />,
                          onClick: () =>
                            setDownloadTarget({
                              title: v.name,
                              entityType: 'VENDOR',
                              entityId: v.id,
                              onDownloadDetails: () => downloadVendorCSV([v], `vendor_${v.zolexora_id || v.vendor_code || v.id}.csv`),
                              fallbackZipName: `${v.name}_docs.zip`,
                            }),
                        },
                      ]}
                    />
                  </td>
                </tr>
                ))}
                {!vendors?.length && !unmatchedRoleMembers.length && <tr>
                <td colSpan={6} className="px-5 py-12 text-center">
                  <div className="flex flex-col items-center justify-center text-center">
                    <Building2 className="h-8 w-8 text-slate-600 mb-2" />
                    <p className="text-sm font-semibold text-slate-300">No vendors registered</p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {complianceOnly
                        ? 'Create vendors in Members & Access before managing their details and compliance documents here.'
                        : "Click 'Add Vendor' to onboard a new supplier."}
                    </p>
                  </div>
                </td>
                </tr>}
              </>
            )}
          </tbody>
        </table>
      </div>

      {/* Merged Vendor Profile & Compliance Modal */}
      {profileVendor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl space-y-4 my-8">
            <div className="flex items-start justify-between border-b border-slate-800 pb-4">
              <div>
                <div className="flex items-center gap-2.5">
                  <h2 className="text-lg font-bold text-white">{profileVendor.name}</h2>
                  <span
                    className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      profileVendor.status === 'ACTIVE'
                        ? 'bg-silver-900/60 text-silver-300 border border-silver-700/30'
                        : 'bg-slate-700/20 text-slate-400'
                    }`}
                  >
                    {profileVendor.status}
                  </span>
                </div>
                <div className="flex items-center gap-2 mt-1 text-xs text-slate-400">
                  {profileVendor.zolexora_id && <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-silver-300">ZX ID: {profileVendor.zolexora_id}</span>}
                  {profileVendor.vendor_code && <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-slate-300">Code: {profileVendor.vendor_code}</span>}
                  <span className="rounded bg-navy-800/40 px-2 py-0.5 font-medium text-silver-300 border border-navy-600/20">
                    {(profileVendor.vendor_type || 'VENDOR').replace(/_/g, ' ')}
                  </span>
                </div>
              </div>
              <button onClick={() => setProfileVendor(null)} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Tabs */}
            <div className="flex items-center gap-2 border-b border-slate-800 pb-2">
              <button
                type="button"
                onClick={() => setProfileTab('details')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  profileTab === 'details'
                    ? 'bg-navy-600 text-white'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800'
                }`}
              >
                Profile Details
              </button>
              <button
                type="button"
                onClick={() => {
                  setProfileTab('docs');
                  setIsEditingProfile(false);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  profileTab === 'docs'
                    ? 'bg-navy-600 text-white'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800'
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                Compliance Docs
              </button>
              <button
                type="button"
                onClick={() => {
                  setProfileTab('history');
                  setIsEditingProfile(false);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  profileTab === 'history'
                    ? 'bg-navy-600 text-white'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800'
                }`}
              >
                <History className="h-3.5 w-3.5" />
                History
              </button>
            </div>

            {profileTab === 'details' ? (
              isEditingProfile ? (
                <form onSubmit={handleEditSubmit} className="space-y-4 text-sm">
                  <VendorFormFields
                    value={editFormData}
                    originalZolexoraId={profileVendor.zolexora_id}
                    onChange={(next) => setEditFormData({ ...next, status: editFormData.status })}
                  />

                  <div>
                    <label className="block text-xs font-medium text-slate-300">Status</label>
                    <SearchableSelect
                      value={editFormData.status}
                      onChange={(e) => setEditFormData({ ...editFormData, status: e.target.value as Vendor['status'] })}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white focus:border-navy-500 focus:outline-none"
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="INACTIVE">INACTIVE</option>
                    </SearchableSelect>
                  </div>

                  {editError && (
                    <p className="flex items-center gap-1 text-xs text-red-400">
                      <AlertCircle className="h-3.5 w-3.5" />
                      {editError}
                    </p>
                  )}

                  <div className="flex justify-end gap-3 pt-3 border-t border-slate-800">
                    <button
                      type="button"
                      onClick={() => {
                        setIsEditingProfile(false);
                        setEditError('');
                      }}
                      className="rounded-lg px-4 py-2 text-sm text-slate-400 hover:text-white"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={updateMutation.isPending}
                      className="inline-flex items-center gap-2 rounded-lg bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-600 disabled:opacity-50 transition"
                    >
                      {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Contact &amp; Tax</h3>
                      <div>
                        <div className="text-[11px] text-slate-500">Contact Person</div>
                        <div className="text-white">{profileVendor.contact_person || '—'}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Email</div>
                        <div className="text-white">{profileVendor.email || '—'}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Phone</div>
                        <div className="text-white font-mono">{profileVendor.phone || '—'}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Address</div>
                        <div className="text-white">{profileVendor.address || '—'}</div>
                      </div>
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <div>
                          <div className="text-[11px] text-slate-500">GSTIN / Aadhaar No</div>
                          <div className="text-white font-mono text-xs">{profileVendor.gstin || '—'}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500">PAN</div>
                          <div className="text-white font-mono text-xs">{profileVendor.pan || '—'}</div>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Bank &amp; Settlement</h3>
                      <div>
                        <div className="text-[11px] text-slate-500">Bank Account Name</div>
                        <div className="text-white">{profileVendor.bank_account_name || '—'}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Bank Account Number</div>
                        <div className="text-white font-mono">{profileVendor.bank_account_number || '—'}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Bank IFSC</div>
                        <div className="text-white font-mono">{profileVendor.bank_ifsc || '—'}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Bank Name</div>
                        <div className="text-white">{profileVendor.bank_name || '—'}</div>
                      </div>
                      <div className="pt-1">
                        <div className="text-[11px] text-slate-500">Created</div>
                        <div className="text-xs text-slate-300">
                          {new Date(profileVendor.created_at).toLocaleDateString()}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-end gap-3 pt-3 border-t border-slate-800">
                    <button
                      type="button"
                      onClick={() =>
                        setDownloadTarget({
                          title: profileVendor.name,
                          entityType: 'VENDOR',
                          entityId: profileVendor.id,
                          onDownloadDetails: () =>
                            downloadVendorCSV([profileVendor], `vendor_${profileVendor.zolexora_id || profileVendor.vendor_code || profileVendor.id}.csv`),
                          fallbackZipName: `${profileVendor.name}_docs.zip`,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700 transition"
                      title="Download details or compliance docs"
                    >
                      <Download className="h-4 w-4 text-silver-300" />
                      Download
                    </button>
                    {canEditVendor && (
                      <button
                        type="button"
                        onClick={() => startEditProfile(profileVendor)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700 transition"
                      >
                        <Pencil className="h-4 w-4 text-silver-300" />
                        Edit Details
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setProfileVendor(null)}
                      className="rounded-lg bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-600 transition"
                    >
                      Close
                    </button>
                  </div>
                </>
              )
            ) : profileTab === 'docs' ? (
              <div className="space-y-4">
                <div className="dark">
                  <EntityComplianceManager entityType="VENDOR" entityId={profileVendor.id} />
                </div>
                <div className="flex justify-end pt-3 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={() => setProfileVendor(null)}
                    className="rounded-lg bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-600 transition"
                  >
                    Close
                  </button>
                </div>
              </div>
            ) : (
              <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
                {historyLoading ? (
                  <p className="py-8 text-center text-sm text-slate-400">Loading vendor history…</p>
                ) : historyIsError ? (
                  <p className="py-8 text-center text-sm text-rose-300">Could not load vendor history.</p>
                ) : vendorHistory.length === 0 ? (
                  <p className="py-8 text-center text-sm text-slate-400">No audit history recorded for this vendor.</p>
                ) : vendorHistory.map((entry) => {
                  const oldValues = (entry.metadata.old_values || {}) as Record<string, unknown>;
                  const newValues = (entry.metadata.new_values || {}) as Record<string, unknown>;
                  const fields = [...new Set([...Object.keys(oldValues), ...Object.keys(newValues)])];
                  return (
                    <article key={entry.id} className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold text-white">{entry.action.replaceAll('_', ' ')}</h3>
                          <p className="mt-1 text-[11px] text-slate-400">
                            {new Date(entry.created_at).toLocaleString()} · Actor {entry.actor_user_id || 'System'}
                          </p>
                        </div>
                      </div>
                      {fields.length > 0 && (
                        <div className="mt-3 divide-y divide-slate-800">
                          <div className="grid grid-cols-[minmax(100px,0.8fr)_1fr_1fr] gap-3 pb-2 text-[10px] uppercase tracking-wide text-slate-500">
                            <span>Field</span><span>Before</span><span>After</span>
                          </div>
                          {fields.map((field) => (
                            <div key={field} className="grid grid-cols-[minmax(100px,0.8fr)_1fr_1fr] gap-3 py-2 text-xs">
                              <span className="font-medium text-slate-300">{auditFieldLabel(field)}</span>
                              <span className="break-all text-slate-400">{auditDisplayValue(oldValues[field])}</span>
                              <span className="break-all text-slate-200">{auditDisplayValue(newValues[field])}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      {fields.length === 0 && Array.isArray(entry.metadata.updated_fields) && (
                        <p className="mt-3 text-xs text-slate-400">
                          Changed fields: {(entry.metadata.updated_fields as string[]).join(', ')}. Earlier audit entries do not contain before-and-after values.
                        </p>
                      )}
                      {fields.length === 0 && !Array.isArray(entry.metadata.updated_fields) && typeof entry.metadata.vendor_name === 'string' && (
                        <p className="mt-3 text-xs text-slate-400">
                          Recorded vendor: {entry.metadata.vendor_name}
                          {typeof entry.metadata.vendor_type === 'string' ? ` · ${entry.metadata.vendor_type.replace(/_/g, ' ')}` : ''}
                          . Earlier audit entries do not contain full before-and-after values.
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Add Vendor Modal */}
      <FormModal
        isOpen={canCreateVendor && isModalOpen}
        onClose={() => setIsModalOpen(false)}
        size="compact"
        title="Add New Vendor"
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
              {createMutation.isPending ? 'Saving...' : 'Save Vendor'}
            </button>
          </>
        }
      >
        <VendorFormFields value={formData} onChange={setFormData} />
      </FormModal>

      {/* Bulk Import Modal */}
      <FormModal
        isOpen={canCreateVendor && isBulkOpen}
        onClose={closeBulk}
        locked={bulkMutation.isPending}
        size="compact"
        title={
          <span className="inline-flex items-center gap-2">
            <Upload className="h-5 w-5 text-silver-300" />
            Bulk Import Vendors
          </span>
        }
        bodyClassName="space-y-5"
        footer={
          <>
            <button
              type="button"
              onClick={closeBulk}
              className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
            >
              {bulkResult ? 'Close' : 'Cancel'}
            </button>
            {!bulkResult && (
              <button
                type="button"
                disabled={validBulkRows.length === 0 || bulkMutation.isPending}
                onClick={() => bulkMutation.mutate(validBulkRows)}
                className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition"
              >
                {bulkMutation.isPending
                  ? 'Importing…'
                  : `Import ${validBulkRows.length} Vendor${validBulkRows.length !== 1 ? 's' : ''}`}
              </button>
            )}
          </>
        }
      >

            {/* Template download */}
            <div className="rounded-lg border border-slate-800 bg-slate-800/40 px-4 py-3 flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-white">Download CSV Template</p>
                <p className="text-xs text-slate-400 mt-0.5">Fill in the template and re-upload. <span className="font-mono">Vendor Type</span>: FLEET_SUPPLIER, DCO, EMI_DRIVER, WORKSHOP, FUEL_PARTNER, BROKER, OTHER. <span className="font-mono">GSTIN / Aadhaar No</span>: 12-digit Aadhaar (format as Text in Excel) or 15-char GSTIN.</p>
              </div>
              <button
                onClick={downloadTemplate}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:text-white hover:bg-slate-700 transition"
              >
                <Download className="h-3.5 w-3.5" />
                Template
              </button>
            </div>

            {/* File input */}
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">Upload CSV File</label>
              <input
                ref={fileRef}
                type="file"
                accept=".csv,text/csv"
                onChange={handleFileChange}
                className="block w-full text-sm text-slate-400 file:mr-3 file:rounded-lg file:border file:border-slate-700 file:bg-slate-800 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-slate-300 hover:file:bg-slate-700 cursor-pointer"
              />
            </div>

            {/* Parse error */}
            {bulkParseError && (
              <div className="flex items-start gap-2 rounded-lg border border-red-800/50 bg-red-950/30 px-3 py-2.5 text-xs text-red-400">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                {bulkParseError}
              </div>
            )}

            {/* Preview table */}
            {bulkRows.length > 0 && !bulkResult && (
              <div>
                <p className="text-xs text-slate-400 mb-2">
                  <span className="font-semibold text-white">{bulkRows.length}</span> row(s) parsed —{' '}
                  <span className="font-semibold text-green-400">{validBulkRows.length}</span> valid,{' '}
                  <span className="font-semibold text-red-400">{bulkRows.length - validBulkRows.length}</span> invalid.
                </p>
                <div className="overflow-x-auto rounded-lg border border-slate-800 max-h-48">
                  <table className="w-full text-left text-xs text-slate-300">
                    <thead className="bg-slate-800/80 text-slate-400 sticky top-0">
                      <tr>
                        <th className="px-3 py-2">#</th>
                        <th className="px-3 py-2">Name</th>
                        <th className="px-3 py-2">Type</th>
                        <th className="px-3 py-2">PAN</th>
                        <th className="px-3 py-2">GSTIN / Aadhaar</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {bulkRows.slice(0, 10).map((r, i) => {
                        const rowErr = getBulkRowError(r);
                        return (
                          <tr key={i} className={rowErr ? 'bg-red-950/20' : ''}>
                            <td className="px-3 py-2 text-slate-500">{i + 1}</td>
                            <td className="px-3 py-2 font-semibold text-white">
                              {r.name || <span className="text-red-400 italic">missing</span>}
                              {rowErr && <div className="text-[10px] font-normal text-red-400">{rowErr}</div>}
                            </td>
                            <td className="px-3 py-2 font-mono">{r.vendor_type}</td>
                            <td className="px-3 py-2 font-mono">{r.pan || '—'}</td>
                            <td className="px-3 py-2 font-mono">{r.gstin || '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {bulkRows.length > 10 && (
                    <p className="px-3 py-2 text-xs text-slate-500 italic">…and {bulkRows.length - 10} more rows</p>
                  )}
                </div>
              </div>
            )}

            {/* API error */}
            {bulkMutation.isError && (
              <div className="flex items-start gap-2 rounded-lg border border-red-800/50 bg-red-950/30 px-3 py-2.5 text-xs text-red-400">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                {(bulkMutation.error as any)?.message || 'Import failed. Please try again.'}
              </div>
            )}

            {/* Result summary */}
            {bulkResult && (
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1.5 rounded-lg bg-green-950/40 border border-green-800/40 px-3 py-2 text-xs font-semibold text-green-400">
                    <CheckCircle2 className="h-4 w-4" />
                    {bulkResult.created_count} Created
                  </div>
                  {bulkResult.failed_count > 0 && (
                    <div className="flex items-center gap-1.5 rounded-lg bg-red-950/40 border border-red-800/40 px-3 py-2 text-xs font-semibold text-red-400">
                      <AlertCircle className="h-4 w-4" />
                      {bulkResult.failed_count} Failed
                    </div>
                  )}
                </div>
                {bulkResult.errors.length > 0 && (
                  <div className="overflow-x-auto rounded-lg border border-slate-800 max-h-40">
                    <table className="w-full text-left text-xs text-slate-300">
                      <thead className="bg-slate-800/80 text-slate-400 sticky top-0">
                        <tr>
                          <th className="px-3 py-2">Row</th>
                          <th className="px-3 py-2">Name</th>
                          <th className="px-3 py-2">Error</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {bulkResult.errors.map((e: VendorBulkItemError) => (
                          <tr key={e.row} className="bg-red-950/10">
                            <td className="px-3 py-2 text-slate-500">{e.row}</td>
                            <td className="px-3 py-2 text-white">{e.name || '—'}</td>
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

      <DownloadChoiceModal target={downloadTarget} onClose={() => setDownloadTarget(null)} />
      <CsvImportProgressOverlay
        active={canCreateVendor && isBulkOpen && bulkMutation.isPending}
        title={`Importing ${validBulkRows.length} vendor${validBulkRows.length === 1 ? '' : 's'}`}
        subtitle={`${validBulkRows.length} valid vendor record(s)`}
        stages={[
          'Validating vendor details, GSTIN, and PAN...',
          'Checking uniqueness and bank accounts...',
          'Saving vendors to database...',
        ]}
      />
    </div>
  );
}
