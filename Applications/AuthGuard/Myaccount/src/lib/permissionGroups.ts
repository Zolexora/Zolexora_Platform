export interface RawPermissionItem {
  key: string;
  description: string;
}

export interface GroupedPermissionItem {
  key: string;
  label: string;
  description: string;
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

const KNOWN_MODULES: Record<string, { name: string; order: number }> = {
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

const PAGE_LABELS: Record<string, { name: string; order: number }> = {
  bookings: { name: 'Bookings', order: 1 },
  duties: { name: 'Duties', order: 2 },
  dispatch: { name: 'Dispatch Board', order: 3 },
  vehicle_driver_assignments: { name: 'Driver-Vehicle Pairing', order: 4 },
  trips: { name: 'Trips & POD', order: 5 },
  rosters: { name: 'Shift Rosters', order: 6 },
  routes: { name: 'Routes', order: 7 },
  tracking: { name: 'Live GPS Tracking', order: 8 },
  services: { name: 'Services & Master Sheet', order: 9 },
  devices: { name: 'GPS Devices', order: 10 },
  vehicles: { name: 'Vehicles', order: 1 },
  drivers: { name: 'Drivers', order: 2 },
  operating_units: { name: 'Operating Units', order: 1 },
  clients: { name: 'Clients', order: 2 },
  vendors: { name: 'Vendors', order: 3 },
  billing: { name: 'Billing', order: 1 },
  vendor_payments: { name: 'Vendor Payments', order: 2 },
  rate_cards: { name: 'Rate Cards', order: 3 },
  expenses: { name: 'Expenses', order: 4 },
  records: { name: 'Compliance Records & Rules', order: 1 },
  operations: { name: 'Operations Reports', order: 1 },
  finance: { name: 'Finance Reports', order: 2 },
  users: { name: 'Users & Roles', order: 1 },
};

const ACTION_ORDER: Record<string, number> = {
  view: 1,
  create: 2,
  edit: 3,
  assign: 4,
  dispatch: 5,
  complete: 6,
  verify: 7,
  approve: 8,
  generate: 9,
  process: 10,
  manage: 11,
  manage_rules: 12,
  override: 13,
  export: 14,
  cancel: 15,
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

function extractReadableAction(description: string, fallback: string): string {
  const idx = description.lastIndexOf(': ');
  if (idx !== -1 && idx + 2 < description.length) {
    return description.slice(idx + 2).trim();
  }
  return description || fallback;
}

export function groupPermissions(
  permissions: RawPermissionItem[],
  search = '',
): PermissionModuleGroup[] {
  const q = search.trim().toLowerCase();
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

  for (const perm of permissions) {
    const [scopePrefix, resource = 'general', action = ''] = perm.key.split(':');
    let modCode = 'other';
    let modName = KNOWN_MODULES.other.name;
    let modOrder = KNOWN_MODULES.other.order;
    let pageCode = 'general';
    let pageName = 'General';
    let pageOrder = 50;
    let actionLabel = perm.description;
    const actionOrder = ACTION_ORDER[action] ?? 50;

    if (scopePrefix === 'fleetcores') {
      const modPrefix = Object.keys(KNOWN_MODULES).find((m) => resource.startsWith(`${m}_`));
      if (modPrefix) {
        modCode = modPrefix;
        modName = KNOWN_MODULES[modPrefix].name;
        modOrder = KNOWN_MODULES[modPrefix].order;
        pageCode = resource.slice(modPrefix.length + 1) || 'general';
      } else {
        pageCode = resource;
      }
      const knownPage = PAGE_LABELS[pageCode];
      pageName = knownPage?.name ?? titleCase(pageCode);
      pageOrder = knownPage?.order ?? 50;
      actionLabel = extractReadableAction(perm.description, `${titleCase(action)} ${pageName}`);
    } else if (scopePrefix === 'org') {
      const orgGroup = resolveOrgSubgroup(resource);
      modCode = orgGroup.modCode;
      modName = KNOWN_MODULES[modCode]?.name || 'Organization';
      modOrder = KNOWN_MODULES[modCode]?.order ?? 15;
      pageCode = orgGroup.pageCode;
      pageName = orgGroup.pageName;
      actionLabel = perm.description || titleCase(action);
    } else if (scopePrefix === 'common') {
      modCode = 'common';
      modName = KNOWN_MODULES.common.name;
      modOrder = KNOWN_MODULES.common.order;
      pageCode = resource;
      pageName = titleCase(resource);
      actionLabel = perm.description || titleCase(action);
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
