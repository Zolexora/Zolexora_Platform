import { Fragment, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Briefcase,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Database,
  Lock,
  Plus,
  Pencil,
  Trash2,
  CheckCircle2,
  Package,
  Users,
} from 'lucide-react';
import { apiClient, fetchAllPages } from '../../lib/api';
import { useAuth } from '../auth/useAuth';
import { useApplicationRuntime } from '../../providers/ApplicationRuntimeProvider';
import { resolveServiceConfig } from '../../lib/serviceConfig';
import { FormModal } from '../../components/FormModal';
import { MasterSheetModal } from '../../components/MasterSheetModal';
import { OperatingUnitSelectFields } from '../../components/OperatingUnitSelectFields';
import { RowActionsMenu } from '../../components/RowActionsMenu';
import {
  buildOperatingUnitMap,
  formatOperatingUnitLabel,
  getRootOperatingUnitId,
  type OperatingUnitOption,
} from '../../lib/operatingUnitHierarchy';
import {
  getMasterSheet,
  type CustomFieldDefinition,
  type StandardFieldRule,
} from '../booking-field-schemas/api';
import type {
  BookingServiceType,
  OrganisationService,
  OrganisationServiceCreate,
  TripCompletionFieldDefinition,
} from '../../types';
import { SearchableSelect } from '../../components/SearchableSelect';

