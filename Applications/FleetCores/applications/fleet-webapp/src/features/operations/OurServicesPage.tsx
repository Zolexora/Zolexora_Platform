import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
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
import { apiClient } from '../../lib/api';
import { useAuth } from '../auth/useAuth';
import { useApplicationRuntime } from '../../providers/ApplicationRuntimeProvider';
import { resolveServiceConfig } from '../../lib/serviceConfig';
import { FormModal } from '../../components/FormModal';
import { MasterSheetModal } from '../../components/MasterSheetModal';
import {
  getMasterSheet,
  type CustomFieldDefinition,
  type StandardFieldRule,
} from '../booking-field-schemas/api';
import type {
  BookingServiceType,
  OrganisationService,
  OrganisationServiceCreate,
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
    description: '',
    operating_unit_id: '',
    client_id: '',
    standard_fields: {},
    custom_fields: [],
    is_active: true,
  });

  const { data: services = [], isLoading } = useQuery({
    queryKey: ['organisation-services'],
    queryFn: () => apiClient<OrganisationService[]>('/api/v1/services'),
  });
  const { data: operatingUnits = [] } = useQuery({
    queryKey: ['operating-units'],
    queryFn: () =>
      apiClient<{
        id: string;
        code: string;
        name: string;
        status: string;
        parent_operating_unit_id?: string | null;
      }[]>('/api/v1/operations/operating-units'),
  });
  const { data: clients = [] } = useQuery({
    queryKey: ['service-clients'],
    queryFn: () => apiClient<{ id: string; name: string }[]>('/api/v1/crm/clients'),
  });
  const masterSheetCategory = form.service_category === 'CARGO' ? 'CARGO' : 'PASSENGER';
  const { data: masterSheet } = useQuery({
    queryKey: ['master-sheet', masterSheetCategory],
    queryFn: () => getMasterSheet(masterSheetCategory),
  });
  const clientNames = new Map(clients.map((client) => [client.id, client.name]));
  const operatingUnitMap = new Map(operatingUnits.map((ou) => [ou.id, ou]));
  const formatOperatingUnitLabel = (ouId: string): string => {
    const ou = operatingUnitMap.get(ouId);
    if (!ou) return 'Operating Unit';
    const parts = [`${ou.name} (${ou.code})`];
    const seen = new Set([ou.id]);
    let parentId = ou.parent_operating_unit_id;
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = operatingUnitMap.get(parentId);
      if (!parent) break;
      parts.unshift(parent.name);
      parentId = parent.parent_operating_unit_id;
    }
    return parts.join(' / ');
  };
  const ouNames = new Map(operatingUnits.map((ou) => [ou.id, formatOperatingUnitLabel(ou.id)]));
  const activeOperatingUnits = operatingUnits.filter((ou) => ou.status === 'ACTIVE');
  const activeOuById = new Map(activeOperatingUnits.map((ou) => [ou.id, ou]));
  const rootOperatingUnits = activeOperatingUnits.filter(
    (ou) => !ou.parent_operating_unit_id || !activeOuById.has(ou.parent_operating_unit_id),
  );
  const getRootOperatingUnitId = (ouId?: string | null): string => {
    if (!ouId) return '';
    let cursor = operatingUnitMap.get(ouId);
    const seen = new Set<string>();
    while (cursor?.parent_operating_unit_id && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      const parent = operatingUnitMap.get(cursor.parent_operating_unit_id);
      if (!parent) break;
      cursor = parent;
    }
    return cursor?.id || ouId;
  };
  const subUnitOptions = (() => {
    if (!selectedParentOuId) return [];
    const childrenMap = new Map<string, typeof activeOperatingUnits>();
    for (const ou of activeOperatingUnits) {
      if (ou.parent_operating_unit_id && activeOuById.has(ou.parent_operating_unit_id)) {
        const list = childrenMap.get(ou.parent_operating_unit_id) ?? [];
        list.push(ou);
        childrenMap.set(ou.parent_operating_unit_id, list);
      }
    }
    const collected: Array<{ id: string; label: string }> = [];
    const visit = (parentId: string, prefixParts: string[]) => {
      for (const child of childrenMap.get(parentId) ?? []) {
        const nextParts = [...prefixParts, child.name];
        collected.push({
          id: child.id,
          label: `${nextParts.join(' / ')} (${child.code})`,
        });
        visit(child.id, nextParts);
      }
    };
    visit(selectedParentOuId, []);
    return collected;
  })();

  const masterDbCols = (masterSheet?.columns ?? []).filter((col) => col.source === 'DATABASE' && col.key !== 'custom_fields');
  const masterDbServiceCols = masterDbCols.filter(
    (col) => col.service_configurable && col.service_field_key
  );
  const masterCustomCols = (masterSheet?.columns ?? []).filter((col) => col.source === 'CUSTOM');
  const masterMergedCols = masterSheet?.merged_columns ?? [];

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
      description: '',
      operating_unit_id: '',
      client_id: '',
      standard_fields: hiddenDefaults,
      custom_fields: [],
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
      description: svc.description || '',
      operating_unit_id: svc.operating_unit_id || '',
      client_id: svc.client_id || '',
      standard_fields: cleanStandardFields,
      custom_fields: svc.custom_fields || [],
      is_active: svc.is_active,
    });
    setSelectedParentOuId(getRootOperatingUnitId(svc.operating_unit_id));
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
          description: form.description?.trim() || '',
          operating_unit_id: form.operating_unit_id || undefined,
          client_id: form.client_id || undefined,
          standard_fields: form.standard_fields || {},
          custom_fields: form.custom_fields || [],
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
            Select which Master Sheet columns each service needs for its bookings.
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
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        onClick={() => openEdit(svc)}
                        className="rounded bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white transition"
                        title="Edit service"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => deleteMutation.mutate(svc.id)}
                        disabled={deleteMutation.isPending}
                        className="rounded bg-rose-500/10 p-1.5 text-rose-400 hover:bg-rose-500/20 transition"
                        title="Delete service"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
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

          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Operating Unit *</label>
            <SearchableSelect
              aria-label="Operating Unit"
              required
              value={selectedParentOuId}
              onChange={(e) => {
                const nextParentId = e.target.value;
                setSelectedParentOuId(nextParentId);
                setForm({ ...form, operating_unit_id: nextParentId });
              }}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
            >
              <option value="">Select operating unit...</option>
              {rootOperatingUnits.map((ou) => (
                <option key={ou.id} value={ou.id}>
                  {ou.name} ({ou.code})
                </option>
              ))}
            </SearchableSelect>
            {rootOperatingUnits.length === 0 && (
              <p className="mt-1 text-[11px] text-amber-300">
                No active operating units found.{' '}
                <Link to="/orgprofile/operating-units" className="underline hover:text-amber-200">
                  Create an operating unit first
                </Link>
                .
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">
              Sub Operating Unit (Optional)
            </label>
            <SearchableSelect
              aria-label="Sub Operating Unit"
              disabled={!selectedParentOuId || subUnitOptions.length === 0}
              value={
                form.operating_unit_id && form.operating_unit_id !== selectedParentOuId
                  ? form.operating_unit_id
                  : ''
              }
              onChange={(e) => {
                const subId = e.target.value;
                setForm({
                  ...form,
                  operating_unit_id: subId || selectedParentOuId,
                });
              }}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
            >
              <option value="">
                {!selectedParentOuId
                  ? 'Select an operating unit first...'
                  : subUnitOptions.length === 0
                  ? 'No sub units under selected unit'
                  : 'None — use main operating unit'}
              </option>
              {subUnitOptions.map((sub) => (
                <option key={sub.id} value={sub.id}>
                  {sub.label}
                </option>
              ))}
            </SearchableSelect>
          </div>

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
                Choose which Master Sheet columns are Hidden, Optional, or Required for this service’s bookings. Column definitions can only be changed in Master Sheet.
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
                    const jsonKeys = masterDbCols.filter((c) => c.db_type === 'JSONB').map((c) => c.key);
                    const allOpen = jsonKeys.every((k) => expandedJsonb[k] !== false);
                    setExpandedJsonb(Object.fromEntries(jsonKeys.map((k) => [k, !allOpen])));
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-cyan-300 hover:bg-slate-800"
                >
                  {masterDbCols.filter((c) => c.db_type === 'JSONB').every((c) => expandedJsonb[c.key] !== false)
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
                    <th className="px-3 py-2.5">Use in Export Sheet</th>
                    <th className="px-3 py-2.5">Allowed Values (Software)</th>
                    <th className="px-3 py-2.5">Not Allowed Values (Software)</th>
                    <th className="px-3 py-2.5 text-right">Booking Requirement</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {masterDbCols.map((col) => {
                    const isCustomFieldsCol = col.key === 'custom_fields';
                    const subRows = isCustomFieldsCol
                      ? masterCustomCols.map((cf) => ({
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
                            <span
                              className={`inline-flex items-center rounded-lg border px-2 py-0.5 text-xs font-semibold ${
                                col.use_in_export
                                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                  : 'border-slate-700 bg-slate-900 text-slate-400'
                              }`}
                            >
                              {col.use_in_export ? 'Yes' : 'No'}
                            </span>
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
                            {col.service_configurable && fieldKey && rule ? (
                              <SearchableSelect
                                aria-label={`${col.label} Booking Requirement`}
                                value={rule}
                                onChange={(e) => {
                                  const nextRule = e.target.value as StandardFieldRule;
                                  const nextFields: Record<string, StandardFieldRule> = {
                                    ...(form.standard_fields || {}),
                                    [fieldKey]: nextRule,
                                  };
                                  for (const jf of col.json_fields ?? []) {
                                    if (jf.system_managed || jf.service_configurable === false) continue;
                                    if (nextRule === 'HIDDEN') {
                                      delete nextFields[jf.path];
                                    } else if (nextFields[jf.path] === 'HIDDEN') {
                                      delete nextFields[jf.path];
                                    }
                                  }
                                  setForm({ ...form, standard_fields: nextFields });
                                }}
                                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-white"
                              >
                                <option value="HIDDEN">Hidden</option>
                                <option value="OPTIONAL">Optional</option>
                                <option value="REQUIRED">Required</option>
                              </SearchableSelect>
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
                        {isExpanded && subRows.map((jf) => (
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
                              <span
                                className={`inline-flex items-center rounded-lg border px-2 py-0.5 text-xs font-semibold ${
                                  jf.use_in_export
                                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                    : 'border-slate-700 bg-slate-900 text-slate-400'
                                }`}
                              >
                                {jf.use_in_export ? 'Yes' : 'No'}
                              </span>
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
                                  const isCoreRouteAddr =
                                    jf.path === 'route_info.passengers[].pickup_address' ||
                                    jf.path === 'route_info.passengers[].drop_address' ||
                                    jf.path === 'route_info.cargo_items[].pickup_address' ||
                                    jf.path === 'route_info.cargo_items[].drop_address';
                                  const explicitSubRule = (form.standard_fields || {})[jf.path];
                                  const subRule: StandardFieldRule =
                                    explicitSubRule ?? (rule === 'HIDDEN' ? 'HIDDEN' : rule === 'REQUIRED' && isCoreRouteAddr ? 'REQUIRED' : 'OPTIONAL');
                                  return (
                                    <SearchableSelect
                                      aria-label={`${jf.label} Booking Requirement`}
                                      value={subRule}
                                      onChange={(e) => {
                                        const nextSubRule = e.target.value as StandardFieldRule;
                                        const nextFields: Record<string, StandardFieldRule> = {
                                          ...(form.standard_fields || {}),
                                          [jf.path]: nextSubRule,
                                        };
                                        if (nextSubRule !== 'HIDDEN' && (!rule || rule === 'HIDDEN')) {
                                          nextFields[fieldKey] = 'OPTIONAL';
                                        }
                                        setForm({ ...form, standard_fields: nextFields });
                                      }}
                                      className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-white"
                                    >
                                      <option value="HIDDEN">Hidden</option>
                                      <option value="OPTIONAL">Optional</option>
                                      <option value="REQUIRED">Required</option>
                                    </SearchableSelect>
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
            {masterCustomCols.length === 0 ? (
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
                      <th className="px-3 py-2.5">Use in Export Sheet</th>
                      <th className="px-3 py-2.5">Allowed Values (Software)</th>
                      <th className="px-3 py-2.5">Not Allowed Values (Software)</th>
                      <th className="px-3 py-2.5 text-right">Booking Requirement</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {masterCustomCols.map((col) => {
                      const existing = ((form.custom_fields || []) as CustomFieldDefinition[]).find((f) => f.key === col.key);
                      const selected = Boolean(existing);
                      const masterRole = col.rate_card_role ?? (col.field_mode === 'CALCULATED' ? 'VALUE_STORING' : 'NONE');
                      const isAutoField = masterRole === 'VALUE_STORING' || masterRole === 'CALCULATE_VALUE';
                      const currentMode = existing?.field_mode ?? (existing?.required ? 'REQUIRED' : 'OPTIONAL');
                      const supportsAllowed = col.field_type !== 'boolean' && !isAutoField;
                      const setCustomRequirement = (next: 'HIDDEN' | 'OPTIONAL' | 'REQUIRED' | 'AUTO') => {
                        const current = (form.custom_fields || []) as CustomFieldDefinition[];
                        if (next === 'HIDDEN') {
                          setForm({ ...form, custom_fields: current.filter((f) => f.key !== col.key) });
                          return;
                        }
                        const fieldMode: CustomFieldDefinition['field_mode'] =
                          next === 'AUTO'
                            ? masterRole === 'VALUE_STORING'
                              ? 'CALCULATED'
                              : 'OPTIONAL'
                            : next;
                        const nextDef: CustomFieldDefinition = {
                          key: col.key,
                          label: col.label,
                          type: col.field_type,
                          required: next === 'REQUIRED',
                          field_mode: fieldMode,
                          rate_card_role: masterRole,
                          calculation_formula: col.calculation_formula ?? null,
                          use_in_export: col.use_in_export,
                          allowed: col.allowed,
                          not_allowed: col.not_allowed,
                        };
                        const exists = current.some((f) => f.key === col.key);
                        setForm({
                          ...form,
                          custom_fields: exists
                            ? current.map((f) => (f.key === col.key ? nextDef : f))
                            : [...current, nextDef],
                        });
                      };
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
                            <span
                              className={`inline-flex items-center rounded-lg border px-2 py-0.5 text-xs font-semibold ${
                                col.use_in_export
                                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                                  : 'border-slate-700 bg-slate-900 text-slate-400'
                              }`}
                            >
                              {col.use_in_export ? 'Yes' : 'No'}
                            </span>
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
                              <SearchableSelect
                                aria-label={`${col.label} Booking Requirement`}
                                value={selected ? 'AUTO' : 'HIDDEN'}
                                onChange={(e) => setCustomRequirement(e.target.value as 'HIDDEN' | 'AUTO')}
                                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-white"
                              >
                                <option value="HIDDEN">Hidden</option>
                                <option value="AUTO">
                                  {masterRole === 'VALUE_STORING' ? 'Auto (Ratecard)' : 'Auto (Formula)'}
                                </option>
                              </SearchableSelect>
                            ) : (
                              <SearchableSelect
                                aria-label={`${col.label} Booking Requirement`}
                                value={!selected ? 'HIDDEN' : currentMode === 'REQUIRED' ? 'REQUIRED' : 'OPTIONAL'}
                                onChange={(e) =>
                                  setCustomRequirement(e.target.value as 'HIDDEN' | 'OPTIONAL' | 'REQUIRED')
                                }
                                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-white"
                              >
                                <option value="HIDDEN">Hidden</option>
                                <option value="OPTIONAL">Optional</option>
                                <option value="REQUIRED">Required</option>
                              </SearchableSelect>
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
