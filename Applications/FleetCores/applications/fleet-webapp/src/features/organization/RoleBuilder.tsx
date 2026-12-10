import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Search,
  Shield,
} from 'lucide-react';
import { FormModal } from '../../components/FormModal';
import { apiClient } from '../../lib/api';
import {
  createCentralRole,
  getPermissionCatalog,
  updateCentralRole,
  type CatalogPermissionItem,
  type CentralRole,
} from '../../lib/authServiceApi';
import { groupPermissions, type CapabilityRegistry } from './permissionGroups';
import { SearchableSelect } from '../../components/SearchableSelect';

interface RoleBuilderProps {
  orgId: string;
  role: CentralRole | null;
  onClose: () => void;
  onSuccess: () => void;
}

export function RoleBuilder({ orgId, role, onClose, onSuccess }: RoleBuilderProps) {
  const queryClient = useQueryClient();
  const [scope, setScope] = useState<'fleetcores' | 'org'>(
    (role?.scope as 'fleetcores' | 'org') || 'fleetcores',
  );
  const [name, setName] = useState(role?.name || '');
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set(role?.permissions || []));
  const [blockedKeys, setBlockedKeys] = useState<Set<string>>(new Set(role?.blocks || []));
  const [search, setSearch] = useState('');
  const [collapsedModules, setCollapsedModules] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [syncMessage, setSyncMessage] = useState('');

  const { data: catalog, isLoading } = useQuery({
    queryKey: ['central-catalog', 'fleetcores'],
    queryFn: () => getPermissionCatalog('fleetcores'),
  });

  const { data: capabilities } = useQuery({
    queryKey: ['fleetcores-capabilities'],
    queryFn: () => apiClient<CapabilityRegistry>('/api/v1/capabilities'),
  });

  useEffect(() => {
    if (role) {
      setScope((role.scope as 'fleetcores' | 'org') || 'fleetcores');
      setName(role.name);
      setSelectedKeys(new Set(role.permissions || []));
      setBlockedKeys(new Set(role.blocks || []));
    }
  }, [role]);

  const isBuiltIn = !!role?.built_in;

  const availablePermissions: CatalogPermissionItem[] = useMemo(() => {
    if (!catalog) return [];
    const common = catalog.common || [];
    if (scope === 'org') {
      return [...(catalog.org || []), ...common];
    }
    const productPerms = (catalog.products || [])
      .filter((p) => p.product === 'fleetcores' && p.status === 'active')
      .map((p) => ({ key: p.key, description: p.description }));
    return [...productPerms, ...common];
  }, [catalog, scope]);

  const activeCatalogKeySet = useMemo(
    () => new Set(availablePermissions.map((p) => p.key)),
    [availablePermissions],
  );

  const groupedModules = useMemo(
    () =>
      groupPermissions(availablePermissions, capabilities, {
        includePendingFromRegistry: scope === 'fleetcores',
        search,
      }),
    [availablePermissions, capabilities, scope, search],
  );

  const pendingSyncCount = useMemo(() => {
    let count = 0;
    for (const mod of groupedModules) {
      for (const sub of mod.subgroups) {
        for (const item of sub.items) {
          if (item.pendingSync) count += 1;
        }
      }
    }
    return count;
  }, [groupedModules]);

  const syncCatalogMutation = useMutation({
    mutationFn: () =>
      apiClient<{ synced: boolean; reason?: string }>('/api/v1/capabilities/sync', {
        method: 'POST',
      }),
    onSuccess: (res) => {
      if (res.synced) {
        setSyncMessage('Permissions catalog synced with Auth Service.');
        void queryClient.invalidateQueries({ queryKey: ['central-catalog', 'fleetcores'] });
      } else {
        setSyncMessage(res.reason || 'Catalog sync skipped on backend.');
      }
    },
    onError: (err: Error) => setSyncMessage(err.message || 'Failed to sync catalog'),
  });

  const saveMutation = useMutation({
    mutationFn: () => {
      if (role) {
        if (isBuiltIn) {
          return updateCentralRole(orgId, role.id, { blocks: [...blockedKeys] });
        }
        return updateCentralRole(orgId, role.id, {
          name: name.trim(),
          permissions: [...selectedKeys].filter((k) => activeCatalogKeySet.has(k)),
        });
      }
      return createCentralRole(orgId, {
        scope,
        name: name.trim(),
        permissions: [...selectedKeys].filter((k) => activeCatalogKeySet.has(k)),
      });
    },
    onSuccess: () => onSuccess(),
    onError: (err: Error) => setError(err.message || 'Failed to save role'),
  });

  const currentSet = isBuiltIn ? blockedKeys : selectedKeys;

  const setKeyState = (keys: string[], checked: boolean) => {
    const actionable = keys.filter((k) => activeCatalogKeySet.has(k));
    if (actionable.length === 0) return;
    const updater = (prev: Set<string>) => {
      const next = new Set(prev);
      for (const k of actionable) {
        if (checked) next.add(k);
        else next.delete(k);
      }
      return next;
    };
    if (isBuiltIn) setBlockedKeys(updater);
    else setSelectedKeys(updater);
  };

  const toggleKey = (key: string, pendingSync?: boolean) => {
    if (pendingSync) return;
    setKeyState([key], !currentSet.has(key));
  };

  const toggleCollapseModule = (code: string) => {
    setCollapsedModules((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!isBuiltIn && !name.trim()) {
      setError('Role name is required');
      return;
    }
    saveMutation.mutate();
  };

  return (
    <FormModal
      onClose={onClose}
      size="wide"
      title={
        <span className="inline-flex items-center gap-2.5">
          <Shield className="h-5 w-5 text-cyan-400" />
          {isBuiltIn
            ? `Configure Built-in Role: ${role?.name}`
            : role
            ? `Edit Role: ${role.name}`
            : 'Create Centralised Role'}
        </span>
      }
      error={error}
      onSubmit={handleSubmit}
      bodyClassName="space-y-5"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saveMutation.isPending}
            className="rounded-xl bg-cyan-600 px-6 py-2 text-sm font-semibold text-white hover:bg-cyan-500 disabled:opacity-50 transition"
          >
            {saveMutation.isPending
              ? 'Saving…'
              : isBuiltIn
              ? 'Save Blocks'
              : role
              ? 'Update Role'
              : 'Create Role'}
          </button>
        </>
      }
    >
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-slate-300 mb-1.5">Role Scope</label>
          <SearchableSelect
            value={scope}
            disabled={!!role}
            onChange={(e) => {
              setScope(e.target.value as 'fleetcores' | 'org');
              setSelectedKeys(new Set());
            }}
            className="w-full rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none disabled:opacity-60"
          >
            <option value="fleetcores">Fleetcores Product Role (Operations, Fleet, CRM, Finance…)</option>
            <option value="org">Business Role (org:* &amp; common:*)</option>
          </SearchableSelect>
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-300 mb-1.5">Role Name</label>
          <input
            type="text"
            required
            disabled={isBuiltIn}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Fleet Dispatcher"
            className="w-full rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-sm text-white focus:border-cyan-500 focus:outline-none disabled:opacity-60"
          />
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <h4 className="text-sm font-semibold uppercase tracking-wider text-slate-400">
            {isBuiltIn
              ? `Select permissions to BLOCK from this built-in role (${blockedKeys.size} blocked)`
              : `Select Permissions (${selectedKeys.size} selected)`}
          </h4>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-500 absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search module or permission..."
                className="w-56 rounded-lg border border-slate-700 bg-slate-900 pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => setCollapsedModules(new Set())}
              className="rounded-lg border border-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:bg-slate-800"
            >
              Expand All
            </button>
            <button
              type="button"
              onClick={() => setCollapsedModules(new Set(groupedModules.map((g) => g.code)))}
              className="rounded-lg border border-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:bg-slate-800"
            >
              Collapse All
            </button>
          </div>
        </div>

        {(pendingSyncCount > 0 || syncMessage) && scope === 'fleetcores' && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
            <span>
              {syncMessage ||
                `${pendingSyncCount} permission(s) defined in FleetCores are not yet active in the Auth Service catalog.`}
            </span>
            <button
              type="button"
              disabled={syncCatalogMutation.isPending}
              onClick={() => syncCatalogMutation.mutate()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${syncCatalogMutation.isPending ? 'animate-spin' : ''}`} />
              {syncCatalogMutation.isPending ? 'Syncing...' : 'Sync Catalog'}
            </button>
          </div>
        )}

        {isLoading ? (
          <div className="py-8 text-center text-slate-400">Loading permission catalog…</div>
        ) : groupedModules.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-xl">
            No permissions match &ldquo;{search}&rdquo;.
          </div>
        ) : (
          <div className="space-y-3 max-h-[55vh] overflow-y-auto pr-1">
            {groupedModules.map((mod) => {
              const allModuleKeys = mod.subgroups.flatMap((s) =>
                s.items.filter((i) => !i.pendingSync).map((i) => i.key),
              );
              const selectedInModule = allModuleKeys.filter((k) => currentSet.has(k)).length;
              const allModuleChecked =
                allModuleKeys.length > 0 && selectedInModule === allModuleKeys.length;
              const isCollapsed = !search.trim() && collapsedModules.has(mod.code);

              return (
                <div
                  key={mod.code}
                  className="rounded-xl border border-slate-800 bg-slate-950/50 overflow-hidden"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/70 px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => toggleCollapseModule(mod.code)}
                      className="flex items-center gap-2 text-left"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="h-4 w-4 text-slate-400" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-slate-400" />
                      )}
                      <span className="text-sm font-semibold text-white">{mod.name}</span>
                      <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-cyan-300">
                        {selectedInModule}/{allModuleKeys.length}
                      </span>
                    </button>

                    {allModuleKeys.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setKeyState(allModuleKeys, !allModuleChecked)}
                        className="text-[11px] font-medium text-cyan-400 hover:text-cyan-300"
                      >
                        {allModuleChecked
                          ? isBuiltIn
                            ? 'Unblock Group'
                            : 'Clear Group'
                          : isBuiltIn
                          ? 'Block Group'
                          : 'Select All in Group'}
                      </button>
                    )}
                  </div>

                  {!isCollapsed && (
                    <div className="p-3 space-y-3">
                      {mod.subgroups.map((sub) => {
                        const subKeys = sub.items.filter((i) => !i.pendingSync).map((i) => i.key);
                        const subCheckedCount = subKeys.filter((k) => currentSet.has(k)).length;
                        const subAllChecked =
                          subKeys.length > 0 && subCheckedCount === subKeys.length;

                        return (
                          <div key={`${mod.code}-${sub.code}`} className="space-y-1.5">
                            <div className="flex items-center justify-between px-1">
                              <span className="text-xs font-semibold text-slate-300">
                                {sub.name}{' '}
                                <span className="text-[11px] font-normal text-slate-500">
                                  ({subCheckedCount}/{subKeys.length})
                                </span>
                              </span>
                              {subKeys.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => setKeyState(subKeys, !subAllChecked)}
                                  className="text-[11px] text-slate-400 hover:text-cyan-300"
                                >
                                  {subAllChecked ? 'Clear' : 'Select All'}
                                </button>
                              )}
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                              {sub.items.map((perm) => {
                                const checked = currentSet.has(perm.key);
                                return (
                                  <button
                                    key={perm.key}
                                    type="button"
                                    disabled={perm.pendingSync}
                                    onClick={() => toggleKey(perm.key, perm.pendingSync)}
                                    className={`flex items-start gap-2.5 rounded-lg border p-2.5 text-left transition ${
                                      perm.pendingSync
                                        ? 'border-slate-800/60 bg-slate-900/30 opacity-55 cursor-not-allowed'
                                        : checked
                                        ? isBuiltIn
                                          ? 'border-red-700/50 bg-red-950/30'
                                          : 'border-cyan-600/50 bg-cyan-950/30'
                                        : 'border-slate-800 bg-slate-900/40 hover:border-slate-700'
                                    }`}
                                  >
                                    <span
                                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                        checked
                                          ? isBuiltIn
                                            ? 'bg-red-600 border-red-600 text-white'
                                            : 'bg-cyan-600 border-cyan-600 text-white'
                                          : 'border-slate-600 bg-slate-900'
                                      }`}
                                    >
                                      {checked && <Check className="h-3 w-3" />}
                                    </span>
                                    <span className="min-w-0 flex-1">
                                      <span className="flex items-center gap-1.5 text-xs font-medium text-white">
                                        <span className="truncate">{perm.label}</span>
                                        {perm.pendingSync && (
                                          <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                                            Sync needed
                                          </span>
                                        )}
                                      </span>
                                      <span className="block font-mono text-[10px] text-slate-400 truncate mt-0.5">
                                        {perm.key}
                                      </span>
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </FormModal>
  );
}
