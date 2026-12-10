import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Check, Loader2, Minus, Shield, UserRound, UserX, X } from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest, type StoredSession } from '../lib/api';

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

const buttonBase = 'inline-flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50';

export function MembersPage({ session }: { session: StoredSession }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [members, setMembers] = useState<Member[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const isOrganisation = session.account.account_type === 'organisation';
  const organisationId = session.account.zolexora_id;
  const selectedId = searchParams.get('member');
  const selectedMember = members.find((member) => member.id === selectedId) || members[0] || null;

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

  useEffect(() => {
    if (!selectedId && members[0]) {
      setSearchParams({ member: members[0].id }, { replace: true });
    }
  }, [members, selectedId, setSearchParams]);

  const allPermissions = useMemo<Permission[]>(
    () => [
      ...(catalog?.products?.filter((permission) => permission.product === 'fleetcores' && permission.status === 'active') || []).map((permission) => ({
        key: permission.key,
        description: permission.description,
      })),
      ...(catalog?.common || []),
      ...(catalog?.org || []),
    ],
    [catalog],
  );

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
    setSearchParams({ member: memberId });
  };

  const updateOverride = async (permission: string, effect: 'grant' | 'block' | null) => {
    if (!selectedMember) return;
    const key = `override:${permission}`;
    setBusyKey(key);
    try {
      await apiRequest(`/api/v1/organizations/${encodeURIComponent(organisationId)}/members/${encodeURIComponent(selectedMember.id)}/overrides`, {
        method: 'PUT',
        body: { permission, effect },
      });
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
      await apiRequest(`/api/v1/organizations/${encodeURIComponent(organisationId)}/members/${encodeURIComponent(selectedMember.id)}/roles/fleetcores`, {
        method: 'PUT',
        body: { role_id: roleId || null },
      });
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
      await apiRequest(`/api/v1/organizations/${encodeURIComponent(organisationId)}/members/${encodeURIComponent(selectedMember.id)}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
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
      await apiRequest(`/api/v1/organizations/${encodeURIComponent(organisationId)}/members/${encodeURIComponent(selectedMember.id)}`, {
        method: 'DELETE',
      });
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
        <button type="button" onClick={() => void load()} className={`${buttonBase} mt-5 bg-[#0B1F3A] text-white hover:bg-[#143056]`}>
          Try again
        </button>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <header className="premium-card rounded-2xl border p-6 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-cyan-600">Central access control</p>
            <h1 className="mt-2 text-2xl font-semibold text-slate-900">Members &amp; Permissions</h1>
            <p className="mt-2 text-sm text-slate-600">Manage FleetCores logins, roles, and per-member permission changes from one place.</p>
          </div>
          <Shield className="h-8 w-8 text-cyan-600" />
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)] lg:items-start">
        <aside className="premium-card rounded-2xl border p-3">
          <p className="px-3 py-2 text-xs font-semibold uppercase tracking-wider text-slate-500">Members ({members.length})</p>
          <div className="space-y-1">
            {members.map((member) => {
              const active = selectedMember?.id === member.id;
              const name = member.legal_name || member.display_name || member.email || member.zolexora_id;
              return (
                <button
                  key={member.id}
                  type="button"
                  onClick={() => selectMember(member.id)}
                  className={`flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition ${active ? 'bg-cyan-600/15 text-cyan-800 ring-1 ring-cyan-500/30' : 'text-slate-700 hover:bg-slate-100'}`}
                >
                  <UserRound className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{name}</span>
                    <span className="mt-0.5 block truncate text-xs text-slate-500">{member.zolexora_id}</span>
                  </span>
                  <span className={`h-2 w-2 rounded-full ${member.status === 'active' ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                </button>
              );
            })}
            {members.length === 0 && <p className="px-3 py-6 text-sm text-slate-500">No members yet.</p>}
          </div>
        </aside>

        {selectedMember ? (
          <section className="space-y-5">
            <div className="premium-card rounded-2xl border p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h2 className="text-xl font-semibold text-slate-900">{selectedMember.legal_name || selectedMember.display_name || selectedMember.zolexora_id}</h2>
                  <p className="mt-1 font-mono text-xs text-slate-500">{selectedMember.zolexora_id}</p>
                  <p className="mt-3 text-sm text-slate-600">
                    {selectedMember.email || 'No email'} {selectedMember.phone_number ? ` · ${selectedMember.phone_number}` : ''}
                  </p>
                </div>
                <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${selectedMember.status === 'active' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-amber-200 bg-amber-50 text-amber-700'}`}>
                  {selectedMember.status}
                </span>
              </div>

              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <label className="block text-sm font-medium text-slate-700">
                  FleetCores role
                  <select
                    value={selectedRole?.role_id || ''}
                    onChange={(event) => void updateProductRole(event.target.value)}
                    disabled={busyKey === 'role'}
                    className="mt-1.5 h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                  >
                    <option value="">No FleetCores role</option>
                    {fleetcoresRoles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
                  </select>
                </label>
                <div className="flex items-end gap-2">
                  <button type="button" onClick={() => void updateStatus()} disabled={busyKey === 'status'} className={`${buttonBase} border border-slate-300 text-slate-700 hover:bg-slate-100`}>
                    {busyKey === 'status' && <Loader2 className="h-4 w-4 animate-spin" />}
                    {selectedMember.status === 'active' ? 'Suspend login' : 'Reactivate login'}
                  </button>
                  <button type="button" onClick={() => void removeMember()} disabled={busyKey === 'remove'} className={`${buttonBase} border border-red-200 text-red-700 hover:bg-red-50`}>
                    {busyKey === 'remove' ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserX className="h-4 w-4" />}
                    Remove
                  </button>
                </div>
              </div>
            </div>

            <div className="premium-card rounded-2xl border p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Permission overrides</h2>
                  <p className="mt-1 text-sm text-slate-600">Grant an additional permission or block one inherited from the role. Clear restores the role default.</p>
                </div>
                <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">{selectedMember.overrides.length} custom</span>
              </div>

              <div className="mt-5 grid grid-cols-1 2xl:grid-cols-2 gap-2.5">
                {allPermissions.map((permission) => {
                  const override = overrideMap.get(permission.key);
                  const inherited = rolePermissionSet.has(permission.key);
                  const effective = override === 'grant' || (override !== 'block' && inherited);
                  const busy = busyKey === `override:${permission.key}`;
                  return (
                    <div key={permission.key} className="flex flex-col gap-3 rounded-xl border border-slate-200 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="truncate font-mono text-xs text-slate-800">{permission.key}</p>
                        <p className="mt-0.5 text-xs text-slate-500">{permission.description}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className={`mr-1 inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold ${effective ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                          {effective ? <Check className="h-3 w-3" /> : <Minus className="h-3 w-3" />}
                          {effective ? 'Allowed' : 'Blocked'}
                        </span>
                        <button type="button" onClick={() => void updateOverride(permission.key, 'grant')} disabled={busy || override === 'grant'} className={`${buttonBase} border border-emerald-200 px-2.5 py-1.5 text-emerald-700 hover:bg-emerald-50`} title="Add permission">
                          Grant
                        </button>
                        <button type="button" onClick={() => void updateOverride(permission.key, 'block')} disabled={busy || override === 'block'} className={`${buttonBase} border border-amber-200 px-2.5 py-1.5 text-amber-700 hover:bg-amber-50`} title="Remove permission">
                          Block
                        </button>
                        {override && (
                          <button type="button" onClick={() => void updateOverride(permission.key, null)} disabled={busy} className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="Clear override">
                            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        ) : (
          <section className="premium-card rounded-2xl border p-8 text-center text-slate-500">Select a member to manage access.</section>
        )}
      </div>
    </div>
  );
}
