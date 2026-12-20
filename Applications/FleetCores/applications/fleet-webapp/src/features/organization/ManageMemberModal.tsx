import { useEffect, useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Check, Key, Search, Trash2, UserCheck, Ban } from 'lucide-react';
import { toast } from 'sonner';
import { FormModal } from '../../components/FormModal';
import { PasswordField } from '../../components/password-field';
import { SearchableSelect } from '../../components/SearchableSelect';
import {
  removeCentralMember,
  resetEmployeePassword,
  setMemberPermissionOverride,
  setMemberProductRole,
  updateCentralMember,
  type CatalogPermissionItem,
  type CentralMember,
  type CentralRole,
} from '../../lib/authServiceApi';
import { normalizePhoneInput } from './operationalRoles';
import { groupPermissions, type CapabilityRegistry } from './permissionGroups';

const inputCls =
  'w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none';

interface ManageMemberModalProps {
  member: CentralMember | null;
  orgId: string;
  roles: CentralRole[];
  allCatalogPerms: CatalogPermissionItem[];
  capabilities: CapabilityRegistry | undefined;
  canManage: boolean;
  canAssignProductRole: boolean;
  canOverride: boolean;
  onClose: () => void;
  onUpdated: () => void;
}

type ModalTab = 'profile' | 'access' | 'security';

