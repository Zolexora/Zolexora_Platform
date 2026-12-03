import { theme } from './theme';
import type { MobileBootstrapResponse, MobilePersona } from '../types/fleetcores';

export interface PersonaMeta {
  key: MobilePersona;
  title: string;
  shortLabel: string;
  tagline: string;
  accentColor: string;
  badgeBg: string;
  workspaceTabTitle: string;
  workspaceTabIcon: string;
  showDutiesTab: boolean;
  showWorkspaceTab: boolean;
}

export const PERSONA_META: Record<MobilePersona, PersonaMeta> = {
  driver: {
    key: 'driver',
    title: 'Driver Console',
    shortLabel: 'Driver',
    tagline: 'Trip execution, milestones & license status',
    accentColor: theme.colors.primaryLight,
    badgeBg: theme.colors.primaryMuted,
    workspaceTabTitle: 'Fleet',
    workspaceTabIcon: '🔧',
    showDutiesTab: true,
    showWorkspaceTab: false,
  },
  vendor: {
    key: 'vendor',
    title: 'Vendor Portal',
    shortLabel: 'Vendor',
    tagline: 'Attached vehicles, drivers & vendor settlements',
    accentColor: theme.colors.warning,
    badgeBg: theme.colors.warningMuted,
    workspaceTabTitle: 'Vendor Hub',
    workspaceTabIcon: '🏭',
    showDutiesTab: false,
    showWorkspaceTab: true,
  },
  driver_vendor: {
    key: 'driver_vendor',
    title: 'Driver-Cum-Vendor',
    shortLabel: 'Driver + Vendor',
    tagline: 'Execute your trips & manage your vendor fleet/payables',
    accentColor: '#C084FC',
    badgeBg: 'rgba(168, 85, 247, 0.15)',
    workspaceTabTitle: 'Vendor Hub',
    workspaceTabIcon: '🏭',
    showDutiesTab: true,
    showWorkspaceTab: true,
  },
  supervisor: {
    key: 'supervisor',
    title: 'Field Supervisor',
    shortLabel: 'Supervisor',
    tagline: 'Live dispatch lanes, driver allocation & shift control',
    accentColor: '#38BDF8',
    badgeBg: theme.colors.infoMuted,
    workspaceTabTitle: 'Dispatch',
    workspaceTabIcon: '📡',
    showDutiesTab: true,
    showWorkspaceTab: true,
  },
  owner_ops: {
    key: 'owner_ops',
    title: 'Operations Command',
    shortLabel: 'Ops Manager',
    tagline: 'Bookings, dispatch tower, fleet & business overview',
    accentColor: theme.colors.success,
    badgeBg: theme.colors.successMuted,
    workspaceTabTitle: 'Operations',
    workspaceTabIcon: '🧭',
    showDutiesTab: true,
    showWorkspaceTab: true,
  },
  fleet_manager: {
    key: 'fleet_manager',
    title: 'Fleet Manager',
    shortLabel: 'Fleet',
    tagline: 'Vehicles, drivers & road compliance readiness',
    accentColor: '#38BDF8',
    badgeBg: theme.colors.infoMuted,
    workspaceTabTitle: 'Fleet',
    workspaceTabIcon: '🚛',
    showDutiesTab: true,
    showWorkspaceTab: true,
  },
  finance_manager: {
    key: 'finance_manager',
    title: 'Finance & Billing',
    shortLabel: 'Finance',
    tagline: 'Invoices, payables, vendor settlements & expenses',
    accentColor: theme.colors.success,
    badgeBg: theme.colors.successMuted,
    workspaceTabTitle: 'Finance',
    workspaceTabIcon: '💳',
    showDutiesTab: false,
    showWorkspaceTab: true,
  },
  client: {
    key: 'client',
    title: 'Client Portal',
    shortLabel: 'Client',
    tagline: 'Book transport, track live trips & check invoices',
    accentColor: '#22D3EE',
    badgeBg: 'rgba(34, 211, 238, 0.14)',
    workspaceTabTitle: 'Portal',
    workspaceTabIcon: '📦',
    showDutiesTab: true,
    showWorkspaceTab: true,
  },
};

export function resolvePersonas(bootstrap: MobileBootstrapResponse | null): {
  primary: MobilePersona;
  available: MobilePersona[];
} {
  if (!bootstrap?.me) {
    return { primary: 'driver', available: ['driver'] };
  }

  const { me, driver, vendor } = bootstrap;
  const role = (me.role_code || '').toLowerCase();
  const hasDriver = !!driver || role === 'driver';
  const hasVendor = !!vendor || role === 'vendor';
  const isDriverVendor = (!!driver && !!vendor) || role === 'driver_vendor' || role === 'dco';

  const available: MobilePersona[] = [];
  const push = (m: MobilePersona) => {
    if (!available.includes(m)) available.push(m);
  };

  if (isDriverVendor) push('driver_vendor');
  if (hasDriver) push('driver');
  if (hasVendor) push('vendor');
  if (available.length === 0) push('driver');

  return { primary: available[0], available };
}
