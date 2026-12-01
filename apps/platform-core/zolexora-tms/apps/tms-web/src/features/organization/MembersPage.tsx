import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Users,
  Shield,
  ShieldAlert,
  Key,
  UserPlus,
  Mail,
  Trash2,
  Ban,
  CheckCircle2,
  RotateCcw,
  Copy,
  Eye,
  Check,
  Search,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../auth/useAuth';
import { FormModal } from '../../components/FormModal';
import { hasAnyPermission } from '../../lib/permissions';
import { BulkCreateMembersModal } from './BulkCreateMembersModal';
import {
  createCentralInvite,
  createEmployeeDirect,
  getMemberAccess,
  getPermissionCatalog,
  listCentralInvites,
  listCentralMembers,
  listCentralRoles,
  removeCentralMember,
  resetEmployeePassword,
  revokeCentralInvite,
  setMemberPermissionOverride,
  setMemberProductRole,
  updateCentralMember,
  type CentralMember,
  type CentralRole,
} from '../../lib/authServiceApi';
import { ensureOperationalRoles, isLegacyHiddenRole, normalizePhoneInput } from './operationalRoles';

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

  const [selectedMember, setSelectedMember] = useState<CentralMember | null>(null);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [explainMemberId, setExplainMemberId] = useState<string | null>(null);

  // Invite modal state
  const [inviteKind, setInviteKind] = useState<'person' | 'employee'>('person');
  const [inviteEmail, setInviteEmail] = useState('');
  const [invitePhone, setInvitePhone] = useState('');
  const [inviteRoleId, setInviteRoleId] = useState('');
  const [shareLink, setShareLink] = useState<string | null>(null);

  // Unified Create Member & Login state (Staff, Client, Driver, Vendor)
  const [legalName, setLegalName] = useState('');
  const [phone, setPhone] = useState('');
  const [altPhone, setAltPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [createRoleId, setCreateRoleId] = useState('');
  const [permSearch, setPermSearch] = useState('');
  const [extraGrants, setExtraGrants] = useState<Set<string>>(() => new Set());
  const [extraBlocks, setExtraBlocks] = useState<Set<string>>(() => new Set());

  // Manage Member contact edit + override picker
  const [editLegalName, setEditLegalName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editAltPhone, setEditAltPhone] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [overridePerm, setOverridePerm] = useState('');
  const [overrideEffect, setOverrideEffect] = useState<'grant' | 'block'>('grant');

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

  const { data: invites = [] } = useQuery({
    queryKey: ['central-invites', zolexoraOrgId],
    queryFn: () => listCentralInvites(zolexoraOrgId!),
    enabled: !!zolexoraOrgId && canInvite,
  });

  const { data: catalog } = useQuery({
    queryKey: ['central-catalog', 'tms'],
    queryFn: () => getPermissionCatalog('tms'),
    enabled: !!zolexoraOrgId && (canOverride || canManageRoles || canInvite),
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

  // Unified assignable roles: Client, Driver, Vendor + custom roles (hides Owner and legacy Admin/Manager/Member)
  const assignableRoles = useMemo(
    () => roles.filter((r) => !r.disabled && r.key !== 'owner' && !isLegacyHiddenRole(r)),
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

  useEffect(() => {
    if (selectedMember) {
      setEditLegalName(selectedMember.legal_name || selectedMember.display_name || '');
      setEditPhone(selectedMember.phone_number || '');
      setEditAltPhone(selectedMember.alt_phone || '');
      setEditEmail(selectedMember.email || '');
    }
  }, [selectedMember?.id]);

  const allCatalogPerms = useMemo(
    () => [
      ...(catalog?.products?.filter((p) => p.product === 'tms' && p.status === 'active').map((p) => ({ key: p.key, description: p.description })) || []),
      ...(catalog?.common || []),
      ...(catalog?.org || []),
    ],
    [catalog],
  );

  const baseRolePermSet = useMemo(
    () => new Set(selectedCreateRole?.permissions || []),
    [selectedCreateRole],
  );

  const refreshTeam = () => {
    queryClient.invalidateQueries({ queryKey: ['central-members', zolexoraOrgId] });
    queryClient.invalidateQueries({ queryKey: ['central-invites', zolexoraOrgId] });
    queryClient.invalidateQueries({ queryKey: ['central-roles', zolexoraOrgId] });
    if (explainMemberId) {
      queryClient.invalidateQueries({ queryKey: ['central-member-access', zolexoraOrgId, explainMemberId] });
    }
  };

  const resolveRolePayload = (roleId: string) => {
    const role = assignableRoles.find((r) => r.id === roleId);
    if (!role) return {};
    if (role.scope === 'org') return { org_role_id: role.id };
    return {
      ...(memberFallbackOrgRole ? { org_role_id: memberFallbackOrgRole.id } : {}),
      product_roles: { [role.scope]: role.id },
    };
  };

  const updateMemberMutation = useMutation({
    mutationFn: ({
      memberId,
      patch,
    }: {
      memberId: string;
      patch: {
        org_role_id?: string;
        status?: 'active' | 'suspended';
        legal_name?: string | null;
        email?: string | null;
        phone_number?: string | null;
        alt_phone?: string | null;
      };
    }) => updateCentralMember(zolexoraOrgId!, memberId, patch),
    onSuccess: (updated) => {
      toast.success('Member updated');
      setSelectedMember(updated);
      refreshTeam();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const assignProductRoleMutation = useMutation({
    mutationFn: ({ memberId, roleId }: { memberId: string; roleId: string | null }) =>
      setMemberProductRole(zolexoraOrgId!, memberId, 'tms', roleId),
    onSuccess: () => {
      toast.success('Role updated');
      refreshTeam();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const overrideMutation = useMutation({
    mutationFn: ({ memberId, permission, effect }: { memberId: string; permission: string; effect: 'grant' | 'block' | null }) =>
      setMemberPermissionOverride(zolexoraOrgId!, memberId, permission, effect),
    onSuccess: () => {
      toast.success('Permission override saved');
      setOverridePerm('');
      refreshTeam();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const removeMemberMutation = useMutation({
    mutationFn: (memberId: string) => removeCentralMember(zolexoraOrgId!, memberId),
    onSuccess: () => {
      toast.success('Member removed');
      setSelectedMember(null);
      refreshTeam();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const resetPasswordMutation = useMutation({
    mutationFn: (memberId: string) => resetEmployeePassword(zolexoraOrgId!, memberId),
    onSuccess: (res) => {
      if (res.link) {
        setShareLink(res.link);
        toast.success('Reset link generated');
      } else {
        toast.success('Password reset link sent via email');
      }
      refreshTeam();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const inviteMutation = useMutation({
    mutationFn: () =>
      createCentralInvite(zolexoraOrgId!, {
        kind: inviteKind,
        email: inviteEmail.trim() || undefined,
        phone_number: inviteKind === 'employee' ? normalizePhoneInput(invitePhone) : undefined,
        ...resolveRolePayload(inviteRoleId),
      }),
    onSuccess: (res) => {
      toast.success('Invitation created');
      setShowInviteModal(false);
      setInviteEmail('');
      setInvitePhone('');
      if (res.link) setShareLink(res.link);
      refreshTeam();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const createMemberMutation = useMutation({
    mutationFn: () => {
      const rolePayload = selectedCreateRole ? resolveRolePayload(selectedCreateRole.id) : {};
      const overrides = canOverride
        ? [
            ...[...extraGrants].filter((p) => !baseRolePermSet.has(p)).map((permission) => ({ permission, effect: 'grant' as const })),
            ...[...extraBlocks].filter((p) => baseRolePermSet.has(p)).map((permission) => ({ permission, effect: 'block' as const })),
          ]
        : undefined;
      return createEmployeeDirect({
        org_id: zolexoraOrgId!,
        legal_name: legalName.trim() || undefined,
        phone_number: normalizePhoneInput(phone),
        alt_phone: normalizePhoneInput(altPhone),
        email: email.trim() || undefined,
        password,
        ...rolePayload,
        ...(overrides && overrides.length > 0 ? { overrides } : {}),
      });
    },
    onSuccess: (res) => {
      toast.success(`Member & login created (${res.employee.zolexora_id})`);
      setShowCreateModal(false);
      setLegalName('');
      setPhone('');
      setAltPhone('');
      setEmail('');
      setPassword('');
      setPermSearch('');
      setExtraGrants(new Set());
      setExtraBlocks(new Set());
      refreshTeam();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const revokeInviteMutation = useMutation({
    mutationFn: (inviteId: string) => revokeCentralInvite(zolexoraOrgId!, inviteId),
    onSuccess: () => {
      toast.success('Invitation revoked');
      refreshTeam();
    },
    onError: (err: Error) => toast.error(err.message),
  });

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

  const liveSelected = selectedMember
    ? members.find((m) => m.id === selectedMember.id) || selectedMember
    : null;

  const filteredCatalogPerms = allCatalogPerms.filter((p) => {
    const q = permSearch.trim().toLowerCase();
    if (!q) return true;
    return p.key.toLowerCase().includes(q) || p.description.toLowerCase().includes(q);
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
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <h2 className="text-2xl font-semibold text-white flex items-center gap-2">
            <Users className="h-6 w-6 text-cyan-400" />
            Members &amp; Logins
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Create staff, Client, Driver, and Vendor accounts with login credentials and custom permissions ({' '}
            <span className="font-mono text-slate-300">{zolexoraOrgId}</span>).
          </p>
        </div>

        {canInvite && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setShowBulkModal(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
            >
              <Upload className="h-4 w-4" /> Bulk Create
            </button>
            <button
              type="button"
              onClick={() => setShowInviteModal(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
            >
              <UserPlus className="h-4 w-4" /> Invite Member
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

      {shareLink && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-cyan-700/40 bg-cyan-950/30 p-4 text-xs">
          <div className="min-w-0">
            <p className="font-semibold text-cyan-300">Share this secure link (valid 7 days):</p>
            <p className="font-mono text-slate-200 truncate mt-1">{shareLink}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(shareLink);
                toast.success('Copied link');
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-cyan-700/40 px-3 py-1.5 text-cyan-200 hover:bg-cyan-900/40"
            >
              <Copy className="h-3.5 w-3.5" /> Copy
            </button>
            <button
              type="button"
              onClick={() => setShareLink(null)}
              className="rounded-lg px-2 py-1 text-slate-400 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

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
            {members.map((member) => {
              const orgRole = member.roles.find((r) => r.scope === 'org');
              const tmsRole = member.roles.find((r) => r.scope === 'tms');
              const isOwner = orgRole?.key === 'owner';
              const displayRole = isOwner
                ? 'Owner'
                : tmsRole?.name || (orgRole && !isLegacyHiddenRole(orgRole) ? orgRole.name : 'Unassigned');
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
                  <td className="px-5 py-4 text-right space-x-3 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => setExplainMemberId(member.id)}
                      className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-cyan-300"
                    >
                      <Eye className="h-3.5 w-3.5" /> Explain
                    </button>
                    {!isOwner && (canManage || canAssignProductRole || canOverride) && (
                      <button
                        type="button"
                        onClick={() => setSelectedMember(member)}
                        className="text-xs font-medium text-cyan-400 hover:text-cyan-300"
                      >
                        Manage
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Pending Invitations */}
      {canInvite && invites.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Mail className="h-4 w-4 text-cyan-400" />
            Pending Invitations ({invites.length})
          </h3>
          <div className="divide-y divide-slate-800">
            {invites.map((inv) => (
              <div key={inv.id} className="flex items-center justify-between py-2.5 text-xs">
                <div>
                  <span className="font-medium text-slate-200">{inv.email || inv.phone_number}</span>
                  <span className="ml-2 text-slate-400 capitalize">({inv.kind}{inv.reset ? ' password reset' : ''})</span>
                  <span className="ml-2 text-slate-500">Expires {new Date(inv.expires_at).toLocaleDateString()}</span>
                </div>
                <button
                  type="button"
                  onClick={() => revokeInviteMutation.mutate(inv.id)}
                  className="text-red-400 hover:text-red-300"
                >
                  Revoke
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Manage Member Modal */}
      {liveSelected && (
        <FormModal
          onClose={() => setSelectedMember(null)}
          size="compact"
          title={`Manage ${liveSelected.legal_name || liveSelected.display_name || liveSelected.email || liveSelected.zolexora_id}`}
          subtitle={<span className="font-mono">{liveSelected.zolexora_id} · {liveSelected.kind}</span>}
          bodyClassName="space-y-5"
          footer={
            <button
              type="button"
              onClick={() => setSelectedMember(null)}
              className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
            >
              Close
            </button>
          }
        >
          {canManage && liveSelected.kind === 'employee' && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
              <p className="text-xs font-semibold text-slate-300">Member Details</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block text-xs text-slate-300 sm:col-span-2">
                  Legal Name
                  <input className={`${inputCls} mt-1`} value={editLegalName} onChange={(e) => setEditLegalName(e.target.value)} />
                </label>
                <label className="block text-xs text-slate-300">
                  Phone
                  <input className={`${inputCls} mt-1`} placeholder="+919876543210" value={editPhone} onChange={(e) => setEditPhone(e.target.value)} />
                </label>
                <label className="block text-xs text-slate-300">
                  Alt Phone
                  <input className={`${inputCls} mt-1`} placeholder="+919876543211" value={editAltPhone} onChange={(e) => setEditAltPhone(e.target.value)} />
                </label>
                <label className="block text-xs text-slate-300 sm:col-span-2">
                  Email
                  <input type="email" className={`${inputCls} mt-1`} value={editEmail} onChange={(e) => setEditEmail(e.target.value)} />
                </label>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={updateMemberMutation.isPending}
                  onClick={() =>
                    updateMemberMutation.mutate({
                      memberId: liveSelected.id,
                      patch: {
                        legal_name: editLegalName.trim() || null,
                        phone_number: normalizePhoneInput(editPhone) || null,
                        alt_phone: normalizePhoneInput(editAltPhone) || null,
                        email: editEmail.trim() || null,
                      },
                    })
                  }
                  className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-slate-700"
                >
                  Save Details
                </button>
              </div>
            </div>
          )}

          {(canManage || canAssignProductRole) && (
            <label className="block text-xs font-medium text-slate-300">
              Role
              <select
                className={`${inputCls} mt-1.5`}
                value={
                  liveSelected.roles.find((r) => r.scope === 'tms')?.role_id ||
                  liveSelected.roles.find((r) => r.scope === 'org' && !isLegacyHiddenRole(r))?.role_id ||
                  ''
                }
                disabled={updateMemberMutation.isPending || assignProductRoleMutation.isPending}
                onChange={async (e) => {
                  const chosen = assignableRoles.find((r) => r.id === e.target.value);
                  if (!chosen) {
                    assignProductRoleMutation.mutate({ memberId: liveSelected.id, roleId: null });
                    return;
                  }
                  if (chosen.scope === 'org') {
                    updateMemberMutation.mutate({ memberId: liveSelected.id, patch: { org_role_id: chosen.id } });
                  } else {
                    if (memberFallbackOrgRole && liveSelected.roles.find((r) => r.scope === 'org')?.role_id !== memberFallbackOrgRole.id) {
                      await updateMemberMutation.mutateAsync({ memberId: liveSelected.id, patch: { org_role_id: memberFallbackOrgRole.id } });
                    }
                    assignProductRoleMutation.mutate({ memberId: liveSelected.id, roleId: chosen.id });
                  }
                }}
              >
                <option value="">-- Select Role --</option>
                {assignableRoles.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </label>
          )}

          {canOverride && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
              <p className="text-xs font-semibold text-slate-300">Permission Overrides</p>
              <div className="flex gap-2">
                <select className={`${inputCls} flex-1`} value={overridePerm} onChange={(e) => setOverridePerm(e.target.value)}>
                  <option value="">Select permission…</option>
                  {allCatalogPerms.map((p) => (
                    <option key={p.key} value={p.key}>{p.key}</option>
                  ))}
                </select>
                <select className={`${inputCls} w-28`} value={overrideEffect} onChange={(e) => setOverrideEffect(e.target.value as 'grant' | 'block')}>
                  <option value="grant">Grant</option>
                  <option value="block">Block</option>
                </select>
                <button
                  type="button"
                  disabled={!overridePerm || overrideMutation.isPending}
                  onClick={() => overrideMutation.mutate({ memberId: liveSelected.id, permission: overridePerm, effect: overrideEffect })}
                  className="rounded-lg bg-cyan-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
                >
                  Apply
                </button>
              </div>
              {liveSelected.overrides.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {liveSelected.overrides.map((ov) => (
                    <span
                      key={ov.permission_key}
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] border ${
                        ov.effect === 'grant'
                          ? 'border-emerald-700/40 bg-emerald-950/40 text-emerald-300'
                          : 'border-red-700/40 bg-red-950/40 text-red-300'
                      }`}
                    >
                      {ov.effect}: {ov.permission_key}
                      <button
                        type="button"
                        onClick={() => overrideMutation.mutate({ memberId: liveSelected.id, permission: ov.permission_key, effect: null })}
                        className="ml-1 hover:text-white"
                        title="Clear override"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {canManage && (
            <div className="flex flex-wrap gap-2 border-t border-slate-800 pt-4">
              <button
                type="button"
                onClick={() =>
                  updateMemberMutation.mutate({
                    memberId: liveSelected.id,
                    patch: { status: liveSelected.status === 'active' ? 'suspended' : 'active' },
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-700/50 bg-amber-950/30 px-3 py-2 text-xs font-medium text-amber-300 hover:bg-amber-950/60"
              >
                <Ban className="h-3.5 w-3.5" />
                {liveSelected.status === 'active' ? 'Suspend' : 'Reactivate'}
              </button>
              {liveSelected.kind === 'employee' && (
                <button
                  type="button"
                  onClick={() => resetPasswordMutation.mutate(liveSelected.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Force Password Reset
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (window.confirm('Remove this member and revoke all their sessions?')) {
                    removeMemberMutation.mutate(liveSelected.id);
                  }
                }}
                className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-xs font-medium text-red-300 hover:bg-red-900/50"
              >
                <Trash2 className="h-3.5 w-3.5" /> Remove
              </button>
            </div>
          )}
        </FormModal>
      )}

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

      {/* Invite Member Modal */}
      <FormModal
        isOpen={showInviteModal}
        onClose={() => setShowInviteModal(false)}
        size="compact"
        title="Invite Team Member"
        onSubmit={(e) => {
          e.preventDefault();
          inviteMutation.mutate();
        }}
        footer={
          <>
            <button type="button" onClick={() => setShowInviteModal(false)} className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition">Cancel</button>
            <button type="submit" disabled={inviteMutation.isPending} className="rounded-xl bg-cyan-600 px-4 py-2 text-sm font-semibold text-white hover:bg-cyan-500 disabled:opacity-50 transition">
              {inviteMutation.isPending ? 'Sending…' : 'Send Invite'}
            </button>
          </>
        }
      >
        <div className="grid grid-cols-2 rounded-xl bg-slate-950 p-1 border border-slate-800 text-xs">
          {(['person', 'employee'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setInviteKind(k)}
              className={`py-2 rounded-lg font-medium capitalize ${inviteKind === k ? 'bg-slate-800 text-white' : 'text-slate-400'}`}
            >
              {k === 'person' ? 'Person (Zolexora Account)' : 'Staff / Partner'}
            </button>
          ))}
        </div>
        <label className="block text-xs font-medium text-slate-300">
          Email {inviteKind === 'employee' ? '(or leave blank for phone invite)' : ''}
          <input
            type="email"
            required={inviteKind === 'person'}
            className={`${inputCls} mt-1.5`}
            placeholder={inviteKind === 'person' ? 'person@example.com' : 'member@company.com'}
            value={inviteEmail}
            onChange={(e) => setInviteEmail(e.target.value)}
          />
        </label>
        {inviteKind === 'employee' && (
          <label className="block text-xs font-medium text-slate-300">
            Phone Number (optional)
            <input
              type="tel"
              className={`${inputCls} mt-1.5`}
              placeholder="+919876543210"
              value={invitePhone}
              onChange={(e) => setInvitePhone(e.target.value)}
            />
          </label>
        )}
        <label className="block text-xs font-medium text-slate-300">
          Role
          <select className={`${inputCls} mt-1.5`} value={inviteRoleId} onChange={(e) => setInviteRoleId(e.target.value)}>
            <option value="">-- Select Role --</option>
            {assignableRoles.map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
          </select>
        </label>
      </FormModal>

      {/* Unified Create Member & Login Modal (Staff, Client, Driver, Vendor) */}
      <FormModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        size="wide"
        title="Create Member & Login"
        subtitle={`Create a Client, Driver, Vendor, or Staff login belonging to ${zolexoraOrgId}.`}
        onSubmit={(e) => {
          e.preventDefault();
          createMemberMutation.mutate();
        }}
        footer={
          <>
            <button type="button" onClick={() => setShowCreateModal(false)} className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition">Cancel</button>
            <button type="submit" disabled={createMemberMutation.isPending} className="rounded-xl bg-cyan-600 px-4 py-2 text-sm font-semibold text-white hover:bg-cyan-500 disabled:opacity-50 transition">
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
            <select
              className={`${inputCls} mt-1.5`}
              value={selectedCreateRole?.id || ''}
              onChange={(e) => {
                setCreateRoleId(e.target.value);
                setExtraGrants(new Set());
                setExtraBlocks(new Set());
              }}
            >
              {assignableRoles.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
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
            Initial Password (12+ characters) *
            <input
              type="password"
              required
              minLength={12}
              className={`${inputCls} mt-1.5`}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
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

            <div className="max-h-56 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 pr-1">
              {filteredCatalogPerms.map((p) => {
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
                      <span className="block font-mono text-[11px] truncate text-cyan-300">
                        {p.key}
                        {stateTag === 'extra' && <span className="ml-1.5 text-[10px] text-emerald-400">+added</span>}
                        {stateTag === 'removed' && <span className="ml-1.5 text-[10px] text-red-400">−removed</span>}
                      </span>
                      <span className="block text-[11px] text-slate-400 truncate">{p.description}</span>
                    </span>
                  </button>
                );
              })}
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
        onSuccess={refreshTeam}
      />
    </div>
  );
}