export function ManageMemberModal({
  member,
  orgId,
  roles,
  allCatalogPerms,
  capabilities,
  canManage,
  canAssignProductRole,
  canOverride,
  onClose,
  onUpdated,
}: ManageMemberModalProps) {
  const defaultTab: ModalTab = canManage ? 'profile' : 'access';
  const [tab, setTab] = useState<ModalTab>(defaultTab);
  const [legalName, setLegalName] = useState('');
  const [phone, setPhone] = useState('');
  const [altPhone, setAltPhone] = useState('');
  const [email, setEmail] = useState('');
  const [orgRoleId, setOrgRoleId] = useState('');
  const [fleetRoleId, setFleetRoleId] = useState('');
  const [permSearch, setPermSearch] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);

  const currentOrgRole = member?.roles.find((r) => r.scope === 'org');
  const currentFleetRole = member?.roles.find((r) => r.scope === 'fleetcores');

  const memberId = member?.id ?? null;

  useEffect(() => {
    if (!memberId) return;
    setTab(canManage ? 'profile' : 'access');
    setPermSearch('');
    setNewPassword('');
    setConfirmRemove(false);
  }, [memberId, canManage]);

  useEffect(() => {
    if (!member) return;
    setLegalName(member.legal_name || member.display_name || '');
    setPhone(member.phone_number || '');
    setAltPhone(member.alt_phone || '');
    setEmail(member.email || '');
    setOrgRoleId(member.roles.find((r) => r.scope === 'org')?.role_id || '');
    setFleetRoleId(member.roles.find((r) => r.scope === 'fleetcores')?.role_id || '');
  }, [member]);

  const orgRoles = useMemo(
    () => roles.filter((r) => r.scope === 'org' && !r.disabled && r.key !== 'owner'),
    [roles],
  );
  const fleetRoles = useMemo(
    () => roles.filter((r) => r.scope === 'fleetcores' && !r.disabled),
    [roles],
  );

  const selectedFleetRoleObj = useMemo(
    () => roles.find((r) => r.id === (fleetRoleId || currentFleetRole?.role_id)),
    [roles, fleetRoleId, currentFleetRole],
  );
  const selectedOrgRoleObj = useMemo(
    () => roles.find((r) => r.id === (orgRoleId || currentOrgRole?.role_id)),
    [roles, orgRoleId, currentOrgRole],
  );

  const basePermSet = useMemo(() => {
    const out = new Set<string>();
    for (const p of selectedOrgRoleObj?.permissions || []) out.add(p);
    for (const p of selectedFleetRoleObj?.permissions || []) out.add(p);
    return out;
  }, [selectedOrgRoleObj, selectedFleetRoleObj]);

  const overrideMap = useMemo(() => {
    const map = new Map<string, 'grant' | 'block'>();
    for (const ov of member?.overrides || []) map.set(ov.permission_key, ov.effect);
    return map;
  }, [member]);

  const groupedPerms = useMemo(
    () => groupPermissions(allCatalogPerms, capabilities, { search: permSearch }),
    [allCatalogPerms, capabilities, permSearch],
  );

  const profileMutation = useMutation({
    mutationFn: () =>
      updateCentralMember(orgId, member!.id, {
        legal_name: legalName.trim() || null,
        email: email.trim() || null,
        phone_number: normalizePhoneInput(phone) ?? null,
        alt_phone: normalizePhoneInput(altPhone) ?? null,
      }),
    onSuccess: () => {
      toast.success('Member profile updated');
      onUpdated();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const statusMutation = useMutation({
    mutationFn: (nextStatus: 'active' | 'suspended') =>
      updateCentralMember(orgId, member!.id, { status: nextStatus }),
    onSuccess: (_, nextStatus) => {
      toast.success(nextStatus === 'active' ? 'Member reactivated' : 'Member suspended');
      onUpdated();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const roleMutation = useMutation({
    mutationFn: async () => {
      if (canManage && orgRoleId && orgRoleId !== currentOrgRole?.role_id) {
        await updateCentralMember(orgId, member!.id, { org_role_id: orgRoleId });
      }
      if (canAssignProductRole && fleetRoleId !== (currentFleetRole?.role_id || '')) {
        await setMemberProductRole(orgId, member!.id, 'fleetcores', fleetRoleId || null);
      }
    },
    onSuccess: () => {
      toast.success('Roles updated');
      onUpdated();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const overrideMutation = useMutation({
    mutationFn: ({ permission, effect }: { permission: string; effect: 'grant' | 'block' | null }) =>
      setMemberPermissionOverride(orgId, member!.id, permission, effect),
    onSuccess: () => {
      toast.success('Permission override saved');
      onUpdated();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const resetPwMutation = useMutation({
    mutationFn: () => resetEmployeePassword(orgId, member!.id, newPassword),
    onSuccess: () => {
      toast.success('Password reset and existing sessions revoked');
      setNewPassword('');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const removeMutation = useMutation({
    mutationFn: () => removeCentralMember(orgId, member!.id),
    onSuccess: () => {
      toast.success('Member removed from organisation');
      onUpdated();
      onClose();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  if (!member) return null;

  const isBusy =
    profileMutation.isPending ||
    statusMutation.isPending ||
    roleMutation.isPending ||
    overrideMutation.isPending ||
    resetPwMutation.isPending ||
    removeMutation.isPending;

  const handleToggleOverride = (permission: string) => {
    if (!canOverride || overrideMutation.isPending) return;
    const isBase = basePermSet.has(permission);
    const existing = overrideMap.get(permission);
    const isActive = existing === 'grant' ? true : existing === 'block' ? false : isBase;
    const nextEffect: 'grant' | 'block' | null = isActive
      ? isBase
        ? 'block'
        : null
      : isBase
        ? null
        : 'grant';
    overrideMutation.mutate({ permission, effect: nextEffect });
  };

  const tabBtn = (key: ModalTab, label: string, show = true) =>
    show ? (
      <button
        type="button"
        onClick={() => setTab(key)}
        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
          tab === key
            ? 'bg-cyan-600 text-white'
            : 'text-slate-400 hover:bg-slate-800 hover:text-white'
        }`}
      >
        {label}
      </button>
    ) : null;

  return (
    <FormModal
      isOpen={Boolean(member)}
      onClose={onClose}
      locked={isBusy}
      size="wide"
      title={`Manage ${member.legal_name || member.display_name || member.zolexora_id}`}
      subtitle={member.zolexora_id}
      footer={
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
        >
          Close
        </button>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-3">
          {tabBtn('profile', 'Profile', canManage)}
          {tabBtn('access', 'Roles & Permissions', canManage || canAssignProductRole || canOverride)}
          {tabBtn('security', 'Security & Status', canManage)}
        </div>

        {tab === 'profile' && canManage && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block text-xs font-medium text-slate-300">
                Legal Name
                <input
                  type="text"
                  className={`${inputCls} mt-1.5`}
                  value={legalName}
                  onChange={(e) => setLegalName(e.target.value)}
                />
              </label>
              <label className="block text-xs font-medium text-slate-300">
                Email
                <input
                  type="email"
                  className={`${inputCls} mt-1.5`}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              <label className="block text-xs font-medium text-slate-300">
                Phone
                <input
                  type="tel"
                  className={`${inputCls} mt-1.5`}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </label>
              <label className="block text-xs font-medium text-slate-300">
                Alt Phone
                <input
                  type="tel"
                  className={`${inputCls} mt-1.5`}
                  value={altPhone}
                  onChange={(e) => setAltPhone(e.target.value)}
                />
              </label>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => profileMutation.mutate()}
                className="rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50 transition"
              >
                {profileMutation.isPending ? 'Saving…' : 'Save Profile'}
              </button>
            </div>
          </div>
        )}

        {tab === 'access' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {canManage && (
                <label className="block text-xs font-medium text-slate-300">
                  Organisation Role
                  <SearchableSelect
                    className={`${inputCls} mt-1.5`}
                    value={orgRoleId}
                    onChange={(e) => setOrgRoleId(e.target.value)}
                  >
                    {orgRoles.map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </SearchableSelect>
                </label>
              )}
              {canAssignProductRole && (
                <label className="block text-xs font-medium text-slate-300">
                  FleetCores Role
                  <SearchableSelect
                    className={`${inputCls} mt-1.5`}
                    value={fleetRoleId}
                    onChange={(e) => setFleetRoleId(e.target.value)}
                  >
                    <option value="">None (Organisation role only)</option>
                    {fleetRoles.map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </SearchableSelect>
                </label>
              )}
            </div>
            {(canManage || canAssignProductRole) && (
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={
                    isBusy ||
                    (orgRoleId === (currentOrgRole?.role_id || '') &&
                      fleetRoleId === (currentFleetRole?.role_id || ''))
                  }
                  onClick={() => roleMutation.mutate()}
                  className="rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50 transition"
                >
                  {roleMutation.isPending ? 'Updating…' : 'Save Roles'}
                </button>
              </div>
            )}

            {canOverride && (
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-white">Permission Overrides</p>
                    <p className="text-[11px] text-slate-400">
                      Click any permission to grant or block it individually (saves immediately).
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
                  {groupedPerms.map((mod) => (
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
                                const isBase = basePermSet.has(p.key);
                                const ov = overrideMap.get(p.key);
                                const active = ov === 'grant' ? true : ov === 'block' ? false : isBase;
                                return (
                                  <button
                                    key={p.key}
                                    type="button"
                                    disabled={overrideMutation.isPending}
                                    onClick={() => handleToggleOverride(p.key)}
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
                                        {ov === 'grant' && <span className="ml-1.5 text-[10px] text-emerald-400">+granted</span>}
                                        {ov === 'block' && <span className="ml-1.5 text-[10px] text-red-400">−blocked</span>}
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
          </div>
        )}

        {tab === 'security' && canManage && (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-white">Account Status</p>
                <p className="text-[11px] text-slate-400">
                  Current status: <strong className="text-slate-200">{member.status}</strong>. Suspending revokes active sessions.
                </p>
              </div>
              {member.status === 'active' ? (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => statusMutation.mutate('suspended')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-700/50 bg-amber-950/40 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-900/50 disabled:opacity-50"
                >
                  <Ban className="h-3.5 w-3.5" /> Suspend Member
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => statusMutation.mutate('active')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700/50 bg-emerald-950/40 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-900/50 disabled:opacity-50"
                >
                  <UserCheck className="h-3.5 w-3.5" /> Reactivate Member
                </button>
              )}
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
              <p className="text-xs font-semibold text-white flex items-center gap-1.5">
                <Key className="h-3.5 w-3.5 text-cyan-400" /> Reset Password
              </p>
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex-1 min-w-[220px]">
                  <PasswordField
                    id="manage-member-reset-password"
                    label="New Password (12+ characters)"
                    minLength={12}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={setNewPassword}
                    labelClassName="text-xs font-medium text-slate-300"
                    inputClassName={`${inputCls} pr-10`}
                  />
                </div>
                <button
                  type="button"
                  disabled={isBusy || newPassword.length < 12}
                  onClick={() => resetPwMutation.mutate()}
                  className="rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                >
                  {resetPwMutation.isPending ? 'Resetting…' : 'Reset Password'}
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-red-900/40 bg-red-950/20 p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-red-200">Remove Member</p>
                <p className="text-[11px] text-red-300/80">
                  Permanently removes this login and revokes all active sessions.
                </p>
              </div>
              {confirmRemove ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setConfirmRemove(false)}
                    className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => removeMutation.mutate()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> {removeMutation.isPending ? 'Removing…' : 'Confirm Remove'}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => setConfirmRemove(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-700/60 px-3 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-900/40"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Remove
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </FormModal>
  );
}
