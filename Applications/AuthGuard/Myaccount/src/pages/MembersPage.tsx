import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  Minus,
  Search,
  Shield,
  UserRound,
  UserX,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest, type StoredSession } from '../lib/api';
import { groupPermissions } from '../lib/permissionGroups';

type MemberRole = {
  scope: string;
  role_id: string;
  key: string;
  name: string;
  built_in: boolean;
};

type MemberOverride = {
  permission_key: string;
  effect: 'grant' | 'block';
};

type Member = {
  id: string;
  status: 'active' | 'suspended';
  kind: 'person' | 'employee';
  zolexora_id: string;
  email: string | null;
  phone_number: string | null;
  alt_phone?: string | null;
  legal_name?: string | null;
  display_name: string | null;
  roles: MemberRole[];
  overrides: MemberOverride[];
};

type Role = {
  id: string;
  scope: string;
  name: string;
  disabled: boolean;
  permissions: string[];
};

type Permission = { key: string; description: string };

type Catalog = {
  org: Permission[];
  common: Permission[];
  products: Array<{ product: string; key: string; description: string; status: string }>;
};

const buttonBase =
  'inline-flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer';

export function MembersPage({ session }: { session: StoredSession }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [members, setMembers] = useState<Member[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [memberSearch, setMemberSearch] = useState('');
  const [permSearch, setPermSearch] = useState('');
  const [collapsedModules, setCollapsedModules] = useState<Set<string>>(new Set());

  const isOrganisation = session.account.account_type === 'organisation';
  const organisationId = session.account.zolexora_id;
  const selectedId = searchParams.get('member');
  const selectedMember = selectedId ? members.find((m) => m.id === selectedId) || null : null;

  const load = useCallback(async () => {
    if (!isOrganisation) return;
    setLoading(true);
    setError(null);
    try {
      const encodedOrg = encodeURIComponent(organisationId);
      const [memberRes, roleRes, catalogRes] = await Promise.all([
        apiRequest<{ members: Member[] }>(`/api/v1/organizations/${encodedOrg}/members?product=fleetcores`),
        apiRequest<{ roles: Role[] }>(`/api/v1/organizations/${encodedOrg}/roles`),
        apiRequest<Catalog>('/api/v1/catalog?product=fleetcores'),
      ]);
      setMembers(memberRes.members || []);
      setRoles(roleRes.roles || []);
      setCatalog(catalogRes);
    } catch (err: any) {
      setError(err?.message || 'Unable to load members and permissions.');
    } finally {
      setLoading(false);
    }
  }, [isOrganisation, organisationId]);

  useEffect(() => {
    void load();
  }, [load]);

  const allPermissions = useMemo<Permission[]>(
    () => [
      ...(catalog?.products?.filter((p) => p.product === 'fleetcores' && p.status === 'active') || []).map((p) => ({
        key: p.key,
        description: p.description,
      })),
      ...(catalog?.common || []),
      ...(catalog?.org || []),
    ],
    [catalog],
  );

  const groupedModules = useMemo(
    () => groupPermissions(allPermissions, permSearch),
    [allPermissions, permSearch],
  );

  const filteredMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return members;
    return members.filter((m) => {
      const name = m.legal_name || m.display_name || '';
      const roleNames = m.roles.map((r) => r.name).join(' ');
      return (
        name.toLowerCase().includes(q) ||
        m.zolexora_id.toLowerCase().includes(q) ||
        (m.email || '').toLowerCase().includes(q) ||
        (m.phone_number || '').toLowerCase().includes(q) ||
        roleNames.toLowerCase().includes(q)
      );
    });
  }, [members, memberSearch]);

  const selectedRole = selectedMember?.roles.find((role) => role.scope === 'fleetcores');
  const fleetcoresRoles = roles.filter((role) => role.scope === 'fleetcores' && !role.disabled);
  const rolePermissionSet = useMemo(() => {
    const roleIds = new Set(selectedMember?.roles.map((role) => role.role_id) || []);
    return new Set(roles.filter((role) => roleIds.has(role.id)).flatMap((role) => role.permissions));
  }, [roles, selectedMember]);
  const overrideMap = useMemo(
    () => new Map((selectedMember?.overrides || []).map((override) => [override.permission_key, override.effect])),
    [selectedMember],
  );

  const selectMember = (memberId: string) => {
    setPermSearch('');
    setSearchParams({ member: memberId });
  };

  const clearSelection = () => {
    setPermSearch('');
    setSearchParams({});
  };

  const toggleCollapseModule = (code: string) => {
    setCollapsedModules((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const updateOverride = async (permission: string, effect: 'grant' | 'block' | null) => {
    if (!selectedMember) return;
    const key = `override:${permission}`;
    setBusyKey(key);
    try {
      await apiRequest(
        `/api/v1/organizations/${encodeURIComponent(organisationId)}/members/${encodeURIComponent(selectedMember.id)}/overrides`,
        {
          method: 'PUT',
          body: { permission, effect },
        },
      );
      await load();
      toast.success(effect ? `Permission ${effect === 'grant' ? 'added' : 'removed'}` : 'Permission override cleared');
    } catch (err: any) {
      toast.error(err?.message || 'Could not update permission.');
    } finally {
      setBusyKey(null);
    }
  };

  const updateProductRole = async (roleId: string) => {
    if (!selectedMember) return;
    const key = 'role';
    setBusyKey(key);
    try {
      await apiRequest(
        `/api/v1/organizations/${encodeURIComponent(organisationId)}/members/${encodeURIComponent(selectedMember.id)}/roles/fleetcores`,
        {
          method: 'PUT',
          body: { role_id: roleId || null },
        },
      );
      await load();
      toast.success('FleetCores role updated');
    } catch (err: any) {
      toast.error(err?.message || 'Could not update role.');
    } finally {
      setBusyKey(null);
    }
  };

  const updateStatus = async () => {
    if (!selectedMember) return;
    const nextStatus = selectedMember.status === 'active' ? 'suspended' : 'active';
    if (!window.confirm(`${nextStatus === 'suspended' ? 'Suspend' : 'Reactivate'} this member?`)) return;
    setBusyKey('status');
    try {
      await apiRequest(
        `/api/v1/organizations/${encodeURIComponent(organisationId)}/members/${encodeURIComponent(selectedMember.id)}`,
        {
          method: 'PATCH',
          body: { status: nextStatus },
        },
      );
      await load();
      toast.success(`Member ${nextStatus === 'suspended' ? 'suspended' : 'reactivated'}`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not update member status.');
    } finally {
      setBusyKey(null);
    }
  };

  const removeMember = async () => {
    if (!selectedMember || !window.confirm('Remove this member and revoke all their sessions?')) return;
    setBusyKey('remove');
    try {
      await apiRequest(
        `/api/v1/organizations/${encodeURIComponent(organisationId)}/members/${encodeURIComponent(selectedMember.id)}`,
        {
          method: 'DELETE',
        },
      );
      await load();
      setSearchParams({}, { replace: true });
      toast.success('Member removed');
    } catch (err: any) {
      toast.error(err?.message || 'Could not remove member.');
    } finally {
      setBusyKey(null);
    }
  };

  if (!isOrganisation) {
    return (
      <section className="premium-card rounded-2xl border p-6 sm:p-8">
        <h1 className="text-xl font-semibold text-slate-900">Members &amp; Permissions</h1>
        <p className="mt-2 text-sm text-slate-600">Only the business account owner can manage organisation members.</p>
        <Link to="/" className={`${buttonBase} mt-5 bg-[#0B1F3A] text-white hover:bg-[#143056]`}>
          <ArrowLeft className="h-4 w-4" /> Back to account
        </Link>
      </section>
    );
  }

  if (loading) {
    return (
      <section className="premium-card rounded-2xl border p-8 flex items-center justify-center text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading members and permissions…
      </section>
    );
  }

  if (error) {
    return (
      <section className="premium-card rounded-2xl border border-red-200 p-6 sm:p-8">
        <h1 className="text-xl font-semibold text-slate-900">Members &amp; Permissions</h1>
        <p className="mt-2 text-sm text-red-700">{error}</p>
        <button
          type="button"
          onClick={() => void load()}
          className={`${buttonBase} mt-5 bg-[#0B1F3A] text-white hover:bg-[#143056]`}
        >
          Try again
        </button>
      </section>
    );
  }

  const activeCount = members.filter((m) => m.status === 'active').length;
  const suspendedCount = members.filter((m) => m.status === 'suspended').length;

  return (
    <div className="space-y-6">
      <header className="premium-card rounded-2xl border p-6 sm:p-7 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-cyan-600">Central access control</p>
          <h1 className="mt-1.5 text-2xl font-semibold text-slate-900">Members &amp; Permissions</h1>
          <p className="mt-1 text-sm text-slate-600">
            {selectedMember
              ? `Managing roles and grouped permissions for ${selectedMember.legal_name || selectedMember.display_name || selectedMember.zolexora_id}.`
              : 'Select a member below to open their roles and grouped permissions.'}
          </p>
        </div>

        <div className="flex items-center gap-3">
          {selectedMember ? (
            <button
              type="button"
              onClick={clearSelection}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
              All Members
            </button>
          ) : (
            <div className="grid grid-cols-3 gap-2.5 text-center">
              <div className="rounded-xl border border-slate-200 bg-white/80 px-3.5 py-2">
                <div className="text-lg font-semibold text-slate-900">{members.length}</div>
                <div className="text-[11px] text-slate-500">Total</div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2">
                <div className="text-lg font-semibold text-emerald-700">{activeCount}</div>
                <div className="text-[11px] text-emerald-700">Active</div>
              </div>
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2">
                <div className="text-lg font-semibold text-amber-700">{suspendedCount}</div>
                <div className="text-[11px] text-amber-700">Suspended</div>
              </div>
            </div>
          )}
        </div>
      </header>

      {!selectedMember ? (
        <section className="premium-card bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-900">
              All Organisation Members ({filteredMembers.length})
            </h2>
            <div className="relative w-full sm:w-80">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
                placeholder="Search by name, Zolexora ID, role, phone..."
                className="w-full h-9 rounded-xl border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
              />
            </div>
          </div>

          {filteredMembers.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              {members.length === 0
                ? 'No organisation members found.'
                : `No members match "${memberSearch}".`}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-5 py-3.5 text-left">Member</th>
                    <th className="px-5 py-3.5 text-left">Contact</th>
                    <th className="px-5 py-3.5 text-left">FleetCores Role</th>
                    <th className="px-5 py-3.5 text-left">Custom Overrides</th>
                    <th className="px-5 py-3.5 text-left">Status</th>
                    <th className="px-5 py-3.5 text-right">Permissions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredMembers.map((member) => {
                    const name = member.legal_name || member.display_name || member.email || member.zolexora_id;
                    const fcRole = member.roles.find((r) => r.scope === 'fleetcores');
                    return (
                      <tr
                        key={member.id}
                        onClick={() => selectMember(member.id)}
                        className="hover:bg-slate-50 transition cursor-pointer"
                      >
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-3">
                            <div className="h-9 w-9 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
                              <UserRound className="h-4 w-4 text-slate-600" />
                            </div>
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 truncate">{name}</div>
                              <div className="font-mono text-xs text-slate-500 truncate">{member.zolexora_id}</div>
                            </div>
                          </div>
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-600">
                          <div>{member.email || '—'}</div>
                          {member.phone_number && <div className="text-slate-500 mt-0.5">{member.phone_number}</div>}
                        </td>
                        <td className="px-5 py-3.5">
                          {fcRole ? (
                            <span className="inline-flex items-center gap-1 rounded-lg border border-cyan-200 bg-cyan-50 px-2.5 py-1 text-xs font-medium text-cyan-800">
                              <Shield className="h-3 w-3" />
                              {fcRole.name}
                            </span>
                          ) : (
                            <span className="text-xs text-slate-400">No role assigned</span>
                          )}
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-600">
                          {member.overrides.length > 0 ? (
                            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-slate-700">
                              {member.overrides.length} custom
                            </span>
                          ) : (
                            <span className="text-slate-400">Role default</span>
                          )}
                        </td>
                        <td className="px-5 py-3.5">
                          <span
                            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                              member.status === 'active'
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                : 'border-amber-200 bg-amber-50 text-amber-700'
                            }`}
                          >
                            {member.status}
                          </span>
                        </td>
                        <td className="px-5 py-3.5 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              selectMember(member.id);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0B1F3A] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#143056] transition cursor-pointer"
                          >
                            Manage Permissions
                            <ChevronRight className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : (
        <section className="space-y-5">
          <div className="premium-card bg-white rounded-2xl border border-slate-200 p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-semibold text-slate-900">
                  {selectedMember.legal_name || selectedMember.display_name || selectedMember.zolexora_id}
                </h2>
                <p className="mt-1 font-mono text-xs text-slate-500">{selectedMember.zolexora_id}</p>
                <p className="mt-2 text-sm text-slate-600">
                  {selectedMember.email || 'No email'}
                  {selectedMember.phone_number ? ` · ${selectedMember.phone_number}` : ''}
                </p>
              </div>
              <span
                className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                  selectedMember.status === 'active'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-amber-200 bg-amber-50 text-amber-700'
                }`}
              >
                {selectedMember.status}
              </span>
            </div>

            <div className="mt-5 grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
              <label className="block text-sm font-medium text-slate-700 max-w-md">
                FleetCores Role
                <select
                  value={selectedRole?.role_id || ''}
                  onChange={(event) => void updateProductRole(event.target.value)}
                  disabled={busyKey === 'role'}
                  className="mt-1.5 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                >
                  <option value="">No FleetCores role</option>
                  {fleetcoresRoles.map((role) => (
                    <option key={role.id} value={role.id}>
                      {role.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void updateStatus()}
                  disabled={busyKey === 'status'}
                  className={`${buttonBase} border border-slate-300 text-slate-700 hover:bg-slate-100`}
                >
                  {busyKey === 'status' && <Loader2 className="h-4 w-4 animate-spin" />}
                  {selectedMember.status === 'active' ? 'Suspend login' : 'Reactivate login'}
                </button>
                <button
                  type="button"
                  onClick={() => void removeMember()}
                  disabled={busyKey === 'remove'}
                  className={`${buttonBase} border border-red-200 text-red-700 hover:bg-red-50`}
                >
                  {busyKey === 'remove' ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserX className="h-4 w-4" />}
                  Remove
                </button>
              </div>
            </div>
          </div>

          <div className="premium-card bg-white rounded-2xl border border-slate-200 p-6 space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <div>
                <div className="flex items-center gap-2.5">
                  <h2 className="text-base font-semibold text-slate-900">Permissions by Group</h2>
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-600">
                    {selectedMember.overrides.length} custom override{selectedMember.overrides.length === 1 ? '' : 's'}
                  </span>
                </div>
                <p className="mt-1 text-sm text-slate-600">
                  Grant additional permissions or block permissions inherited from the assigned role. Clear restores the role default.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    value={permSearch}
                    onChange={(e) => setPermSearch(e.target.value)}
                    placeholder="Search module or permission..."
                    className="h-9 w-60 rounded-xl border border-slate-300 bg-white pl-8 pr-3 text-xs text-slate-900 focus:border-[#0B1F3A] focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setCollapsedModules(new Set())}
                  className="rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Expand All
                </button>
                <button
                  type="button"
                  onClick={() => setCollapsedModules(new Set(groupedModules.map((g) => g.code)))}
                  className="rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Collapse All
                </button>
              </div>
            </div>

            {groupedModules.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">
                No permissions match &ldquo;{permSearch}&rdquo;.
              </div>
            ) : (
              <div className="space-y-4">
                {groupedModules.map((mod) => {
                  const moduleItems = mod.subgroups.flatMap((s) => s.items);
                  const allowedCount = moduleItems.filter((item) => {
                    const ov = overrideMap.get(item.key);
                    const inh = rolePermissionSet.has(item.key);
                    return ov === 'grant' || (ov !== 'block' && inh);
                  }).length;
                  const isCollapsed = !permSearch.trim() && collapsedModules.has(mod.code);

                  return (
                    <div
                      key={mod.code}
                      className="rounded-2xl border border-slate-200 overflow-hidden bg-slate-50/40"
                    >
                      <button
                        type="button"
                        onClick={() => toggleCollapseModule(mod.code)}
                        className="w-full flex items-center justify-between gap-3 px-4 py-3 bg-slate-100/80 border-b border-slate-200 text-left hover:bg-slate-100 transition cursor-pointer"
                      >
                        <span className="flex items-center gap-2 font-semibold text-sm text-slate-900">
                          {isCollapsed ? (
                            <ChevronRight className="h-4 w-4 text-slate-500" />
                          ) : (
                            <ChevronDown className="h-4 w-4 text-slate-500" />
                          )}
                          {mod.name}
                        </span>
                        <span className="rounded-full bg-white border border-slate-200 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                          {allowedCount} / {moduleItems.length} allowed
                        </span>
                      </button>

                      {!isCollapsed && (
                        <div className="p-4 space-y-4">
                          {mod.subgroups.map((sub) => (
                            <div key={`${mod.code}-${sub.code}`} className="space-y-2">
                              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 px-1">
                                {sub.name}
                              </div>
                              <div className="grid grid-cols-1 xl:grid-cols-2 gap-2.5">
                                {sub.items.map((permission) => {
                                  const override = overrideMap.get(permission.key);
                                  const inherited = rolePermissionSet.has(permission.key);
                                  const effective =
                                    override === 'grant' || (override !== 'block' && inherited);
                                  const busy = busyKey === `override:${permission.key}`;

                                  return (
                                    <div
                                      key={permission.key}
                                      className={`flex flex-col gap-2.5 rounded-xl border bg-white px-4 py-3 sm:flex-row sm:items-center sm:justify-between ${
                                        override === 'grant'
                                          ? 'border-emerald-200 bg-emerald-50/30'
                                          : override === 'block'
                                            ? 'border-amber-200 bg-amber-50/30'
                                            : 'border-slate-200'
                                      }`}
                                    >
                                      <div className="min-w-0">
                                        <p className="text-sm font-medium text-slate-900 truncate">
                                          {permission.label}
                                        </p>
                                        <p className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
                                          {permission.key}
                                        </p>
                                      </div>
                                      <div className="flex shrink-0 items-center gap-1.5">
                                        <span
                                          className={`mr-1 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                                            effective
                                              ? 'bg-emerald-50 text-emerald-700'
                                              : 'bg-slate-100 text-slate-500'
                                          }`}
                                        >
                                          {effective ? (
                                            <Check className="h-3 w-3" />
                                          ) : (
                                            <Minus className="h-3 w-3" />
                                          )}
                                          {effective ? 'Allowed' : 'Blocked'}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => void updateOverride(permission.key, 'grant')}
                                          disabled={busy || override === 'grant'}
                                          className={`${buttonBase} border border-emerald-200 px-2.5 py-1.5 text-emerald-700 hover:bg-emerald-50`}
                                          title="Grant permission"
                                        >
                                          Grant
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => void updateOverride(permission.key, 'block')}
                                          disabled={busy || override === 'block'}
                                          className={`${buttonBase} border border-amber-200 px-2.5 py-1.5 text-amber-700 hover:bg-amber-50`}
                                          title="Block permission"
                                        >
                                          Block
                                        </button>
                                        {override && (
                                          <button
                                            type="button"
                                            onClick={() => void updateOverride(permission.key, null)}
                                            disabled={busy}
                                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                                            title="Clear override"
                                          >
                                            {busy ? (
                                              <Loader2 className="h-4 w-4 animate-spin" />
                                            ) : (
                                              <X className="h-4 w-4" />
                                            )}
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
