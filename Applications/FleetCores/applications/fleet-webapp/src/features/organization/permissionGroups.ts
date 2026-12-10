import type { CatalogPermissionItem } from '../../lib/authServiceApi';

export interface CapabilityActionDef {
  code: string;
  name: string;
}

export interface CapabilityPageDef {
  code: string;
  name: string;
  actions: CapabilityActionDef[];
}

export interface CapabilityModuleDef {
  code: string;
  name: string;
  pages: CapabilityPageDef[];
}

export interface CapabilityRegistry {
  code: string;
  name: string;
  modules: CapabilityModuleDef[];
}

export interface GroupedPermissionItem {
  key: string;
  label: string;
  description: string;
  pendingSync?: boolean;
}

export interface PermissionSubgroup {
  code: string;
  name: string;
  items: GroupedPermissionItem[];
}

export interface PermissionModuleGroup {
  code: string;
  name: string;
  subgroups: PermissionSubgroup[];
}

const KNOWN_MODULE_LABELS: Record<string, { name: string; order: number }> = {
  operations: { name: 'Operations', order: 1 },
  fleet: { name: 'Fleet', order: 2 },
  crm: { name: 'CRM & Operating Units', order: 3 },
  finance: { name: 'Finance', order: 4 },
  compliance: { name: 'Compliance & Safety', order: 5 },
  reports: { name: 'Reports', order: 6 },
  identity: { name: 'Identity & Access', order: 7 },
  org_profile: { name: 'Organization Profile', order: 10 },
  org_team: { name: 'Team & Invites', order: 11 },
  org_roles: { name: 'Roles & Access Control', order: 12 },
  org_verification: { name: 'Verification & Payouts', order: 13 },
  org_security: { name: 'Security & Governance', order: 14 },
  common: { name: 'Shared Billing & Common', order: 20 },
  other: { name: 'Other Permissions', order: 99 },
};

