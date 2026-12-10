import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Clock,
  Link2,
  Pencil,
  Plus,
  Search,
  Trash2,
  Truck,
  Unlink,
  User,
} from 'lucide-react';
import { apiClient } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import type { Driver, Vehicle, VehicleDriverAssignment } from '../../types';
import { SearchableSelect } from '../../components/SearchableSelect';

type TabMode = 'active' | 'all';
type ModalMode = 'create' | 'edit' | 'end';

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
        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center gap-2 rounded-lg bg-navy-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-navy-500"
        >
          <Plus className="h-4 w-4" />
          Assign Vehicle &amp; Driver
        </button>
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
    </div>
  );
}
