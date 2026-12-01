import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Briefcase,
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
import { BookingFieldSchemaEditor } from '../../components/BookingFieldSchemaEditor';
import { FormModal } from '../../components/FormModal';
import { SERVICE_BOOKING_FIELD_KEYS, SERVICE_BOOKING_FIELD_GROUPS, type CustomFieldDefinition } from '../booking-field-schemas/api';
import type {
  BookingServiceType,
  OrganisationService,
  OrganisationServiceCreate,
} from '../../types';

export function OurServicesPage() {
  const queryClient = useQueryClient();
  const { authMe } = useAuth();
  const runtime = useApplicationRuntime();
  const serviceConfig = resolveServiceConfig(runtime, authMe?.workspace_type);

  const defaultCat: BookingServiceType = serviceConfig.passenger ? 'PASSENGER' : 'CARGO';

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editing, setEditing] = useState<OrganisationService | null>(null);
  const [formError, setFormError] = useState('');
  const [form, setForm] = useState<OrganisationServiceCreate>({
    name: '',
    service_category: defaultCat,
    description: '',
    client_id: '',
    standard_fields: {},
    custom_fields: [],
    is_active: true,
  });

  const { data: services = [], isLoading } = useQuery({
    queryKey: ['organisation-services'],
    queryFn: () => apiClient<OrganisationService[]>('/api/v1/services'),
  });
  const { data: clients = [] } = useQuery({
    queryKey: ['service-clients'],
    queryFn: () => apiClient<{ id: string; name: string }[]>('/api/v1/crm/clients'),
  });
  const clientNames = new Map(clients.map((client) => [client.id, client.name]));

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
    setForm({ name: '', service_category: defaultCat, description: '', client_id: '', standard_fields: {}, custom_fields: [], is_active: true });
    setFormError('');
    setIsModalOpen(true);
  };

  const openEdit = (svc: OrganisationService) => {
    setEditing(svc);
    setForm({
      name: svc.name,
      service_category: svc.service_category,
      description: svc.description || '',
      client_id: svc.client_id || '',
      standard_fields: svc.standard_fields || {},
      custom_fields: svc.custom_fields || [],
      is_active: svc.is_active,
    });
    setFormError('');
    setIsModalOpen(true);
  };

  const closeModal = () => {
    setIsModalOpen(false);
    setEditing(null);
    setFormError('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = form.name.trim();
    if (!cleanName) {
      setFormError('Service name is required.');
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
            Define your own transport service types. Active services appear in the Booking Type dropdown.
          </p>
        </div>
        <button
          onClick={openCreate}
          className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-navy-800/30 hover:bg-navy-500 transition self-start"
        >
          <Plus className="h-4 w-4" />
          Add Service
        </button>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-900/40">
        <table className="w-full text-left text-sm text-slate-300">
          <thead className="border-b border-slate-800 bg-slate-950/80 text-xs font-semibold uppercase tracking-wider text-slate-400">
            <tr>
              <th className="px-5 py-3.5">Service Name</th>
              <th className="px-5 py-3.5">Code</th>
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
                <td colSpan={7} className="px-5 py-8 text-center text-slate-500">
                  Loading services...
                </td>
              </tr>
            ) : visibleServices.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-5 py-12 text-center">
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
        subtitle="Configure service metadata, client assignment, and booking form columns."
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
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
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
            <label className="block text-xs font-medium text-slate-400 mb-1">Client *</label>
            <select
              required
              value={form.client_id || ''}
              onChange={(e) => setForm({ ...form, client_id: e.target.value })}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
            >
              <option value="">Select client...</option>
              {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Category *</label>
            <select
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
            </select>
          </div>

          <div className="md:col-span-3">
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

        <BookingFieldSchemaEditor
          fieldsOnly
          title="Service Booking Form Builder"
          subtitle="Build the booking form for this service: choose which existing sections are required, optional, or hidden, then add service-specific fields."
          standardFieldKeys={SERVICE_BOOKING_FIELD_KEYS}
          standardFieldGroups={SERVICE_BOOKING_FIELD_GROUPS}
          value={{
            schema_name: 'service_columns',
            preset_type: 'CUSTOM',
            standard_fields: form.standard_fields || {},
            custom_fields: (form.custom_fields || []) as CustomFieldDefinition[],
          }}
          onChange={(next) => setForm({
            ...form,
            standard_fields: next.standard_fields,
            custom_fields: next.custom_fields,
          })}
        />
      </FormModal>
    </div>
  );
}