function titleCase(raw: string): string {
  return raw
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function resolveOrgSubgroup(resource: string): { modCode: string; pageCode: string; pageName: string } {
  if (resource === 'profile') return { modCode: 'org_profile', pageCode: 'profile', pageName: 'Business Profile' };
  if (resource === 'team') return { modCode: 'org_team', pageCode: 'team', pageName: 'Team Members & Invites' };
  if (resource === 'roles' || resource === 'access') {
    return { modCode: 'org_roles', pageCode: resource, pageName: resource === 'roles' ? 'Roles' : 'Permission Overrides' };
  }
  if (resource === 'verification' || resource === 'payouts') {
    return { modCode: 'org_verification', pageCode: resource, pageName: titleCase(resource) };
  }
  return { modCode: 'org_security', pageCode: resource, pageName: titleCase(resource) };
}

export function groupPermissions(
  permissions: CatalogPermissionItem[],
  registry?: CapabilityRegistry,
  options?: { includePendingFromRegistry?: boolean; search?: string },
): PermissionModuleGroup[] {
  const registryMeta = new Map<
    string,
    {
      moduleCode: string;
      moduleName: string;
      moduleOrder: number;
      pageCode: string;
      pageName: string;
      pageOrder: number;
      actionName: string;
      actionOrder: number;
    }
  >();

  if (registry) {
    registry.modules.forEach((mod, modIdx) => {
      mod.pages.forEach((page, pageIdx) => {
        page.actions.forEach((action, actionIdx) => {
          const key = `fleetcores:${mod.code}_${page.code}:${action.code}`;
          registryMeta.set(key, {
            moduleCode: mod.code,
            moduleName: mod.name,
            moduleOrder: modIdx,
            pageCode: page.code,
            pageName: page.name,
            pageOrder: pageIdx,
            actionName: action.name,
            actionOrder: actionIdx,
          });
        });
      });
    });
  }

  const combined = new Map<string, CatalogPermissionItem & { pendingSync?: boolean }>();
  for (const perm of permissions) {
    combined.set(perm.key, perm);
  }
  if (options?.includePendingFromRegistry && registry) {
    for (const mod of registry.modules) {
      for (const page of mod.pages) {
        for (const action of page.actions) {
          const key = `fleetcores:${mod.code}_${page.code}:${action.code}`;
          if (!combined.has(key)) {
            combined.set(key, {
              key,
              description: `${mod.name} — ${page.name}: ${action.name}`,
              pendingSync: true,
            });
          }
        }
      }
    }
  }

  const q = (options?.search || '').trim().toLowerCase();
  const groupMap = new Map<
    string,
    {
      code: string;
      name: string;
      order: number;
      subgroups: Map<
        string,
        {
          code: string;
          name: string;
          order: number;
          items: Array<GroupedPermissionItem & { actionOrder: number }>;
        }
      >;
    }
  >();

  for (const perm of combined.values()) {
    const meta = registryMeta.get(perm.key);
    let modCode = 'other';
    let modName = KNOWN_MODULE_LABELS.other.name;
    let modOrder = KNOWN_MODULE_LABELS.other.order;
    let pageCode = 'general';
    let pageName = 'General';
    let pageOrder = 50;
    let actionLabel = perm.description;
    let actionOrder = 50;

    if (meta) {
      modCode = meta.moduleCode;
      modName = meta.moduleName;
      modOrder = meta.moduleOrder;
      pageCode = meta.pageCode;
      pageName = meta.pageName;
      pageOrder = meta.pageOrder;
      actionLabel = meta.actionName;
      actionOrder = meta.actionOrder;
    } else {
      const [scopePrefix, resource = 'general', action = ''] = perm.key.split(':');
      if (scopePrefix === 'fleetcores') {
        const prefix = Object.keys(KNOWN_MODULE_LABELS).find((m) => resource.startsWith(`${m}_`));
        if (prefix) {
          modCode = prefix;
          modName = KNOWN_MODULE_LABELS[prefix].name;
          modOrder = KNOWN_MODULE_LABELS[prefix].order;
          pageCode = resource.slice(prefix.length + 1) || 'general';
          pageName = titleCase(pageCode);
        } else {
          pageCode = resource;
          pageName = titleCase(resource);
        }
        actionLabel = action ? `${titleCase(action)} ${pageName}` : perm.description;
      } else if (scopePrefix === 'org') {
        const orgGroup = resolveOrgSubgroup(resource);
        modCode = orgGroup.modCode;
        modName = KNOWN_MODULE_LABELS[modCode]?.name || 'Organization';
        modOrder = KNOWN_MODULE_LABELS[modCode]?.order ?? 15;
        pageCode = orgGroup.pageCode;
        pageName = orgGroup.pageName;
        actionLabel = perm.description || titleCase(action);
      } else if (scopePrefix === 'common') {
        modCode = 'common';
        modName = KNOWN_MODULE_LABELS.common.name;
        modOrder = KNOWN_MODULE_LABELS.common.order;
        pageCode = resource;
        pageName = titleCase(resource);
        actionLabel = perm.description || titleCase(action);
      }
    }

    if (q) {
      const haystack = `${perm.key} ${perm.description} ${modName} ${pageName} ${actionLabel}`.toLowerCase();
      if (!haystack.includes(q)) continue;
    }

    let modEntry = groupMap.get(modCode);
    if (!modEntry) {
      modEntry = { code: modCode, name: modName, order: modOrder, subgroups: new Map() };
      groupMap.set(modCode, modEntry);
    }

    let subEntry = modEntry.subgroups.get(pageCode);
    if (!subEntry) {
      subEntry = { code: pageCode, name: pageName, order: pageOrder, items: [] };
      modEntry.subgroups.set(pageCode, subEntry);
    }

    subEntry.items.push({
      key: perm.key,
      label: actionLabel,
      description: perm.description,
      pendingSync: perm.pendingSync,
      actionOrder,
    });
  }

  return Array.from(groupMap.values())
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
    .map((mod) => ({
      code: mod.code,
      name: mod.name,
      subgroups: Array.from(mod.subgroups.values())
        .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
        .map((sub) => ({
          code: sub.code,
          name: sub.name,
          items: sub.items
            .sort((a, b) => a.actionOrder - b.actionOrder || a.key.localeCompare(b.key))
            .map(({ actionOrder: _ignored, ...rest }) => rest),
        })),
    }));
}