export function OurServicesPage() {
  const queryClient = useQueryClient();
  const { authMe } = useAuth();
  const runtime = useApplicationRuntime();
  const serviceConfig = resolveServiceConfig(runtime, authMe?.workspace_type);

  const defaultCat: BookingServiceType = serviceConfig.passenger ? 'PASSENGER' : 'CARGO';

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isMasterSheetOpen, setIsMasterSheetOpen] = useState(false);
  const [editing, setEditing] = useState<OrganisationService | null>(null);
  const [formError, setFormError] = useState('');
  const [expandedJsonb, setExpandedJsonb] = useState<Record<string, boolean>>({});
  const [selectedParentOuId, setSelectedParentOuId] = useState('');
  const [form, setForm] = useState<OrganisationServiceCreate>({
    name: '',
    service_category: defaultCat,
    passenger_export_mode: 'MERGED',
    description: '',
    operating_unit_id: '',
    client_id: '',
    standard_fields: {},
    custom_fields: [],
    completion_fields: [],
    export_excluded_columns: [],
    is_active: true,
  });

  const { data: services = [], isLoading, error: servicesError } = useQuery({
    queryKey: ['organisation-services'],
    queryFn: () => apiClient<OrganisationService[]>('/api/v1/services'),
  });
  const { data: operatingUnits = [] } = useQuery({
    queryKey: ['operating-units'],
    queryFn: () => apiClient<OperatingUnitOption[]>('/api/v1/operations/operating-units'),
  });
  const { data: clients = [] } = useQuery({
    queryKey: ['service-clients'],
    queryFn: () => fetchAllPages<{ id: string; name: string }>('/api/v1/crm/clients', 500),
  });
  const masterSheetCategory = form.service_category === 'CARGO' ? 'CARGO' : 'PASSENGER';
  const { data: masterSheet } = useQuery({
    queryKey: ['master-sheet', masterSheetCategory],
    queryFn: () => getMasterSheet(masterSheetCategory),
  });
  const clientNames = new Map(clients.map((client) => [client.id, client.name]));
  const operatingUnitMap = buildOperatingUnitMap(operatingUnits);
  const ouNames = new Map(operatingUnits.map((ou) => [ou.id, formatOperatingUnitLabel(operatingUnitMap, ou.id)]));

  const masterDbCols = (masterSheet?.columns ?? []).filter((col) => col.source === 'DATABASE' && col.key !== 'custom_fields');
  const masterDbServiceCols = masterDbCols.filter(
    (col) => col.service_configurable && col.service_field_key
  );
  const masterCustomCols = (masterSheet?.columns ?? []).filter((col) => col.source === 'CUSTOM');
  const masterMergedCols = masterSheet?.merged_columns ?? [];

  type RequirementStage = 'BOOKING' | 'TRIP' | '';
  const tripCompletionKey = (path: string) => `trip_${path.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`.slice(0, 64);
  const requirementStage = (path: string, bookingRequired: boolean): RequirementStage => {
    if ((form.completion_fields || []).some((field) => field.key === tripCompletionKey(path))) return 'TRIP';
    return bookingRequired ? 'BOOKING' : '';
  };
  const setRequirementStage = (
    path: string,
    field: { label: string; type: TripCompletionFieldDefinition['type']; allowed: string[]; not_allowed: string[] },
    stage: Exclude<RequirementStage, ''>,
    parentKey?: string,
  ) => {
    const key = tripCompletionKey(path);
    setForm((current) => {
      const completionFields = (current.completion_fields || []).filter((item) => item.key !== key);
      if (stage === 'TRIP') {
        completionFields.push({ key, label: field.label, type: field.type, allowed: field.allowed, not_allowed: field.not_allowed });
      }
      const standardFields = { ...(current.standard_fields || {}) };
      const customFields = [...(current.custom_fields || [])];
      if (path.startsWith('custom_fields.')) {
        const customKey = path.slice('custom_fields.'.length);
        const existing = customFields.findIndex((item) => item.key === customKey);
        const previous = existing >= 0 ? customFields[existing] : undefined;
        const nextField: CustomFieldDefinition = {
          key: customKey,
          label: field.label,
          type: field.type,
          required: stage === 'BOOKING',
          field_mode: stage === 'BOOKING' ? 'REQUIRED' : 'OPTIONAL',
          rate_card_role: previous?.rate_card_role ?? 'NONE',
          use_in_export: previous?.use_in_export ?? true,
          allowed: field.allowed,
          not_allowed: field.not_allowed,
        };
        nextField.required = stage === 'BOOKING';
        nextField.field_mode = stage === 'BOOKING' ? 'REQUIRED' : 'OPTIONAL';
        if (existing >= 0) customFields[existing] = nextField;
        else customFields.push(nextField);
      } else {
        if (parentKey) standardFields[parentKey] = 'OPTIONAL';
        standardFields[path] = stage === 'BOOKING' ? 'REQUIRED' : 'OPTIONAL';
      }
      return { ...current, standard_fields: standardFields, custom_fields: customFields, completion_fields: completionFields };
    });
  };
  const isExportColumnIncluded = (path: string, defaultIncluded: boolean) => {
    if ((form.export_excluded_columns || []).includes(path)) return false;
    return (form.export_required_columns || []).includes(path) || defaultIncluded;
  };
  const toggleExportColumn = (path: string, defaultIncluded: boolean) => {
    const included = isExportColumnIncluded(path, defaultIncluded);
    setForm((current) => ({
      ...current,
      export_required_columns: included
        ? (current.export_required_columns || []).filter((column) => column !== path)
        : defaultIncluded
          ? (current.export_required_columns || []).filter((column) => column !== path)
          : [...new Set([...(current.export_required_columns || []), path])],
      export_excluded_columns: included
        ? [...new Set([...(current.export_excluded_columns || []), path])]
        : (current.export_excluded_columns || []).filter((column) => column !== path),
    }));
  };
  const requirementStageSelect = (
    path: string,
    field: { label: string; type: TripCompletionFieldDefinition['type']; allowed: string[]; not_allowed: string[] },
    bookingRequired: boolean,
    parentKey?: string,
  ) => (
    <SearchableSelect
      aria-label={`${field.label} Requirement Stage`}
      placeholder="Choose requirement"
      value={requirementStage(path, bookingRequired)}
      onChange={(event) => setRequirementStage(path, field, event.target.value as Exclude<RequirementStage, ''>, parentKey)}
      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-white"
    >
      <option value="BOOKING">Booking Requirements</option>
      <option value="TRIP">Trip Requirements</option>
    </SearchableSelect>
  );
  const sortRowsByActionThenRequirement = <T,>(
    rows: T[],
    getPath: (row: T) => string,
    getDefaultIncluded: (row: T) => boolean,
    getBookingRequired: (row: T) => boolean,
  ) => [...rows].sort((a, b) => {
    const pathA = getPath(a);
    const pathB = getPath(b);
    const actionA = isExportColumnIncluded(pathA, getDefaultIncluded(a)) ? 0 : 1;
    const actionB = isExportColumnIncluded(pathB, getDefaultIncluded(b)) ? 0 : 1;
    if (actionA !== actionB) return actionA - actionB;
    const stageRank = (path: string, bookingRequired: boolean) => {
      const stage = requirementStage(path, bookingRequired);
      return stage === 'BOOKING' ? 0 : stage === 'TRIP' ? 1 : 2;
    };
    const stageA = stageRank(pathA, getBookingRequired(a));
    const stageB = stageRank(pathB, getBookingRequired(b));
    if (stageA !== stageB) return stageA - stageB;
    return pathA.localeCompare(pathB);
  });
  const sortedMasterDbCols = sortRowsByActionThenRequirement(
    masterDbCols,
    (col) => col.key,
    (col) => col.use_in_export,
    (col) => Boolean(col.service_field_key && form.standard_fields?.[col.service_field_key] === 'REQUIRED'),
  );
  const sortedMasterCustomCols = sortRowsByActionThenRequirement(
    masterCustomCols,
    (col) => `custom_fields.${col.key}`,
    (col) => col.use_in_export,
    (col) => Boolean(form.custom_fields?.some((field) => field.key === col.key && field.required)),
  );

  const visibleServices = services.filter((s) => {
    if (serviceConfig.service_provider) {
      if (s.service_category === 'CARGO' && !serviceConfig.cargo) return false;
      if (s.service_category === 'PASSENGER' && !serviceConfig.passenger) return false;
    }
    return true;
  });

  const createMutation = useMutation({
    mutationFn: (payload: OrganisationServiceCreate) =>
      apiClient<OrganisationService>('/api/v1/services', {
        method: 'POST',
        body: JSON.stringify({
          ...payload,
          name: payload.name.trim(),
          description: payload.description?.trim() || undefined,
          operating_unit_id: payload.operating_unit_id,
          client_id: payload.client_id || undefined,
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['organisation-services'] });
      closeModal();
    },
    onError: (err: Error) => setFormError(err.message),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Partial<OrganisationServiceCreate> }) =>
      apiClient<OrganisationService>(`/api/v1/services/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['organisation-services'] });
      closeModal();
    },
    onError: (err: Error) => setFormError(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      apiClient(`/api/v1/services/${id}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['organisation-services'] }),
  });

  const openCreate = () => {
    setEditing(null);
    const hiddenDefaults = Object.fromEntries(
      masterDbServiceCols.map((col) => [col.service_field_key as string, 'HIDDEN' as StandardFieldRule])
    );
    setForm({
      name: '',
      service_category: defaultCat,
      passenger_export_mode: 'MERGED',
      export_required_columns: [],
      export_excluded_columns: [],
      description: '',
      operating_unit_id: '',
      client_id: '',
      standard_fields: hiddenDefaults,
      custom_fields: [],
      completion_fields: [],
      is_active: true,
    });
    setFormError('');
    setSelectedParentOuId('');
    setIsModalOpen(true);
  };

  const openEdit = (svc: OrganisationService) => {
    setEditing(svc);
    const { rate_card_version: _ignoredRateCardRule, ...cleanStandardFields } = svc.standard_fields || {};
    setForm({
      name: svc.name,
      service_category: svc.service_category,
      passenger_export_mode: svc.passenger_export_mode ?? 'MERGED',
      export_required_columns: svc.export_required_columns ?? [],
      export_excluded_columns: svc.export_excluded_columns ?? [],
      description: svc.description || '',
      operating_unit_id: svc.operating_unit_id || '',
      client_id: svc.client_id || '',
      standard_fields: cleanStandardFields,
      custom_fields: svc.custom_fields || [],
      completion_fields: svc.completion_fields || [],
      is_active: svc.is_active,
    });
    setSelectedParentOuId(getRootOperatingUnitId(operatingUnitMap, svc.operating_unit_id));
    setFormError('');
    setIsModalOpen(true);
  };

  const closeModal = () => {
    setIsModalOpen(false);
    setEditing(null);
    setSelectedParentOuId('');
    setFormError('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = form.name.trim();
    if (!cleanName) {
      setFormError('Service name is required.');
      return;
    }
    if (!form.operating_unit_id) {
      setFormError('Select the operating unit this service belongs to.');
      return;
    }
    if (!form.client_id) {
      setFormError('Select the client this service belongs to.');
      return;
    }
    const duplicate = services.some(
      (s) => s.id !== editing?.id && s.name.trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (duplicate) {
      setFormError(`Service "${cleanName}" already exists.`);
      return;
    }
    if (editing) {
      updateMutation.mutate({
        id: editing.id,
        payload: {
          name: cleanName,
          service_category: form.service_category,
          passenger_export_mode: form.passenger_export_mode ?? 'MERGED',
          export_required_columns: form.export_required_columns ?? [],
          export_excluded_columns: form.export_excluded_columns ?? [],
          description: form.description?.trim() || '',
          operating_unit_id: form.operating_unit_id || undefined,
          client_id: form.client_id || undefined,
          standard_fields: form.standard_fields || {},
          custom_fields: form.custom_fields || [],
          completion_fields: form.completion_fields || [],
          is_active: form.is_active,
        },
      });
    } else {
      createMutation.mutate(form);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Create Services</h1>
          <p className="text-sm text-slate-400">
            Set booking form requirements separately from fields required at trip closeout.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start">
          <button
            type="button"
            onClick={() => setIsMasterSheetOpen(true)}
            className="inline-flex items-center gap-2 rounded-xl border border-navy-600/40 bg-navy-600/10 px-4 py-2.5 text-sm font-semibold text-silver-300 transition hover:bg-navy-600/20"
          >
            <ClipboardList className="h-4 w-4" />
            Configure Master Sheet
          </button>
          <button
            onClick={openCreate}
            className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-navy-800/30 hover:bg-navy-500 transition"
          >
            <Plus className="h-4 w-4" />
            Add Service
          </button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-900/40">
        <table className="w-full text-left text-sm text-slate-300">
          <thead className="border-b border-slate-800 bg-slate-950/80 text-xs font-semibold uppercase tracking-wider text-slate-400">
            <tr>
              <th className="px-5 py-3.5">Service Name</th>
              <th className="px-5 py-3.5">Code</th>
              <th className="px-5 py-3.5">Operating Unit</th>
              <th className="px-5 py-3.5">Client</th>
              <th className="px-5 py-3.5">Category</th>
              <th className="px-5 py-3.5">Description</th>
              <th className="px-5 py-3.5">Status</th>
              <th className="px-5 py-3.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {isLoading ? (
              <tr>
                <td colSpan={8} className="px-5 py-8 text-center text-slate-500">
                  Loading services...
                </td>
              </tr>
            ) : servicesError ? (
              <tr>
                <td colSpan={8} className="px-5 py-12 text-center">
                  <p className="text-sm font-semibold text-rose-300">Could not load services</p>
                  <p className="mt-1 text-xs text-slate-500">{servicesError.message}</p>
                </td>
              </tr>
            ) : visibleServices.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-5 py-12 text-center">
                  <Briefcase className="mx-auto h-8 w-8 text-slate-600 mb-2" />
                  <p className="text-sm font-semibold text-slate-300">No services added yet</p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Click &ldquo;Add Service&rdquo; to create your own booking types (e.g. Airport Transfer, ETS Shuttle, Cold Chain).
                  </p>
                </td>
              </tr>
            ) : (
              visibleServices.map((svc) => (
                <tr key={svc.id} className="hover:bg-slate-800/30 transition">
                  <td className="px-5 py-4 font-semibold text-white">{svc.name}</td>
                  <td className="px-5 py-4 font-mono text-xs text-silver-300">{svc.code}</td>
                  <td className="px-5 py-4 text-xs text-slate-300">
                    {svc.operating_unit_id ? ouNames.get(svc.operating_unit_id) || 'Operating Unit' : 'Unassigned'}
                  </td>
                  <td className="px-5 py-4 text-xs text-slate-300">{svc.client_id ? clientNames.get(svc.client_id) || 'Client' : 'All clients'}</td>
                  <td className="px-5 py-4">
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 text-xs font-medium text-slate-200">
                      {svc.service_category === 'CARGO' ? (
                        <Package className="h-3 w-3 text-amber-300" />
                      ) : (
                        <Users className="h-3 w-3 text-indigo-300" />
                      )}
                      {svc.service_category}
                    </span>
                  </td>
                  <td className="px-5 py-4 text-xs text-slate-400 max-w-xs truncate">
                    {svc.description || '—'}
                  </td>
                  <td className="px-5 py-4">
                    <button
                      type="button"
                      onClick={() =>
                        updateMutation.mutate({ id: svc.id, payload: { is_active: !svc.is_active } })
                      }
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold border transition ${
                        svc.is_active
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                          : 'border-slate-700 bg-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      {svc.is_active && <CheckCircle2 className="h-3 w-3" />}
                      {svc.is_active ? 'Active' : 'Inactive'}
                    </button>
                  </td>
                  <td className="px-5 py-4 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <RowActionsMenu
                        items={[
                        {
                          key: 'edit',
                          label: 'Edit Service',
                          icon: <Pencil className="h-3.5 w-3.5" />,
                          onClick: () => openEdit(svc),
                        },
                        {
                          key: 'delete',
                          label: 'Delete Service',
                          icon: <Trash2 className="h-3.5 w-3.5" />,
                          tone: 'rose',
                          disabled: deleteMutation.isPending,
                          onClick: () => deleteMutation.mutate(svc.id),
                        },
                        ]}
                      />
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <FormModal
        isOpen={isModalOpen}
        onClose={closeModal}
        size="wide"
        title={editing ? 'Edit Service' : 'Add New Service'}
        subtitle="Configure service metadata, operating unit, client assignment, and booking form columns."
        error={formError}
        onSubmit={handleSubmit}
        footer={
          <>
            <button
              type="button"
              onClick={closeModal}
              className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={createMutation.isPending || updateMutation.isPending}
              className="rounded-xl bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition"
            >
              {createMutation.isPending || updateMutation.isPending
                ? 'Saving...'
                : editing
                ? 'Save Changes'
                : 'Add Service'}
            </button>
          </>
        }
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Service Name *</label>
            <input
              type="text"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g. Airport Transfer, ETS Shuttle, Express Cargo"
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
            />
          </div>

          <OperatingUnitSelectFields
            operatingUnits={operatingUnits}
            selectedParentOuId={selectedParentOuId}
            operatingUnitId={form.operating_unit_id || ''}
            onParentChange={setSelectedParentOuId}
            onOperatingUnitChange={(nextOuId) => setForm({ ...form, operating_unit_id: nextOuId })}
            required
            showCreateHint
          />

          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Client *</label>
            <SearchableSelect
              aria-label="Client"
              required
              value={form.client_id || ''}
              onChange={(e) => setForm({ ...form, client_id: e.target.value })}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
            >
              <option value="">Select client...</option>
              {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
            </SearchableSelect>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Category *</label>
            <SearchableSelect
              aria-label="Category"
              value={form.service_category}
              onChange={(e) => setForm({ ...form, service_category: e.target.value as BookingServiceType })}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
            >
              {(!serviceConfig.service_provider || serviceConfig.passenger) && (
                <option value="PASSENGER">Passenger</option>
              )}
              {(!serviceConfig.service_provider || serviceConfig.cargo) && (
                <option value="CARGO">Cargo</option>
              )}
            </SearchableSelect>
          </div>

          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-400 mb-1">Description</label>
            <textarea
              rows={2}
              value={form.description || ''}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Optional details about this service..."
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Select booking columns exclusively from Master Sheet */}
        <div className="space-y-5 rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white">Booking Columns (from Master Sheet)</h3>
              <p className="text-xs text-slate-400">
                Choose whether each field is required when the booking is created or when the trip is completed.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsMasterSheetOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20"
            >
              <ClipboardList className="h-3.5 w-3.5" /> Configure Master Sheet
            </button>
          </div>

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-cyan-400" />
                <h4 className="text-sm font-semibold text-white">
                  Booking Table Database Columns (<span className="font-mono text-cyan-300">bookings</span>)
                </h4>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-[11px] text-slate-400">
                  JSONB columns open below into detailed sub-fields
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const jsonKeys = sortedMasterDbCols.filter((c) => c.db_type === 'JSONB').map((c) => c.key);
                    const allOpen = jsonKeys.every((k) => expandedJsonb[k] !== false);
                    setExpandedJsonb(Object.fromEntries(jsonKeys.map((k) => [k, !allOpen])));
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-cyan-300 hover:bg-slate-800"
                >
                  {sortedMasterDbCols.filter((c) => c.db_type === 'JSONB').every((c) => expandedJsonb[c.key] !== false)
                    ? 'Collapse all JSONB'
                    : 'Expand all JSONB'}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/70">
              <table className="w-full min-w-[1441px] table-fixed text-left text-xs text-slate-300">
                <colgroup>
                  <col className="w-[210px]" />
                  <col className="w-[240px]" />
                  <col className="w-[230px]" />
                  <col className="w-[125px]" />
                  <col className="w-[140px]" />
                  <col className="w-[162px]" />
                  <col className="w-[162px]" />
                  <col className="w-[172px]" />
                </colgroup>
                <thead className="border-b border-slate-800 bg-slate-900/90 text-[11px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5">Main Column Header</th>
                    <th className="px-3 py-2.5">Sub Column Header</th>
                    <th className="px-3 py-2.5">Key / Path</th>
                    <th className="px-3 py-2.5">DB Type</th>
                    <th className="px-3 py-2.5">Export Action</th>
                    <th className="px-3 py-2.5">Allowed Values (Software)</th>
                    <th className="px-3 py-2.5">Not Allowed Values (Software)</th>
                    <th className="px-3 py-2.5 text-right">Requirement</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {sortedMasterDbCols.map((col) => {
                    const isCustomFieldsCol = col.key === 'custom_fields';
                    const subRows = isCustomFieldsCol
                      ? sortedMasterCustomCols.map((cf) => ({
                          key: cf.key,
                          path: `custom_fields.${cf.key}`,
                          label: cf.label || cf.key,
                          data_type: `CUSTOM (${cf.field_type.toUpperCase()})`,
                          group: cf.field_mode === 'CALCULATED' ? 'Calculated (Rate Card)' : 'Custom Booking Field',
                          description: 'Configured in Additional Master Sheet Columns below.',
                          use_in_export: cf.use_in_export,
                          supports_allowed_rules: cf.field_type !== 'boolean' && cf.field_mode !== 'CALCULATED',
                          allowed: cf.allowed,
                          not_allowed: cf.not_allowed,
                        }))
                      : (col.json_fields ?? []);
                    const isJsonb = col.db_type === 'JSONB';
                    const isExpanded = isJsonb && expandedJsonb[col.key] !== false;
                    const fieldKey = col.service_field_key as string | undefined;
                    const rule = fieldKey ? ((form.standard_fields || {})[fieldKey] ?? 'HIDDEN') : null;
                    return (
                      <Fragment key={col.key}>
                        <tr className="hover:bg-slate-900/40">
                          <td className="px-3 py-2 font-medium text-white">
                            <div className="flex items-center gap-1.5">
                              {isJsonb && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedJsonb((prev) => ({
                                      ...prev,
                                      [col.key]: prev[col.key] === false,
                                    }))
                                  }
                                  title={isExpanded ? 'Collapse JSONB details' : 'Open JSONB details'}
                                  className="shrink-0 rounded border border-cyan-500/30 bg-cyan-500/10 p-1 text-cyan-300 hover:bg-cyan-500/20"
                                >
                                  {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                                </button>
                              )}
                              <span className="truncate" title={col.label}>{col.label}</span>
                            </div>
                          </td>
                          <td className="px-3 py-2 text-slate-600">—</td>
                          <td className="px-3 py-2 font-mono text-[11px] text-cyan-300 truncate" title={col.key}>
                            {col.key}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                              {col.db_type}
                              {isJsonb && <span className="text-cyan-300">· {subRows.length} fields</span>}
                            </span>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {isJsonb || isCustomFieldsCol ? (
                              <span className="text-[11px] text-slate-500">Set per sub-field</span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => toggleExportColumn(col.key, col.use_in_export)}
                                className={`min-w-20 rounded-md px-2.5 py-1.5 text-[11px] font-semibold ${
                                  isExportColumnIncluded(col.key, col.use_in_export)
                                    ? 'border border-rose-900/70 bg-rose-950/40 text-rose-300'
                                    : 'border border-emerald-900/70 bg-emerald-950/40 text-emerald-300'
                                }`}
                              >
                                {isExportColumnIncluded(col.key, col.use_in_export) ? 'Exclude' : 'Include'}
                              </button>
                            )}
                          </td>
                          <td className="px-3 py-2 text-[11px]">
                            {col.supports_allowed_rules ? (
                              <span className={col.allowed.length > 0 ? 'text-emerald-300' : 'text-slate-500'}>
                                {col.allowed.length > 0 ? col.allowed.join(', ') : '—'}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-slate-500">
                                <Lock className="h-3 w-3 shrink-0" />
                                <span className="truncate">
                                  {isJsonb ? 'Configured per sub-field below' : `Locked by DB type (${col.db_type})`}
                                </span>
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-[11px]">
                            {col.supports_allowed_rules ? (
                              <span className={col.not_allowed.length > 0 ? 'text-rose-300' : 'text-slate-500'}>
                                {col.not_allowed.length > 0 ? col.not_allowed.join(', ') : '—'}
                              </span>
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {col.db_type === 'JSONB' ? (
                              <span className="text-[11px] font-medium text-cyan-300">Set per sub-field</span>
                            ) : col.service_configurable && fieldKey && rule ? (
                              requirementStageSelect(
                                fieldKey,
                                { label: col.label, type: col.field_type, allowed: col.allowed, not_allowed: col.not_allowed },
                                rule === 'REQUIRED',
                              )
                            ) : isCustomFieldsCol ? (
                              <span className="text-[11px] font-medium text-cyan-300">Per column below</span>
                            ) : col.system_managed ? (
                              <span className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-400">
                                <Lock className="h-3 w-3" />{' '}
                                {col.key === 'rate_card_version_id' ? 'System field · Required' : 'System field'}
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300">
                                Core booking
                              </span>
                            )}
                          </td>
                        </tr>
                        {isExpanded && subRows.length === 0 && isCustomFieldsCol && (
                          <tr className="bg-slate-900/30">
                            <td colSpan={8} className="px-8 py-2 text-[11px] text-slate-500">
                              ↳ No extra columns inside <code className="font-mono text-cyan-300">custom_fields</code> yet — add them via Configure Master Sheet.
                            </td>
                          </tr>
                        )}
                        {isExpanded && sortRowsByActionThenRequirement<(typeof subRows)[number]>(
                          subRows,
                          (field) => field.path,
                          (field) => field.use_in_export,
                          (field) => field.path.startsWith('custom_fields.')
                            ? Boolean(form.custom_fields?.some((configured) => configured.key === field.path.slice('custom_fields.'.length) && configured.required))
                            : form.standard_fields?.[field.path] === 'REQUIRED',
                        ).map((jf) => (
                          <tr key={`${col.key}:${jf.key}`} className="bg-slate-900/35 hover:bg-slate-900/55">
                            <td className="py-2 pl-7 pr-3">
                              <span className="block truncate text-xs text-slate-400" title={col.label}>
                                ↳ {col.label}
                              </span>
                            </td>
                            <td className="px-3 py-2">
                              <div className="text-xs font-medium text-slate-200">{jf.label}</div>
                              {(jf.group || jf.description) && (
                                <div className="mt-1 flex flex-wrap items-start gap-1.5">
                                  {jf.group && (
                                    <span className="shrink-0 rounded border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">
                                      {jf.group}
                                    </span>
                                  )}
                                  {jf.description && (
                                    <span className="text-[11px] leading-snug text-slate-400">
                                      {jf.description}
                                    </span>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-[11px] text-cyan-200/80 truncate" title={jf.path}>
                              {jf.path}
                            </td>
                            <td className="px-3 py-1.5 whitespace-nowrap">
                              <span className="inline-flex items-center rounded border border-cyan-500/20 bg-slate-950 px-2 py-0.5 font-mono text-[10px] text-cyan-300">
                                {jf.data_type}
                              </span>
                            </td>
                            <td className="px-3 py-1.5 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => toggleExportColumn(jf.path, jf.use_in_export)}
                                className={`min-w-20 rounded-md px-2.5 py-1.5 text-[11px] font-semibold ${
                                  isExportColumnIncluded(jf.path, jf.use_in_export)
                                    ? 'border border-rose-900/70 bg-rose-950/40 text-rose-300'
                                    : 'border border-emerald-900/70 bg-emerald-950/40 text-emerald-300'
                                }`}
                              >
                                {isExportColumnIncluded(jf.path, jf.use_in_export) ? 'Exclude' : 'Include'}
                              </button>
                            </td>
                            <td className="px-3 py-1.5 text-[11px]">
                              {isCustomFieldsCol ? (
                                <span className={jf.allowed.length > 0 ? 'text-emerald-300' : 'text-slate-500'}>
                                  {jf.allowed.length > 0 ? jf.allowed.join(', ') : '—'}
                                </span>
                              ) : jf.supports_allowed_rules ? (
                                <span className={jf.allowed.length > 0 ? 'text-emerald-300' : 'text-slate-500'}>
                                  {jf.allowed.length > 0 ? jf.allowed.join(', ') : '—'}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-slate-500">
                                  <Lock className="h-3 w-3 shrink-0" /> Locked by type ({jf.data_type})
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-1.5 text-[11px]">
                              {jf.supports_allowed_rules ? (
                                <span className={jf.not_allowed.length > 0 ? 'text-rose-300' : 'text-slate-500'}>
                                  {jf.not_allowed.length > 0 ? jf.not_allowed.join(', ') : '—'}
                                </span>
                              ) : (
                                <span className="text-slate-600">—</span>
                              )}
                            </td>
                            <td className="px-3 py-1.5 text-right text-[11px] text-slate-500">
                              {isCustomFieldsCol ? (
                                'Configure below'
                              ) : col.service_configurable &&
                                fieldKey &&
                                !('system_managed' in jf && jf.system_managed) &&
                                (!('service_configurable' in jf) || jf.service_configurable !== false) ? (
                                (() => {
                                  const explicitSubRule = (form.standard_fields || {})[jf.path];
                                  const subRule: StandardFieldRule =
                                    explicitSubRule ?? (rule === 'HIDDEN' ? 'HIDDEN' : 'OPTIONAL');
                                  return (
                                    requirementStageSelect(
                                      jf.path,
                                      { label: jf.label, type: 'field_type' in jf ? jf.field_type : 'text', allowed: jf.allowed, not_allowed: jf.not_allowed },
                                      subRule === 'REQUIRED',
                                      fieldKey,
                                    )
                                  );
                                })()
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-400">
                                  <Lock className="h-3 w-3" /> System field
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {masterMergedCols.length > 0 && (
            <div className="space-y-2 border-t border-slate-800 pt-4">
              <div>
                <h4 className="text-sm font-semibold text-white">
                  Merged Export Columns ({masterMergedCols.length})
                </h4>
                <p className="text-[11px] text-slate-400">
                  Combined columns exported as a single CSV column using your chosen separator.
                </p>
              </div>
              <div className="space-y-2">
                {masterMergedCols.map((m) => (
                  <div
                    key={m.key}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/25 bg-slate-950/70 px-3 py-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="font-semibold text-white">{m.label}</div>
                      <div className="font-mono text-[11px] text-slate-400">
                        <span className="text-cyan-300">{m.first_path}</span>
                        <span className="mx-1.5 rounded bg-indigo-500/15 px-1.5 py-0.5 text-indigo-300">
                          {JSON.stringify(m.separator)}
                        </span>
                        <span className="text-cyan-300">{m.second_path}</span>
                      </div>
                    </div>
                    <span className="text-[11px] text-slate-400">
                      {m.hide_source_columns ? 'Source columns hidden in export' : 'Source columns kept in export'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-3 border-t border-slate-800 pt-4">
            <div>
              <h4 className="text-sm font-semibold text-white">
                Additional Master Sheet Columns (<span className="font-mono text-xs text-cyan-300">bookings.custom_fields</span>)
              </h4>
              <p className="text-[11px] text-slate-400">
                Select which additional Master Sheet columns appear on this service&apos;s booking form. Ratecard deciding factors, value storing, and formulas are configured in Master Sheet.
              </p>
            </div>
            {sortedMasterCustomCols.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-800 py-5 text-center text-xs text-slate-500">
                No additional Master Sheet columns defined yet. Use &ldquo;Configure Master Sheet&rdquo; above to add custom booking or calculated columns.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/70">
                <table className="w-full min-w-[1228px] table-fixed text-left text-xs text-slate-300">
                  <colgroup>
                    <col className="w-[260px]" />
                    <col className="w-[230px]" />
                    <col className="w-[125px]" />
                    <col className="w-[140px]" />
                    <col className="w-[162px]" />
                    <col className="w-[162px]" />
                    <col className="w-[149px]" />
                  </colgroup>
                  <thead className="border-b border-slate-800 bg-slate-900/90 text-[11px] uppercase tracking-wider text-slate-400">
                    <tr>
                      <th className="px-3 py-2.5">Column Header</th>
                      <th className="px-3 py-2.5">Key</th>
                      <th className="px-3 py-2.5">Type</th>
                      <th className="px-3 py-2.5">Export Action</th>
                      <th className="px-3 py-2.5">Allowed Values (Software)</th>
                      <th className="px-3 py-2.5">Not Allowed Values (Software)</th>
                      <th className="px-3 py-2.5 text-right">Requirement</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {sortedMasterCustomCols.map((col) => {
                      const existing = ((form.custom_fields || []) as CustomFieldDefinition[]).find((f) => f.key === col.key);
                      const selected = Boolean(existing);
                      const masterRole = col.rate_card_role ?? (col.field_mode === 'CALCULATED' ? 'VALUE_STORING' : 'NONE');
                      const isAutoField = masterRole === 'VALUE_STORING' || masterRole === 'CALCULATE_VALUE';
                      const supportsAllowed = col.field_type !== 'boolean' && !isAutoField;
                      return (
                        <tr key={col.key} className="hover:bg-slate-900/40">
                          <td className="px-3 py-2 font-medium text-white">
                            <span className="block truncate" title={col.label}>{col.label}</span>
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] text-cyan-300 truncate" title={col.key}>
                            {col.key}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span className="inline-flex items-center rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] uppercase text-slate-300">
                              {col.field_type}
                            </span>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => toggleExportColumn(`custom_fields.${col.key}`, col.use_in_export)}
                              className={`min-w-20 rounded-md px-2.5 py-1.5 text-[11px] font-semibold ${
                                isExportColumnIncluded(`custom_fields.${col.key}`, col.use_in_export)
                                  ? 'border border-rose-900/70 bg-rose-950/40 text-rose-300'
                                  : 'border border-emerald-900/70 bg-emerald-950/40 text-emerald-300'
                              }`}
                            >
                              {isExportColumnIncluded(`custom_fields.${col.key}`, col.use_in_export) ? 'Exclude' : 'Include'}
                            </button>
                          </td>
                          <td className="px-3 py-2 text-[11px]">
                            {supportsAllowed ? (
                              <span className={col.allowed.length > 0 ? 'text-emerald-300' : 'text-slate-500'}>
                                {col.allowed.length > 0 ? col.allowed.join(', ') : '—'}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-slate-500">
                                <Lock className="h-3 w-3 shrink-0" />
                                {col.field_type === 'boolean'
                                  ? 'Not used for Yes/No'
                                  : masterRole === 'VALUE_STORING'
                                    ? 'Ratecard Value'
                                    : 'Auto-Calculated'}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-[11px]">
                            {supportsAllowed ? (
                              <span className={col.not_allowed.length > 0 ? 'text-rose-300' : 'text-slate-500'}>
                                {col.not_allowed.length > 0 ? col.not_allowed.join(', ') : '—'}
                              </span>
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {isAutoField ? (
                              <span className="text-[11px] text-slate-500">Calculated field</span>
                            ) : (
                              requirementStageSelect(
                                `custom_fields.${col.key}`,
                                { label: col.label, type: col.field_type, allowed: col.allowed, not_allowed: col.not_allowed },
                                selected && Boolean(existing?.required || existing?.field_mode === 'REQUIRED'),
                              )
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

      </FormModal>

      <MasterSheetModal
        isOpen={isMasterSheetOpen}
        onClose={() => setIsMasterSheetOpen(false)}
        initialCategory={masterSheetCategory}
      />
    </div>
  );
}
