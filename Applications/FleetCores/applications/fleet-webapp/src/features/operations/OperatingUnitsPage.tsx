import React, { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Building, Plus, Search, GitBranch, CornerDownRight, Pencil, Users, Trash2 } from 'lucide-react';
import { apiClient } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { listCentralMembers, type CentralMember } from '../../lib/authServiceApi';
import { useAuth } from '../auth/useAuth';
import type { OperatingUnitMember } from '../../types';
import { SearchableSelect } from '../../components/SearchableSelect';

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
  const { zolexoraOrgId } = useAuth();
  const [search, setSearch] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<ModalMode>('create');
  const [editingUnitId, setEditingUnitId] = useState<string | null>(null);
  const [formError, setFormError] = useState('');
  const [formData, setFormData] = useState(EMPTY_FORM);
  const [managingMembersUnit, setManagingMembersUnit] = useState<OperatingUnit | null>(null);
  const [selectedMemberId, setSelectedMemberId] = useState('');
  const [modalMemberId, setModalMemberId] = useState('');
  const [pendingMemberIds, setPendingMemberIds] = useState<string[]>([]);
  const [memberError, setMemberError] = useState('');

  const { data: units = [], isLoading } = useQuery({
    queryKey: ['operating-units'],
    queryFn: () => apiClient<OperatingUnit[]>('/api/v1/operations/operating-units'),
  });

  const { data: unitMembers = [] } = useQuery({
    queryKey: ['operating-unit-members'],
    queryFn: () => apiClient<OperatingUnitMember[]>('/api/v1/operations/operating-units/members'),
  });

  const { data: centralMembers = [] } = useQuery({
    queryKey: ['central-members', zolexoraOrgId],
    queryFn: () => listCentralMembers(zolexoraOrgId!),
    enabled: Boolean(zolexoraOrgId),
  });

  const membersByUnit = useMemo(() => {
    const map = new Map<string, OperatingUnitMember[]>();
    for (const row of unitMembers) {
      const list = map.get(row.operating_unit_id) ?? [];
      list.push(row);
      map.set(row.operating_unit_id, list);
    }
    return map;
  }, [unitMembers]);

  const centralMemberById = useMemo(
    () => new Map(centralMembers.map((m) => [m.id, m])),
    [centralMembers],
  );

  const staffCentralMembers = useMemo(
    () =>
      centralMembers.filter((m) => {
        if (m.status !== 'active') return false;
        const keys = new Set((m.roles ?? []).map((r) => r.key?.toLowerCase()));
        // Skip pure portal roles (drivers, vendors, clients are exempt from OU scoping)
        const onlyPortalRole =
          keys.size > 0 &&
          Array.from(keys).every((k) => k === 'driver' || k === 'vendor' || k === 'client');
        return !onlyPortalRole;
      }),
    [centralMembers],
  );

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
    setModalMemberId('');
    setPendingMemberIds([]);
    setMemberError('');
  };

  const openCreateModal = () => {
    setModalMode('create');
    setEditingUnitId(null);
    setFormData(EMPTY_FORM);
    setFormError('');
    setModalMemberId('');
    setPendingMemberIds([]);
    setMemberError('');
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
    setModalMemberId('');
    setPendingMemberIds([]);
    setMemberError('');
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
    setModalMemberId('');
    setPendingMemberIds([]);
    setMemberError('');
    setIsModalOpen(true);
  };

  const addUnitMemberRequest = (ouId: string, member: CentralMember) =>
    apiClient<OperatingUnitMember>(`/api/v1/operations/operating-units/${ouId}/members`, {
      method: 'POST',
      body: JSON.stringify({
        member_id: member.id,
        user_id: member.user_id || member.id,
        zolexora_id: member.zolexora_id || null,
        member_name: member.display_name || member.legal_name || member.email || member.zolexora_id,
        member_email: member.email || null,
      }),
    });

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
    onSuccess: async (createdUnit) => {
      if (pendingMemberIds.length > 0) {
        const toAssign = pendingMemberIds
          .map((id) => centralMemberById.get(id))
          .filter((m): m is CentralMember => Boolean(m));
        await Promise.allSettled(
          toAssign.map((member) => addUnitMemberRequest(createdUnit.id, member)),
        );
        queryClient.invalidateQueries({ queryKey: ['operating-unit-members'] });
      }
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

  const addMemberMutation = useMutation({
    mutationFn: ({ ouId, member }: { ouId: string; member: CentralMember }) =>
      addUnitMemberRequest(ouId, member),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['operating-unit-members'] });
      setSelectedMemberId('');
      setModalMemberId('');
      setMemberError('');
    },
    onError: (err: any) => {
      setMemberError(err.message || 'Failed to add member to operating unit');
    },
  });

  const removeMemberMutation = useMutation({
    mutationFn: ({ ouId, memberId }: { ouId: string; memberId: string }) =>
      apiClient<void>(`/api/v1/operations/operating-units/${ouId}/members/${memberId}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['operating-unit-members'] });
      setMemberError('');
    },
    onError: (err: any) => {
      setMemberError(err.message || 'Failed to remove member from operating unit');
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
    const assignedMembers = membersByUnit.get(unit.id) ?? [];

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
              <div className="mt-2.5 flex flex-wrap items-center gap-3 text-xs text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <GitBranch className="h-3.5 w-3.5" />
                  {allChildren.length} {allChildren.length === 1 ? 'Sub Unit' : 'Sub Units'}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5" />
                  {assignedMembers.length} {assignedMembers.length === 1 ? 'Member' : 'Members'}
                </span>
              </div>
              {assignedMembers.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {assignedMembers.map((am) => {
                    const central = centralMemberById.get(am.member_id);
                    const label =
                      central?.display_name ||
                      am.member_name ||
                      am.zolexora_id ||
                      am.member_email ||
                      am.member_id.slice(0, 8);
                    return (
                      <span
                        key={am.id}
                        className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800/70 px-2.5 py-0.5 text-[11px] text-slate-200"
                      >
                        {label}
                        <button
                          type="button"
                          title={`Remove ${label}`}
                          onClick={() =>
                            removeMemberMutation.mutate({ ouId: unit.id, memberId: am.member_id })
                          }
                          className="ml-0.5 text-slate-400 hover:text-rose-400"
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setManagingMembersUnit(unit);
                  setSelectedMemberId('');
                  setMemberError('');
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-navy-600/40 bg-navy-600/15 px-2.5 py-1 text-xs font-medium text-silver-200 transition hover:bg-navy-600/30"
              >
                <Users className="h-3.5 w-3.5" />
                Members ({assignedMembers.length})
              </button>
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
          <SearchableSelect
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
          </SearchableSelect>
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
            <SearchableSelect
              aria-label="Unit Status"
              value={formData.status}
              onChange={(e) => setFormData({ ...formData, status: e.target.value })}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
            >
              <option value="ACTIVE">ACTIVE</option>
              <option value="INACTIVE">INACTIVE</option>
              <option value="ARCHIVED">ARCHIVED</option>
            </SearchableSelect>
          </div>
        )}

        <div className="border-t border-slate-800 pt-4 space-y-3">
          <div>
            <div className="text-xs font-semibold text-white">Unit Members</div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Restrict selected staff members to operations within this unit (and its sub units). Drivers, Vehicles, Clients &amp; Vendors are never restricted.
            </p>
          </div>

          {memberError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {memberError}
            </div>
          )}

          {(() => {
            const currentAssigned =
              modalMode === 'edit' && editingUnitId
                ? (membersByUnit.get(editingUnitId) ?? []).map((am) => {
                    const cm = centralMemberById.get(am.member_id);
                    return {
                      key: am.id,
                      memberId: am.member_id,
                      name: cm?.display_name || am.member_name || am.zolexora_id || am.member_id,
                      zolexoraId: cm?.zolexora_id || am.zolexora_id || '',
                      sub: cm?.roles?.map((r) => r.name).join(', ') || am.member_email || 'Organisation Member',
                    };
                  })
                : pendingMemberIds.map((mid) => {
                    const cm = centralMemberById.get(mid);
                    return {
                      key: mid,
                      memberId: mid,
                      name: cm?.display_name || cm?.email || cm?.zolexora_id || mid,
                      zolexoraId: cm?.zolexora_id || '',
                      sub: cm?.roles?.map((r) => r.name).join(', ') || cm?.email || 'Organisation Member',
                    };
                  });
            const assignedIdSet = new Set(currentAssigned.map((x) => x.memberId));
            const eligibleOptions = staffCentralMembers.filter((cm) => !assignedIdSet.has(cm.id));

            return (
              <>
                <div className="flex items-end gap-2">
                  <div className="flex-1">
                    <label className="block text-xs font-medium text-slate-400 mb-1">
                      Add Member to Unit
                    </label>
                    <SearchableSelect
                      aria-label="Add Member to Unit"
                      value={modalMemberId}
                      onChange={(e) => setModalMemberId(e.target.value)}
                      className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
                    >
                      <option value="">
                        {eligibleOptions.length === 0 ? 'No more staff members available' : 'Select staff member...'}
                      </option>
                      {eligibleOptions.map((cm) => {
                        const roleLabel = cm.roles?.map((r) => r.name).join(', ');
                        return (
                          <option key={cm.id} value={cm.id}>
                            {cm.display_name || cm.email || cm.zolexora_id} ({cm.zolexora_id})
                            {roleLabel ? ` — ${roleLabel}` : ''}
                          </option>
                        );
                      })}
                    </SearchableSelect>
                  </div>
                  <button
                    type="button"
                    disabled={!modalMemberId || addMemberMutation.isPending}
                    onClick={() => {
                      if (!modalMemberId) return;
                      if (modalMode === 'edit' && editingUnitId) {
                        const picked = staffCentralMembers.find((m) => m.id === modalMemberId);
                        if (!picked) {
                          setMemberError('Please select a valid organisation member');
                          return;
                        }
                        addMemberMutation.mutate({ ouId: editingUnitId, member: picked });
                      } else {
                        if (!pendingMemberIds.includes(modalMemberId)) {
                          setPendingMemberIds((prev) => [...prev, modalMemberId]);
                        }
                        setModalMemberId('');
                      }
                    }}
                    className="rounded-xl border border-navy-500/40 bg-navy-600/20 px-3.5 py-2 text-sm font-semibold text-white hover:bg-navy-600/40 transition disabled:opacity-50"
                  >
                    {addMemberMutation.isPending ? 'Adding...' : 'Add Member'}
                  </button>
                </div>

                {currentAssigned.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-800 p-3 text-center text-xs text-slate-500">
                    No staff members assigned to this unit yet.
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-44 overflow-y-auto">
                    {currentAssigned.map((item) => (
                      <div
                        key={item.key}
                        className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
                      >
                        <div>
                          <div className="font-medium text-white">
                            {item.name}{' '}
                            {item.zolexoraId && (
                              <span className="font-mono text-slate-400">({item.zolexoraId})</span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400">{item.sub}</div>
                        </div>
                        <button
                          type="button"
                          disabled={removeMemberMutation.isPending}
                          onClick={() => {
                            if (modalMode === 'edit' && editingUnitId) {
                              removeMemberMutation.mutate({
                                ouId: editingUnitId,
                                memberId: item.memberId,
                              });
                            } else {
                              setPendingMemberIds((prev) => prev.filter((id) => id !== item.memberId));
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
                        >
                          <Trash2 className="h-3 w-3" />
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            );
          })()}
        </div>
      </FormModal>

      {managingMembersUnit && (
        <FormModal
          isOpen={Boolean(managingMembersUnit)}
          onClose={() => {
            setManagingMembersUnit(null);
            setSelectedMemberId('');
            setMemberError('');
          }}
          size="compact"
          title={`Unit Members — ${managingMembersUnit.name}`}
          subtitle="Assign staff members allowed to view and operate within this operating unit (and its sub units)."
          error={memberError}
          onSubmit={(e) => {
            e.preventDefault();
            if (!selectedMemberId) return;
            const picked = staffCentralMembers.find((m) => m.id === selectedMemberId);
            if (!picked) {
              setMemberError('Please select a valid organisation member');
              return;
            }
            addMemberMutation.mutate({ ouId: managingMembersUnit.id, member: picked });
          }}
          footer={
            <button
              type="button"
              onClick={() => setManagingMembersUnit(null)}
              className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800 transition"
            >
              Done
            </button>
          }
        >
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-400">
              Members added here can only perform operations and view details within their assigned unit(s) according to their role &amp; permissions. Drivers, Vehicles, Clients &amp; Vendors are never restricted by operating units.
            </div>

            <div className="flex items-end gap-2">
              <div className="flex-1">
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Add Staff Member
                </label>
                <SearchableSelect
                  aria-label="Add Staff Member"
                  value={selectedMemberId}
                  onChange={(e) => setSelectedMemberId(e.target.value)}
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
                >
                  <option value="">Select member...</option>
                  {staffCentralMembers
                    .filter(
                      (cm) =>
                        !(membersByUnit.get(managingMembersUnit.id) ?? []).some(
                          (am) => am.member_id === cm.id,
                        ),
                    )
                    .map((cm) => {
                      const roleLabel = cm.roles?.map((r) => r.name).join(', ');
                      return (
                        <option key={cm.id} value={cm.id}>
                          {cm.display_name || cm.email || cm.zolexora_id} ({cm.zolexora_id})
                          {roleLabel ? ` — ${roleLabel}` : ''}
                        </option>
                      );
                    })}
                </SearchableSelect>
              </div>
              <button
                type="submit"
                disabled={!selectedMemberId || addMemberMutation.isPending}
                className="rounded-xl bg-navy-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-navy-500 transition disabled:opacity-50"
              >
                {addMemberMutation.isPending ? 'Adding...' : 'Add'}
              </button>
            </div>

            <div className="space-y-2 max-h-60 overflow-y-auto">
              {(membersByUnit.get(managingMembersUnit.id) ?? []).length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 p-4 text-center text-xs text-slate-500">
                  No staff members explicitly assigned to this unit yet.
                </div>
              ) : (
                (membersByUnit.get(managingMembersUnit.id) ?? []).map((am) => {
                  const cm = centralMemberById.get(am.member_id);
                  const displayName =
                    cm?.display_name || am.member_name || am.zolexora_id || am.member_id;
                  const roleLabel = cm?.roles?.map((r) => r.name).join(', ');
                  return (
                    <div
                      key={am.id}
                      className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
                    >
                      <div>
                        <div className="font-medium text-white">
                          {displayName}{' '}
                          {(cm?.zolexora_id || am.zolexora_id) && (
                            <span className="font-mono text-slate-400">
                              ({cm?.zolexora_id || am.zolexora_id})
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {roleLabel || am.member_email || 'Organisation Member'}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={removeMemberMutation.isPending}
                        onClick={() =>
                          removeMemberMutation.mutate({
                            ouId: managingMembersUnit.id,
                            memberId: am.member_id,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
                      >
                        <Trash2 className="h-3 w-3" />
                        Remove
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </FormModal>
      )}
    </div>
  );
}
