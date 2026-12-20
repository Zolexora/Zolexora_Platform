import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Shield,
  ShieldAlert,
  Key,
  Ban,
  CheckCircle2,
  Eye,
  Check,
  Search,
  X,
  Upload,
  ExternalLink,
  Settings2,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../auth/useAuth';
import { FormModal } from '../../components/FormModal';
import { PasswordField } from '../../components/password-field';
import { RowActionsMenu } from '../../components/RowActionsMenu';
import { ZolexoraIdStatus, type ZolexoraIdCheckState } from '../../components/ZolexoraIdStatus';
import { hasAnyPermission } from '../../lib/permissions';
import { BulkCreateMembersModal } from './BulkCreateMembersModal';
import { ManageMemberModal } from './ManageMemberModal';
import {
  createEmployeeDirect,
  getMemberAccess,
  getPermissionCatalog,
  listCentralMembers,
  listCentralRoles,
  type CentralMember,
  type CentralRole,
} from '../../lib/authServiceApi';
import { apiClient } from '../../lib/api';
import { ensureOperationalRoles, isLegacyHiddenRole, normalizePhoneInput } from './operationalRoles';
import { groupPermissions, type CapabilityRegistry } from './permissionGroups';
import { MYACCOUNT_PUBLIC_URL } from '../../lib/runtime';
import { syncFleetProfile, type FleetProfileSyncResult } from './syncFleetProfile';
import { SearchableSelect } from '../../components/SearchableSelect';

const inputCls =
  'w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none';

