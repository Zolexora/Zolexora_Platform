import {
  createCentralRole,
  type CentralCatalog,
  type CentralRole,
} from '../../lib/authServiceApi';

export const LEGACY_HIDDEN_ORG_ROLE_KEYS = new Set(['admin', 'manager', 'member']);

/** Normalizes 10-digit Indian numbers to E.164 while keeping explicit +... numbers untouched. */
export function normalizePhoneInput(raw: string): string | undefined {
  const cleaned = raw.trim().replace(/[\s\-()]/g, '');
  if (!cleaned) return undefined;
  if (/^\+[1-9][0-9]{7,14}$/.test(cleaned)) return cleaned;
  if (/^[6-9][0-9]{9}$/.test(cleaned)) return `+91${cleaned}`;
  return cleaned;
}

export function isLegacyHiddenRole(role: Pick<CentralRole, 'built_in' | 'key'>): boolean {
  return !!role.built_in && LEGACY_HIDDEN_ORG_ROLE_KEYS.has(role.key.toLowerCase());
}

export const DEFAULT_OPERATIONAL_ROLES: Array<{
  key: string;
  name: string;
  preferredPermissions: string[];
}> = [
  {
    key: 'client',
    name: 'Client',
    preferredPermissions: [
      'fleetcores:operations_bookings:view',
      'fleetcores:operations_bookings:create',
      'fleetcores:operations_duties:view',
      'fleetcores:operations_tracking:view',
      'fleetcores:finance_billing:view',
      'common:billing:view',
    ],
  },
  {
    key: 'driver',
    name: 'Driver',
    preferredPermissions: [
      'fleetcores:operations_duties:view',
      'fleetcores:operations_tracking:view',
      'fleetcores:operations_tracking:create',
      'fleetcores:fleet_vehicles:view',
    ],
  },
  {
    key: 'vendor',
    name: 'Vendor',
    preferredPermissions: [
      'fleetcores:fleet_drivers:view',
      'fleetcores:fleet_vehicles:view',
      'fleetcores:operations_duties:view',
      'fleetcores:finance_vendor_payments:view',
    ],
  },
];

const ensureInFlight = new Map<string, Promise<boolean>>();

/** Ensures Client, Driver, and Vendor Fleetcores roles exist once per org when catalog & permissions are ready. */
export async function ensureOperationalRoles(
  orgId: string,
  roles: CentralRole[],
  catalog: CentralCatalog | undefined,
  canManageRoles: boolean,
): Promise<boolean> {
  if (!orgId || !canManageRoles || !catalog) return false;
  const activeCatalogKeys = new Set<string>([
    ...(catalog.common || []).map((p) => p.key),
    ...(catalog.products || [])
      .filter((p) => p.product === 'fleetcores' && p.status === 'active')
      .map((p) => p.key),
  ]);
  const existingKeys = new Set(roles.map((r) => r.key.toLowerCase()));
  const existingNames = new Set(roles.map((r) => r.name.trim().toLowerCase()));
  const missing = DEFAULT_OPERATIONAL_ROLES.filter(
    (def) => !existingKeys.has(def.key) && !existingNames.has(def.name.toLowerCase()),
  );
  if (missing.length === 0) return false;

  const inflightKey = `${orgId}:${missing.map((m) => m.key).join(',')}`;
  const current = ensureInFlight.get(inflightKey);
  if (current) return current;

  const task = (async () => {
    let createdAny = false;
    for (const def of missing) {
      const perms = def.preferredPermissions.filter((k) => activeCatalogKeys.has(k));
      try {
        await createCentralRole(orgId, { scope: 'fleetcores', name: def.name, permissions: perms });
        createdAny = true;
      } catch {
        // Ignore race/conflict or missing permission cleanly
      }
    }
    return createdAny;
  })().finally(() => {
    ensureInFlight.delete(inflightKey);
  });

  ensureInFlight.set(inflightKey, task);
  return task;
}
