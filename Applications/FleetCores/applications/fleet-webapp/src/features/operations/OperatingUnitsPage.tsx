import React, { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Building, Plus, Search, GitBranch, CornerDownRight, Pencil } from 'lucide-react';
import { apiClient } from '../../lib/api';
import { FormModal } from '../../components/FormModal';

interface OperatingUnit {
  id: string;
  organisation_id: string;
  code: string;
  name: string;
  status: string;
  parent_operating_unit_id?: string | null;
}

type ModalMode = 'create' | 'create-sub' | 'edit';

const EMPTY_FORM = {
  code: '',
  name: '',
  status: 'ACTIVE',
  parent_operating_unit_id: '',
};

export function OperatingUnitsPage() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<ModalMode>('create');
  const [editingUnitId, setEditingUnitId] = useState<string | null>(null);
  const [formError, setFormError] = useState('');
  const [formData, setFormData] = useState(EMPTY_FORM);

  const { data: units = [], isLoading } = useQuery({
    queryKey: ['operating-units'],
    queryFn: () => apiClient<OperatingUnit[]>('/api/v1/operations/operating-units'),
  });

  const unitById = useMemo(() => new Map(units.map((u) => [u.id, u])), [units]);

  const childrenByParent = useMemo(() => {
    const map = new Map<string, OperatingUnit[]>();
    for (const unit of units) {
      if (unit.parent_operating_unit_id && unitById.has(unit.parent_operating_unit_id)) {
        const list = map.get(unit.parent_operating_unit_id) ?? [];
        list.push(unit);
        map.set(unit.parent_operating_unit_id, list);
      }
    }
    return map;
  }, [units, unitById]);

  const getDescendantIds = (rootId: string): Set<string> => {
    const descendants = new Set<string>();
    const stack = [rootId];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const child of childrenByParent.get(current) ?? []) {
        if (!descendants.has(child.id)) {
          descendants.add(child.id);
          stack.push(child.id);
        }
      }
    }
    return descendants;
  };

  const getUnitPathLabel = (unit: OperatingUnit): string => {
    const parts = [`${unit.name} (${unit.code})`];
    const seen = new Set<string>([unit.id]);
    let cursorParentId = unit.parent_operating_unit_id;
    while (cursorParentId && !seen.has(cursorParentId)) {
      seen.add(cursorParentId);
      const parent = unitById.get(cursorParentId);
      if (!parent) break;
      parts.unshift(parent.name);
      cursorParentId = parent.parent_operating_unit_id;
    }
    return parts.join(' / ');
  };

  const resetModal = () => {
    setIsModalOpen(false);
    setEditingUnitId(null);
    setFormData(EMPTY_FORM);
    setFormError('');
  };

  const openCreateModal = () => {
    setModalMode('create');
    setEditingUnitId(null);
    setFormData(EMPTY_FORM);
    setFormError('');
    setIsModalOpen(true);
  };

  const openCreateSubModal = (parentId = '') => {
    setModalMode('create-sub');
    setEditingUnitId(null);
    setFormData({
      code: '',
      name: '',
      status: 'ACTIVE',
      parent_operating_unit_id: parentId || units[0]?.id || '',
    });
    setFormError('');
    setIsModalOpen(true);
  };

  const openEditModal = (unit: OperatingUnit) => {
    setModalMode('edit');
    setEditingUnitId(unit.id);
    setFormData({
      code: unit.code,
      name: unit.name,
      status: unit.status,
      parent_operating_unit_id: unit.parent_operating_unit_id ?? '',
    });
    setFormError('');
    setIsModalOpen(true);
  };

  const createMutation = useMutation({
    mutationFn: (payload: {
      code: string;
      name: string;
      status: string;
      parent_operating_unit_id: string | null;
    }) =>
      apiClient<OperatingUnit>('/api/v1/operations/operating-units', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['operating-units'] });
      resetModal();
    },
    onError: (err: any) => {
      setFormError(err.message || 'Failed to create operating unit');
    },
  });

  const updateMutation = useMutation({
    mutationFn: (vars: {
      id: string;
      payload: {
        code: string;
        name: string;
        status: string;
        parent_operating_unit_id: string | null;
      };
    }) =>
      apiClient<OperatingUnit>(`/api/v1/operations/operating-units/${vars.id}`, {
        method: 'PATCH',
        body: JSON.stringify(vars.payload),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['operating-units'] });
      resetModal();
    },
    onError: (err: any) => {
      setFormError(err.message || 'Failed to update operating unit');
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name.trim() || !formData.code.trim()) {
      setFormError('Code and Name are required');
      return;
    }
    if (modalMode === 'create-sub' && !formData.parent_operating_unit_id) {
      setFormError('Parent Operating Unit is required for a Sub Operating Unit');
      return;
    }
    const payload = {
      code: formData.code.trim().toUpperCase(),
      name: formData.name.trim(),
      status: formData.status,
      parent_operating_unit_id: formData.parent_operating_unit_id || null,
    };
    if (modalMode === 'edit' && editingUnitId) {
      updateMutation.mutate({ id: editingUnitId, payload });
      return;
    }
    createMutation.mutate(payload);
  };

  const normalizedSearch = search.trim().toLowerCase();
  const unitMatches = (u: OperatingUnit): boolean => {
    if (!normalizedSearch) return true;
    return (
      u.name.toLowerCase().includes(normalizedSearch) ||
      u.code.toLowerCase().includes(normalizedSearch)
    );
  };

  const subtreeMatches = (u: OperatingUnit): boolean => {
    if (unitMatches(u)) return true;
    const children = childrenByParent.get(u.id) ?? [];
    return children.some((child) => subtreeMatches(child));
  };

  const topLevelUnits = units.filter(
    (u) => !u.parent_operating_unit_id || !unitById.has(u.parent_operating_unit_id)
  );
  const visibleTopLevelUnits = topLevelUnits.filter((u) => subtreeMatches(u));

  const excludedParentIds = editingUnitId
    ? new Set<string>([editingUnitId, ...getDescendantIds(editingUnitId)])
    : new Set<string>();
  const availableParents = units.filter((u) => !excludedParentIds.has(u.id));

  const renderUnitNode = (unit: OperatingUnit, depth = 0): React.ReactNode => {
    const allChildren = childrenByParent.get(unit.id) ?? [];
    const visibleChildren = normalizedSearch
      ? unitMatches(unit)
        ? allChildren
        : allChildren.filter((c) => subtreeMatches(c))
      : allChildren;
    const parentUnit = unit.parent_operating_unit_id
      ? unitById.get(unit.parent_operating_unit_id)
      : undefined;

    return (
      <div key={unit.id} className={depth > 0 ? 'mt-3 pl-5 border-l border-slate-800' : ''}>
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-5 transition hover:border-slate-700">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                {depth > 0 && <CornerDownRight className="h-4 w-4 text-slate-500" />}
                <h3 className="font-semibold text-white">{unit.name}</h3>
                <span className="rounded-full bg-slate-800 px-2 py-0.5 text-xs font-medium text-slate-300">
                  {unit.code}
                </span>
                {parentUnit && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-navy-600/20 border border-navy-500/30 px-2 py-0.5 text-[11px] font-medium text-silver-300">
                    <GitBranch className="h-3 w-3" />
                    Sub Unit of {parentUnit.name} ({parentUnit.code})
                  </span>
                )}
              </div>
              <div className="mt-2.5 flex items-center gap-3 text-xs text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <GitBranch className="h-3.5 w-3.5" />
                  {allChildren.length} {allChildren.length === 1 ? 'Sub Unit' : 'Sub Units'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => openCreateSubModal(unit.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800"
              >
                <Plus className="h-3.5 w-3.5" />
                Sub Unit
              </button>
              <button
                type="button"
                onClick={() => openEditModal(unit)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-800 px-2.5 py-1 text-xs font-medium text-slate-400 transition hover:border-slate-700 hover:text-white"
              >
                <Pencil className="h-3 w-3" />
                Edit
              </button>
              <div
                className={`rounded-full px-2 py-1 text-xs font-medium ${
                  unit.status === 'ACTIVE'
                    ? 'bg-silver-900/60 text-silver-300 border border-silver-700/30'
                    : 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
                }`}
              >
                {unit.status}
              </div>
            </div>
          </div>
        </div>

        {visibleChildren.map((child) => renderUnitNode(child, depth + 1))}
      </div>
    );
  };

  const isPending = createMutation.isPending || updateMutation.isPending;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <Building className="h-6 w-6 text-silver-400" />
            Operating Units
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Manage your organization&apos;s operating units, branches, and sub operating units.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={units.length === 0}
            onClick={() => openCreateSubModal()}
            title={units.length === 0 ? 'Create an operating unit first' : 'Add a sub operating unit'}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <GitBranch className="h-4 w-4" />
            Add Sub Unit
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-2 rounded-lg bg-navy-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-navy-500"
          >
            <Plus className="h-4 w-4" />
            Add Unit
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/50 p-2">
        <Search className="h-5 w-5 text-slate-400 ml-2" />
        <input
          type="text"
          placeholder="Search by name or code..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="flex-1 bg-transparent px-2 py-1 text-white focus:outline-none"
        />
      </div>

      <div className="space-y-4">
        {isLoading ? (
          <div className="py-12 text-center text-slate-400">Loading units...</div>
        ) : visibleTopLevelUnits.length === 0 ? (
          <div className="py-12 text-center text-slate-400 border border-dashed border-slate-800 rounded-xl">
            No operating units found. Add one to get started.
          </div>
        ) : (
          visibleTopLevelUnits.map((unit) => renderUnitNode(unit))
        )}
      </div>

      <FormModal
        isOpen={isModalOpen}
        onClose={resetModal}
        size="compact"
        title={
          modalMode === 'edit'
            ? 'Edit Operating Unit'
            : modalMode === 'create-sub'
            ? 'Add Sub Operating Unit'
            : 'Add Operating Unit'
        }
        subtitle={
          modalMode === 'edit'
            ? 'Update operating unit details or parent assignment.'
            : modalMode === 'create-sub'
            ? 'Create a sub operating unit nested under a parent unit.'
            : 'Create a regional branch or dispatch hub.'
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
                ? modalMode === 'edit'
                  ? 'Saving...'
                  : 'Creating...'
                : modalMode === 'edit'
                ? 'Save Changes'
                : modalMode === 'create-sub'
                ? 'Create Sub Unit'
                : 'Create Unit'}
            </button>
          </>
        }
      >
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">
            Parent Operating Unit {modalMode === 'create-sub' ? '*' : '(Optional)'}
          </label>
          <select
            aria-label="Parent Operating Unit"
            required={modalMode === 'create-sub'}
            value={formData.parent_operating_unit_id}
            onChange={(e) =>
              setFormData({ ...formData, parent_operating_unit_id: e.target.value })
            }
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
          >
            {modalMode !== 'create-sub' && (
              <option value="">None (Top-Level Operating Unit)</option>
            )}
            {modalMode === 'create-sub' && (
              <option value="">Select parent operating unit...</option>
            )}
            {availableParents.map((ou) => (
              <option key={ou.id} value={ou.id}>
                {getUnitPathLabel(ou)}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">Unit Code</label>
          <input
            type="text"
            value={formData.code}
            onChange={(e) => setFormData({ ...formData, code: e.target.value.toUpperCase() })}
            placeholder={modalMode === 'create-sub' ? 'e.g. MUM-SUB-01' : 'e.g. MUM-01'}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">Unit Name</label>
          <input
            type="text"
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            placeholder={modalMode === 'create-sub' ? 'e.g. Mumbai Airport Zone' : 'e.g. Mumbai HQ'}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
          />
        </div>

        {modalMode === 'edit' && (
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Status</label>
            <select
              aria-label="Unit Status"
              value={formData.status}
              onChange={(e) => setFormData({ ...formData, status: e.target.value })}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
            >
              <option value="ACTIVE">ACTIVE</option>
              <option value="INACTIVE">INACTIVE</option>
              <option value="ARCHIVED">ARCHIVED</option>
            </select>
          </div>
        )}
      </FormModal>
    </div>
  );
}