export function MembersPage() {
  const queryClient = useQueryClient();
  const auth = useAuth();
  const { zolexoraOrgId, isCommander, hasAuthPermission } = auth;

  const canInvite = isCommander || hasAuthPermission('org:team:invite');
  const canManage = isCommander || hasAuthPermission('org:team:manage');
  const canAssignProductRole = isCommander || hasAuthPermission('org:roles:assign');
  const canOverride = isCommander || hasAuthPermission('org:access:override');
  const canManageRoles = isCommander || hasAuthPermission('org:roles:manage');
  const canManageTeam = hasAnyPermission(auth, [
    ['identity', 'users', 'manage'],
    ['identity', 'users', 'view'],
    'org:team:invite',
    'org:team:manage',
  ]);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [explainMemberId, setExplainMemberId] = useState<string | null>(null);
  const [manageMemberId, setManageMemberId] = useState<string | null>(null);
  const [memberSearch, setMemberSearch] = useState('');

  // Unified Create Member & Login state (Staff, Client, Driver, Vendor — scoped to fleetcores)
  const [legalName, setLegalName] = useState('');
  const [customZolexoraId, setCustomZolexoraId] = useState('');
  const [zolexoraIdCheck, setZolexoraIdCheck] = useState<ZolexoraIdCheckState>({ checking: false });
  const [phone, setPhone] = useState('');
  const [altPhone, setAltPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [createRoleId, setCreateRoleId] = useState('');
  const [permSearch, setPermSearch] = useState('');
  const [extraGrants, setExtraGrants] = useState<Set<string>>(() => new Set());
  const [extraBlocks, setExtraBlocks] = useState<Set<string>>(() => new Set());

  const { data: members = [], isLoading: membersLoading } = useQuery({
    queryKey: ['central-members', zolexoraOrgId],
    queryFn: () => listCentralMembers(zolexoraOrgId!),
    enabled: !!zolexoraOrgId && canManageTeam,
  });

  const { data: roles = [], isLoading: rolesLoading, isFetched: rolesFetched } = useQuery({
    queryKey: ['central-roles', zolexoraOrgId],
    queryFn: () => listCentralRoles(zolexoraOrgId!),
    enabled: !!zolexoraOrgId && canManageTeam,
  });

  const { data: catalog } = useQuery({
    queryKey: ['central-catalog', 'fleetcores'],
    queryFn: () => getPermissionCatalog('fleetcores'),
    enabled: !!zolexoraOrgId && (canOverride || canManageRoles || canInvite),
  });

  const { data: capabilities } = useQuery({
    queryKey: ['fleetcores-capabilities'],
    queryFn: () => apiClient<CapabilityRegistry>('/api/v1/capabilities'),
    enabled: !!zolexoraOrgId && (canOverride || canManageRoles),
  });

  const { data: memberAccess, isLoading: accessLoading } = useQuery({
    queryKey: ['central-member-access', zolexoraOrgId, explainMemberId],
    queryFn: () => getMemberAccess(zolexoraOrgId!, explainMemberId!),
    enabled: !!zolexoraOrgId && !!explainMemberId,
  });

  useEffect(() => {
    if (!zolexoraOrgId || !rolesFetched || !catalog || !canManageRoles) return;
    void ensureOperationalRoles(zolexoraOrgId, roles, catalog, canManageRoles).then((created) => {
      if (created) {
        void queryClient.invalidateQueries({ queryKey: ['central-roles', zolexoraOrgId] });
      }
    });
  }, [zolexoraOrgId, rolesFetched, roles, catalog, canManageRoles, queryClient]);

  // Offer the predefined Member role as an explicit fallback so every new
  // member receives a visible organisation role assignment.
  const assignableRoles = useMemo(
    () => roles.filter((r) =>
      !r.disabled
      && r.key !== 'owner'
      && (!isLegacyHiddenRole(r) || (r.scope === 'org' && r.key === 'member')),
    ),
    [roles],
  );
  const memberFallbackOrgRole = useMemo(
    () => roles.find((r) => r.scope === 'org' && r.key === 'member' && !r.disabled),
    [roles],
  );

  const selectedCreateRole: CentralRole | undefined = useMemo(
    () => assignableRoles.find((r) => r.id === createRoleId) ?? assignableRoles[0],
    [assignableRoles, createRoleId],
  );

  useEffect(() => {
    if (!createRoleId && assignableRoles[0]) {
      setCreateRoleId(assignableRoles[0].id);
    }
  }, [createRoleId, assignableRoles]);

  const allCatalogPerms = useMemo(
    () => [
      ...(catalog?.products?.filter((p) => p.product === 'fleetcores' && p.status === 'active').map((p) => ({ key: p.key, description: p.description })) || []),
      ...(catalog?.common || []),
      ...(catalog?.org || []),
    ],
    [catalog],
  );

  const baseRolePermSet = useMemo(
    () => new Set(selectedCreateRole?.permissions || []),
    [selectedCreateRole],
  );

  const managedMember: CentralMember | null = useMemo(
    () => (manageMemberId ? members.find((m) => m.id === manageMemberId) ?? null : null),
    [members, manageMemberId],
  );

  const refreshTeam = () => {
    queryClient.invalidateQueries({ queryKey: ['central-members', zolexoraOrgId] });
    queryClient.invalidateQueries({ queryKey: ['central-roles', zolexoraOrgId] });
    if (explainMemberId) {
      queryClient.invalidateQueries({ queryKey: ['central-member-access', zolexoraOrgId, explainMemberId] });
    }
  };

  const resolveRolePayload = (roleId: string) => {
    const role = assignableRoles.find((r) => r.id === roleId);
    if (!role) throw new Error('Select a valid role before creating this member.');
    if (role.scope === 'org') return { org_role_id: role.id };
    if (!memberFallbackOrgRole) {
      throw new Error('The built-in Member organisation role must be enabled to assign a FleetCores role.');
    }
    return {
      org_role_id: memberFallbackOrgRole.id,
      product_roles: { [role.scope]: role.id },
    };
  };

  const createMemberMutation = useMutation({
    mutationFn: async () => {
      if (!selectedCreateRole) throw new Error('Select a role before creating this member.');
      const rolePayload = resolveRolePayload(selectedCreateRole.id);
      const overrides = canOverride
        ? [
            ...[...extraGrants].filter((p) => !baseRolePermSet.has(p)).map((permission) => ({ permission, effect: 'grant' as const })),
            ...[...extraBlocks].filter((p) => baseRolePermSet.has(p)).map((permission) => ({ permission, effect: 'block' as const })),
          ]
        : undefined;
      const res = await createEmployeeDirect({
        org_id: zolexoraOrgId!,
        product_scope: 'fleetcores',
        zolexora_id: customZolexoraId.trim() || undefined,
        legal_name: legalName.trim() || undefined,
        phone_number: normalizePhoneInput(phone),
        alt_phone: normalizePhoneInput(altPhone),
        email: email.trim() || undefined,
        password,
        ...rolePayload,
        ...(overrides && overrides.length > 0 ? { overrides } : {}),
      });
      let fleetProfile: FleetProfileSyncResult | null = null;
      let fleetProfileError: string | null = null;
      if (selectedCreateRole?.key) {
        try {
          fleetProfile = await syncFleetProfile({
            roleKey: selectedCreateRole.key,
            zolexoraId: res.employee.zolexora_id,
            legalName,
            email,
            phone: normalizePhoneInput(phone),
            alternatePhone: normalizePhoneInput(altPhone),
          });
        } catch (error) {
          fleetProfileError = error instanceof Error ? error.message : 'Fleet profile sync failed';
        }
      }
      return { res, fleetProfile, fleetProfileError };
    },
    onSuccess: ({ res, fleetProfile, fleetProfileError }) => {
      toast.success(`Member & login created (${res.employee.zolexora_id})`);
      if (fleetProfileError) {
        toast.warning(`Login created, but Fleet profile sync needs attention: ${fleetProfileError}`);
      } else if (fleetProfile?.status === 'skipped') {
        toast.info(`Login created. ${fleetProfile.reason}`);
      } else if (fleetProfile) {
        toast.success(`${fleetProfile.role[0].toUpperCase()}${fleetProfile.role.slice(1)} Fleet profile ${fleetProfile.status}.`);
      }
      setShowCreateModal(false);
      setLegalName('');
      setCustomZolexoraId('');
      setPhone('');
      setAltPhone('');
      setEmail('');
      setPassword('');
      setPermSearch('');
      setExtraGrants(new Set());
      setExtraBlocks(new Set());
      refreshTeam();
      queryClient.invalidateQueries({ queryKey: ['vendors'] });
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['drivers'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const filteredMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return members;
    return members.filter((member) => {
      const roleText = member.roles.map((r) => `${r.name} ${r.key}`).join(' ');
      return [
        member.legal_name,
        member.display_name,
        member.zolexora_id,
        member.email,
        member.phone_number,
        member.alt_phone,
        member.status,
        roleText,
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(q));
    });
  }, [members, memberSearch]);

  if (!zolexoraOrgId) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-8 text-sm text-slate-300">
        Link this workspace to a centralised Zolexora business in <strong>Workspace &amp; RBAC</strong> first to manage members, roles, and logins.
      </div>
    );
  }

  if (membersLoading || rolesLoading) {
    return <div className="p-8 text-slate-400">Loading centralised team directory…</div>;
  }

  const groupedCatalogPerms = groupPermissions(allCatalogPerms, capabilities, {
    search: permSearch,
  });

  const isPermEffectiveInCreate = (key: string) => {
    if (baseRolePermSet.has(key)) return !extraBlocks.has(key);
    return extraGrants.has(key);
  };

  const toggleCreatePermission = (key: string) => {
    if (baseRolePermSet.has(key)) {
      setExtraBlocks((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    } else {
      setExtraGrants((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={memberSearch}
              onChange={(e) => setMemberSearch(e.target.value)}
              placeholder="Search name, ID, email, phone, role…"
              aria-label="Search members"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 py-2 pl-9 pr-8 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
            />
            {memberSearch && (
              <button
                type="button"
                onClick={() => setMemberSearch('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {memberSearch.trim() && (
            <span className="text-xs text-slate-400 whitespace-nowrap">
              {filteredMembers.length} / {members.length}
            </span>
          )}
        </div>
        {canInvite && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowBulkModal(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
            >
              <Upload className="h-4 w-4" /> Bulk Create
            </button>
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
            >
              <Key className="h-4 w-4" /> Create Member &amp; Login
            </button>
          </div>
        )}
      </div>

      {/* Unified Members Directory */}
      <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/50">
        <table className="min-w-full divide-y divide-slate-800 text-sm">
          <thead className="bg-slate-900">
            <tr>
              <th className="px-5 py-3.5 text-left text-xs font-medium uppercase tracking-wider text-slate-400">Legal Name / ID</th>
              <th className="px-5 py-3.5 text-left text-xs font-medium uppercase tracking-wider text-slate-400">Contact (Phone / Alt / Email)</th>
              <th className="px-5 py-3.5 text-left text-xs font-medium uppercase tracking-wider text-slate-400">Role</th>
              <th className="px-5 py-3.5 text-left text-xs font-medium uppercase tracking-wider text-slate-400">Overrides</th>
              <th className="px-5 py-3.5 text-left text-xs font-medium uppercase tracking-wider text-slate-400">Status</th>
              <th className="px-5 py-3.5 text-right text-xs font-medium uppercase tracking-wider text-slate-400">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {filteredMembers.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-5 py-8 text-center text-sm text-slate-400">
                  {memberSearch.trim() ? `No members match "${memberSearch.trim()}".` : 'No members found.'}
                </td>
              </tr>
            ) : filteredMembers.map((member) => {
              const orgRole = member.roles.find((r) => r.scope === 'org');
              const fleetcoresRole = member.roles.find((r) => r.scope === 'fleetcores');
              const isOwner = orgRole?.key === 'owner';
              const displayRole = isOwner
                ? 'Owner'
                : fleetcoresRole?.name || (orgRole ? `${orgRole.name} (Organisation)` : 'Role integrity error');
              const legalDisplay = member.legal_name || member.display_name || member.email || member.phone_number || member.zolexora_id;
              return (
                <tr key={member.id} className="hover:bg-slate-800/40 transition">
                  <td className="px-5 py-4">
                    <div className="font-medium text-white">{legalDisplay}</div>
                    <div className="text-xs font-mono text-slate-400">{member.zolexora_id}</div>
                  </td>
                  <td className="px-5 py-4 text-xs text-slate-300 space-y-0.5">
                    {member.phone_number && <div>Phone: {member.phone_number}</div>}
                    {member.alt_phone && <div className="text-slate-400">Alt: {member.alt_phone}</div>}
                    {member.email && <div className="text-slate-400">{member.email}</div>}
                    {!member.phone_number && !member.alt_phone && !member.email && <span className="text-slate-500">—</span>}
                  </td>
                  <td className="px-5 py-4">
                    {isOwner ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 border border-amber-500/30 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
                        <ShieldAlert className="h-3.5 w-3.5" /> Owner
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-cyan-950/60 border border-cyan-700/30 px-2.5 py-0.5 text-xs font-medium text-cyan-300">
                        <Shield className="h-3 w-3" /> {displayRole}
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-4 text-xs text-slate-400">
                    {member.overrides.length > 0 ? (
                      <span>{member.overrides.length} custom</span>
                    ) : (
                      <span className="text-slate-500">Default</span>
                    )}
                  </td>
                  <td className="px-5 py-4">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium border ${
                        member.status === 'active'
                          ? 'bg-emerald-950/40 text-emerald-300 border-emerald-700/30'
                          : 'bg-red-950/40 text-red-300 border-red-700/30'
                      }`}
                    >
                      {member.status === 'active' ? <CheckCircle2 className="h-3 w-3" /> : <Ban className="h-3 w-3" />}
                      {member.status}
                    </span>
                  </td>
                  <td className="px-5 py-4 text-right whitespace-nowrap">
                    <RowActionsMenu
                      items={[
                        {
                          key: 'explain',
                          label: 'Explain Access',
                          icon: <Eye className="h-3.5 w-3.5" />,
                          onClick: () => setExplainMemberId(member.id),
                        },
                        {
                          key: 'manage-local',
                          label: 'Edit & Manage Access',
                          icon: <Settings2 className="h-3.5 w-3.5" />,
                          tone: 'cyan',
                          hidden: !(!isOwner && (canManage || canAssignProductRole || canOverride)),
                          onClick: () => setManageMemberId(member.id),
                        },
                        {
                          key: 'manage',
                          label: 'Manage in MyAccount',
                          icon: <ExternalLink className="h-3.5 w-3.5" />,
                          hidden: !(!isOwner && (canManage || canAssignProductRole || canOverride)),
                          href: `${MYACCOUNT_PUBLIC_URL()}/members?member=${encodeURIComponent(member.id)}`,
                          target: '_blank',
                          rel: 'noopener noreferrer',
                        },
                      ]}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Explain Access Modal */}
      <FormModal
        isOpen={Boolean(explainMemberId)}
        onClose={() => setExplainMemberId(null)}
        size="compact"
        title="Effective Access & Explanation"
        footer={
          <button
            type="button"
            onClick={() => setExplainMemberId(null)}
            className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
          >
            Close
          </button>
        }
      >
        {accessLoading ? (
          <div className="text-sm text-slate-400">Resolving access rules…</div>
        ) : memberAccess ? (
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap gap-2">
              <span className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-slate-200">
                Role: {memberAccess.role || 'member'}
              </span>
              {memberAccess.is_owner && (
                <span className="rounded-full border border-amber-600/40 bg-amber-950/40 px-3 py-1 text-amber-300">
                  Owner (Full Access)
                </span>
              )}
            </div>
            <div>
              <p className="font-semibold text-slate-300 mb-2">
                Granted Permissions ({memberAccess.permissions.length})
              </p>
              <div className="max-h-48 overflow-y-auto space-y-1 rounded-xl border border-slate-800 bg-slate-950 p-3">
                {memberAccess.permissions.map((p) => (
                  <div key={p} className="flex items-center justify-between gap-2">
                    <span className="font-mono text-cyan-300">{p}</span>
                    <span className="text-slate-500">{(memberAccess.explain[p] || []).join(', ')}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </FormModal>

      {/* Unified Create Member & Login Modal (Staff, Client, Driver, Vendor — scoped to Fleetcores) */}
      <FormModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        size="wide"
        title="Create Member & Login"
        subtitle={`Create a Client, Driver, Vendor, or Staff login belonging to ${zolexoraOrgId}. Client, Driver, and Vendor profiles sync automatically.`}
        onSubmit={(e) => {
          e.preventDefault();
          if (!selectedCreateRole) {
            toast.error('Select a role before creating this member.');
            return;
          }
          if (customZolexoraId.trim() && zolexoraIdCheck.available === false) {
            toast.error(zolexoraIdCheck.reason || 'Chosen Zolexora ID is not available.');
            return;
          }
          createMemberMutation.mutate();
        }}
        footer={
          <>
            <button type="button" onClick={() => setShowCreateModal(false)} className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition">Cancel</button>
            <button
              type="submit"
              disabled={
                createMemberMutation.isPending ||
                !selectedCreateRole ||
                Boolean(customZolexoraId.trim() && (zolexoraIdCheck.checking || zolexoraIdCheck.available === false))
              }
              className="rounded-xl bg-cyan-600 px-4 py-2 text-sm font-semibold text-white hover:bg-cyan-500 disabled:opacity-50 transition"
            >
              {createMemberMutation.isPending ? 'Creating…' : 'Create Member'}
            </button>
          </>
        }
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="block text-xs font-medium text-slate-300">
            Legal Name *
            <input
              type="text"
              required
              className={`${inputCls} mt-1.5`}
              placeholder="e.g. Rajesh Kumar / Acme Corp"
              value={legalName}
              onChange={(e) => setLegalName(e.target.value)}
            />
          </label>

          <label className="block text-xs font-medium text-slate-300">
            Role *
            <SearchableSelect
              className={`${inputCls} mt-1.5`}
              value={selectedCreateRole?.id || ''}
              required
              onChange={(e) => {
                setCreateRoleId(e.target.value);
                setExtraGrants(new Set());
                setExtraBlocks(new Set());
              }}
            >
              {assignableRoles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.scope === 'org' ? `${r.name} (Organisation)` : r.name}
                </option>
              ))}
            </SearchableSelect>
          </label>

          <label className="block text-xs font-medium text-slate-300">
            Phone (required if Email empty)
            <input
              type="tel"
              className={`${inputCls} mt-1.5`}
              placeholder="+919876543210 or 9876543210"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </label>

          <label className="block text-xs font-medium text-slate-300">
            Alt Phone (optional)
            <input
              type="tel"
              className={`${inputCls} mt-1.5`}
              placeholder="+919876543211 or 9876543211"
              value={altPhone}
              onChange={(e) => setAltPhone(e.target.value)}
            />
          </label>

          <label className="block text-xs font-medium text-slate-300">
            Email (required if Phone empty)
            <input
              type="email"
              className={`${inputCls} mt-1.5`}
              placeholder="member@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>

          <label className="block text-xs font-medium text-slate-300">
            Custom Zolexora ID (optional)
            <input
              type="text"
              className={`${inputCls} mt-1.5`}
              placeholder="driver.raju@zolexora.com"
              value={customZolexoraId}
              onChange={(e) => setCustomZolexoraId(e.target.value)}
            />
            <ZolexoraIdStatus
              value={customZolexoraId}
              mode="claim"
              onStatusChange={setZolexoraIdCheck}
            />
          </label>

          <PasswordField
            id="member-initial-password"
            label="Initial Password (12+ characters) *"
            required
            minLength={12}
            autoComplete="new-password"
            value={password}
            onChange={setPassword}
            labelClassName="text-xs font-medium text-slate-300"
            inputClassName={`${inputCls} pr-10`}
          />
        </div>

        {/* Assign or Remove Permissions While Creating */}
        {canOverride && (
          <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold text-white">Customize Permissions (Assign or Remove)</p>
                <p className="text-[11px] text-slate-400">
                  Checked permissions from <strong>{selectedCreateRole?.name || 'Role'}</strong> can be unchecked to remove, or check extra ones to assign.
                </p>
              </div>
              <div className="relative w-56">
                <Search className="h-3.5 w-3.5 text-slate-500 absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={permSearch}
                  onChange={(e) => setPermSearch(e.target.value)}
                  placeholder="Filter permissions…"
                  className="w-full rounded-lg border border-slate-800 bg-slate-900 pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="max-h-72 overflow-y-auto space-y-3 pr-1">
              {groupedCatalogPerms.map((mod) => (
                <div key={mod.code} className="rounded-lg border border-slate-800 bg-slate-900/40 overflow-hidden">
                  <div className="border-b border-slate-800/80 bg-slate-900/80 px-3 py-1.5 text-xs font-semibold text-white">
                    {mod.name}
                  </div>
                  <div className="p-2.5 space-y-2.5">
                    {mod.subgroups.map((sub) => (
                      <div key={`${mod.code}-${sub.code}`} className="space-y-1">
                        <div className="text-[11px] font-medium text-slate-400 px-0.5">{sub.name}</div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                          {sub.items.map((p) => {
                            const isBase = baseRolePermSet.has(p.key);
                            const active = isPermEffectiveInCreate(p.key);
                            const stateTag = isBase && !active ? 'removed' : !isBase && active ? 'extra' : null;
                            return (
                              <button
                                key={p.key}
                                type="button"
                                onClick={() => toggleCreatePermission(p.key)}
                                className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition ${
                                  active
                                    ? 'border-cyan-700/50 bg-cyan-950/30 text-slate-100'
                                    : 'border-slate-800 bg-slate-900/50 text-slate-400 hover:border-slate-700'
                                }`}
                              >
                                <span
                                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                    active ? 'border-cyan-500 bg-cyan-600 text-white' : 'border-slate-600 bg-slate-950'
                                  }`}
                                >
                                  {active && <Check className="h-3 w-3" />}
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="block font-medium text-[11px] truncate text-white">
                                    {p.label}
                                    {stateTag === 'extra' && <span className="ml-1.5 text-[10px] text-emerald-400">+added</span>}
                                    {stateTag === 'removed' && <span className="ml-1.5 text-[10px] text-red-400">−removed</span>}
                                  </span>
                                  <span className="block font-mono text-[10px] text-cyan-300/80 truncate">{p.key}</span>
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </FormModal>

      <BulkCreateMembersModal
        isOpen={showBulkModal}
        orgId={zolexoraOrgId}
        assignableRoles={assignableRoles}
        memberFallbackOrgRoleId={memberFallbackOrgRole?.id}
        onClose={() => setShowBulkModal(false)}
        onSuccess={() => {
          refreshTeam();
          queryClient.invalidateQueries({ queryKey: ['vendors'] });
          queryClient.invalidateQueries({ queryKey: ['customers'] });
          queryClient.invalidateQueries({ queryKey: ['drivers'] });
        }}
      />

      <ManageMemberModal
        member={managedMember}
        orgId={zolexoraOrgId}
        roles={roles}
        allCatalogPerms={allCatalogPerms}
        capabilities={capabilities}
        canManage={canManage}
        canAssignProductRole={canAssignProductRole}
        canOverride={canOverride}
        onClose={() => setManageMemberId(null)}
        onUpdated={refreshTeam}
      />
    </div>
  );
}
