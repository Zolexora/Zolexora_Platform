import type { AuthCheckContext } from '../components/PermissionRoute';

export function canViewOrgProfile(auth: AuthCheckContext): boolean {
  return (
    auth.isCommander ||
    auth.hasAuthPermission('org:profile:edit') ||
    auth.hasAuthPermission('org:security:manage')
  );
}

export function canViewOperatingUnits(auth: AuthCheckContext): boolean {
  return (
    canViewOrgProfile(auth) ||
    auth.hasPermission('crm', 'operating_units', 'view') ||
    auth.hasAuthPermission('fleetcores:crm_operating_units:view')
  );
}

export function canManageRoles(auth: AuthCheckContext): boolean {
  return (
    auth.isCommander ||
    auth.hasAuthPermission('org:roles:manage') ||
    auth.hasAuthPermission('org:roles:assign') ||
    auth.hasAuthPermission('org:team:manage') ||
    auth.hasPermission('identity', 'users', 'manage')
  );
}

export function canManageMembers(auth: AuthCheckContext): boolean {
  return (
    auth.isCommander ||
    auth.hasPermission('identity', 'users', 'manage') ||
    auth.hasAuthPermission('org:team:invite') ||
    auth.hasAuthPermission('org:team:manage') ||
    auth.hasPermission('crm', 'clients', 'create') ||
    auth.hasPermission('crm', 'vendors', 'create') ||
    auth.hasPermission('fleet', 'drivers', 'create')
  );
}

/** Whether the current account can open the consolidated General Settings page. */
export function canViewGeneralSettings(auth: AuthCheckContext): boolean {
  return (
    canViewOrgProfile(auth) ||
    canViewOperatingUnits(auth) ||
    canManageRoles(auth) ||
    canManageMembers(auth) ||
    canViewBookingServiceSettings(auth) ||
    canViewRateCardSettings(auth)
  );
}

export function canViewBookingServiceSettings(auth: AuthCheckContext): boolean {
  return hasAnyPermission(auth, [
    ['operations', 'services', 'view'],
    ['operations', 'services', 'create'],
    ['operations', 'bookings', 'view'],
  ]);
}

export function canViewRateCardSettings(auth: AuthCheckContext): boolean {
  return hasAnyPermission(auth, [
    ['finance', 'rate_cards', 'view'],
    ['finance', 'billing', 'view'],
  ]);
}

export function canViewVehiclesCompliance(auth: AuthCheckContext): boolean {
  return hasAnyPermission(auth, [
    ['fleet', 'vehicles', 'view'],
    ['fleet', 'vehicles', 'view_all'],
    ['fleet', 'vehicles', 'transfer_request'],
    ['fleet', 'vehicles', 'transfer_approve'],
    ['compliance', 'records', 'view'],
    ['compliance', 'records', 'verify'],
  ]);
}

export function canViewComplianceDashboard(auth: AuthCheckContext): boolean {
  return (
    canViewVehiclesCompliance(auth) ||
    auth.hasPermission('compliance', 'records', 'manage_rules') ||
    auth.hasAuthPermission('compliance.view') ||
    auth.hasPermission('fleet', 'drivers', 'view') ||
    auth.hasPermission('crm', 'clients', 'view') ||
    auth.hasPermission('crm', 'vendors', 'view')
  );
}

export function hasAnyPermission(
  auth: AuthCheckContext,
  checks: Array<[string, string, string] | string>,
): boolean {
  if (auth.isCommander) return true;
  return checks.some((c) =>
    typeof c === 'string' ? auth.hasAuthPermission(c) : auth.hasPermission(c[0], c[1], c[2]),
  );
}
