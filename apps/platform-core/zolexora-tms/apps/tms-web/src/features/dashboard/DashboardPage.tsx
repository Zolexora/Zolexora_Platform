import { useQuery } from '@tanstack/react-query';
import {
  Truck,
  CalendarCheck,
  ClipboardList,
  Radio,
  Users,
  Building2,
  ArrowRight,
  Plus,
  Clock,
  Shield,
  ShieldAlert,
  FileText,
  Receipt,
  UserPlus,
  UserCheck,
  UserCog,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiClient } from '../../lib/api';
import { useAuth } from '../auth/useAuth';
import { useApplicationRuntime } from '../../providers/ApplicationRuntimeProvider';
import { resolveServiceConfig } from '../../lib/serviceConfig';
import { ClientDashboardPage } from '../client-dashboard/ClientDashboardPage';
import {
  canManageMembers,
  canViewComplianceDashboard,
  canViewOrgProfile,
  hasAnyPermission,
} from '../../lib/permissions';
import type {
  Booking,
  Customer,
  Driver,
  Duty,
  DutyLifecycleStatus,
  Vehicle,
  Vendor,
} from '../../types';

interface ComplianceSummaryRecord {
  id: string;
  entity_type: string;
  status: string;
}

interface DashboardInvoice {
  id: string;
  invoice_number?: string | null;
  status: string;
  amount_due?: number | string;
  grand_total?: number | string;
}

interface DashboardExpense {
  id: string;
  amount: number | string;
}

function dutyStatusClass(status: DutyLifecycleStatus): string {
  switch (status) {
    case 'UNASSIGNED':
      return 'bg-amber-500/10 text-amber-300 border border-amber-500/20';
    case 'ASSIGNED':
    case 'ALLOCATED':
    case 'DRIVER_ACCEPTANCE_PENDING':
      return 'bg-silver-900/30 text-silver-400 border border-silver-700/20';
    case 'ACCEPTED':
    case 'DISPATCHED':
      return 'bg-navy-800/40 text-silver-300 border border-navy-600/30';
    case 'ARRIVED_PICKUP':
    case 'IN_TRANSIT':
    case 'ARRIVED_DROP':
      return 'bg-indigo-500/15 text-indigo-300 border border-indigo-500/30';
    case 'DUTY_COMPLETED':
      return 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/20';
    case 'CANCELLED':
      return 'bg-rose-500/10 text-rose-400 border border-rose-500/20';
    default:
      return 'bg-slate-700/20 text-slate-400';
  }
}

export function DashboardPage() {
  const auth = useAuth();
  const { organisation, authMe, isCommander } = auth;
  const runtime = useApplicationRuntime();
  const serviceConfig = resolveServiceConfig(runtime, authMe?.workspace_type);

  const isClientExperience =
    (serviceConfig.client && !serviceConfig.service_provider) ||
    authMe?.workspace_type === 'CLIENT' ||
    organisation?.workspace_type === 'CLIENT' ||
    (authMe?.role_code || '').trim().toLowerCase() === 'client';

  if (isClientExperience) {
    return <ClientDashboardPage />;
  }

  // Permission flags (only fetch widgets the caller actually has rights to inspect)
  const canBookings = hasAnyPermission(auth, [['operations', 'bookings', 'view'], ['operations', 'bookings', 'create']]);
  const canCreateBooking = hasAnyPermission(auth, [['operations', 'bookings', 'create']]);
  const canDuties = hasAnyPermission(auth, [['operations', 'duties', 'view'], ['operations', 'dispatch', 'view']]);
  const canDispatch = hasAnyPermission(auth, [['operations', 'dispatch', 'view'], ['operations', 'dispatch', 'assign']]);
  const canVehicles = hasAnyPermission(auth, [['fleet', 'vehicles', 'view'], ['operations', 'dispatch', 'view']]);
  const canDrivers = hasAnyPermission(auth, [['fleet', 'drivers', 'view'], ['operations', 'dispatch', 'view']]);
  const canClients = auth.hasPermission('crm', 'clients', 'view');
  const canVendors = auth.hasPermission('crm', 'vendors', 'view');
  const canCompliance = canViewComplianceDashboard(auth);
  const canBilling = auth.hasPermission('finance', 'billing', 'view');
  const canExpenses = hasAnyPermission(auth, [['finance', 'expenses', 'view'], ['finance', 'expenses', 'create']]);
  const canOnboard = canManageMembers(auth);
  const canOrgProfile = canViewOrgProfile(auth);

  const { data: duties = [], isLoading: dutiesLoading } = useQuery({
    queryKey: ['dashboard-duties'],
    queryFn: () => apiClient<Duty[]>('/api/v1/duties?limit=200'),
    enabled: canDuties,
  });

  const { data: bookings = [] } = useQuery({
    queryKey: ['dashboard-bookings'],
    queryFn: () => apiClient<Booking[]>('/api/v1/bookings?limit=200'),
    enabled: canBookings,
  });

  const { data: vehicles = [] } = useQuery({
    queryKey: ['dashboard-vehicles'],
    queryFn: () => apiClient<Vehicle[]>('/api/v1/vehicles'),
    enabled: canVehicles,
  });

  const { data: drivers = [] } = useQuery({
    queryKey: ['dashboard-drivers'],
    queryFn: () => apiClient<Driver[]>('/api/v1/drivers'),
    enabled: canDrivers,
  });

  const { data: customers = [] } = useQuery({
    queryKey: ['dashboard-customers'],
    queryFn: () => apiClient<Customer[]>('/api/v1/crm/clients'),
    enabled: canClients,
  });

  const { data: vendors = [] } = useQuery({
    queryKey: ['dashboard-vendors'],
    queryFn: () => apiClient<Vendor[]>('/api/v1/vendors'),
    enabled: canVendors,
  });

  const { data: complianceRecords = [] } = useQuery({
    queryKey: ['dashboard-compliance'],
    queryFn: () => apiClient<ComplianceSummaryRecord[]>('/api/v1/compliance/records'),
    enabled: canCompliance,
  });

  const { data: invoices = [] } = useQuery({
    queryKey: ['dashboard-invoices'],
    queryFn: () => apiClient<DashboardInvoice[]>('/api/v1/invoices'),
    enabled: canBilling,
  });

  const { data: expenses = [] } = useQuery({
    queryKey: ['dashboard-expenses'],
    queryFn: () => apiClient<DashboardExpense[]>('/api/v1/expenses'),
    enabled: canExpenses,
  });

  const activeDuties = duties.filter((d) => d.status !== 'DUTY_COMPLETED' && d.status !== 'CANCELLED');
  const unassignedDuties = activeDuties.filter((d) => d.status === 'UNASSIGNED');
  const liveOnRoadDuties = duties.filter((d) => ['ARRIVED_PICKUP', 'IN_TRANSIT', 'ARRIVED_DROP'].includes(d.status));
  const completedDutiesCount = duties.filter((d) => d.status === 'DUTY_COMPLETED').length;

  const availableVehicles = vehicles.filter((v) => v.status === 'AVAILABLE').length;
  const availableDrivers = drivers.filter((d) => d.status === 'AVAILABLE').length;
  const onDutyDrivers = drivers.filter((d) => d.status === 'ON_DUTY').length;

  const pendingRequests = bookings.filter((r) => r.status === 'DRAFT' || r.status === 'REQUESTED');
  const confirmedBookings = bookings.filter((b) => b.status === 'CONFIRMED').length;

  const complianceAttention = complianceRecords.filter((r) =>
    ['EXPIRED', 'EXPIRING_SOON', 'MISSING', 'VERIFICATION_REQUIRED', 'REJECTED'].includes(r.status),
  );
  const outstandingAmount = invoices
    .filter((i) => ['FINALIZED', 'PARTIALLY_PAID'].includes(i.status))
    .reduce((sum, i) => sum + Number(i.amount_due ?? i.grand_total ?? 0), 0);
  const totalExpenses = expenses.reduce((sum, e) => sum + Number(e.amount ?? 0), 0);

  const recentActiveDuties = activeDuties.slice(0, 6);
  const hasAnyWidget =
    canDuties || canBookings || canVehicles || canDrivers || canClients || canVendors || canCompliance || canBilling || canExpenses;

  const roleBadgeLabel = isCommander
    ? 'Commander Clearance'
    : authMe?.role_code
      ? `${authMe.role_code} View`
      : 'Member Workspace';

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="relative overflow-hidden rounded-2xl border border-navy-600/20 bg-gradient-to-r from-navy-950/60 via-slate-900/60 to-slate-900/60 p-6 sm:p-8 shadow-xl">
        <div className="relative z-10 flex flex-col md:flex-row md:items-center md:justify-between gap-6">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-navy-600/20 px-3 py-1 text-xs font-semibold text-silver-400 border border-navy-600/30">
                Role Dashboard
              </span>
              <span className="rounded-full bg-silver-900/40 px-3 py-1 text-xs font-semibold text-silver-300 border border-silver-700/30">
                {roleBadgeLabel}
              </span>
              {canDuties && unassignedDuties.length > 0 && (
                <Link
                  to="/duties"
                  className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-semibold text-amber-300 border border-amber-500/30 hover:bg-amber-500/25 transition"
                >
                  <Clock className="h-3 w-3" />
                  {unassignedDuties.length} {unassignedDuties.length === 1 ? 'duty needs' : 'duties need'} crew
                </Link>
              )}
              {canCompliance && complianceAttention.length > 0 && (
                <Link
                  to="/compliance"
                  className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/15 px-3 py-1 text-xs font-semibold text-rose-300 border border-rose-500/30 hover:bg-rose-500/25 transition"
                >
                  <ShieldAlert className="h-3 w-3" />
                  {complianceAttention.length} compliance alerts
                </Link>
              )}
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
              {organisation?.name || 'Zolexora TMS Workspace'}
            </h1>
            <p className="max-w-2xl text-sm text-slate-400">
              Live modules and metrics generated from your active role and permissions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {canCreateBooking && (
              <Link
                to="/bookings"
                className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-navy-800/30 hover:bg-navy-500 transition"
              >
                <Plus className="h-4 w-4" />
                New Booking
              </Link>
            )}
            {canDispatch && (
              <Link
                to="/dispatch"
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-slate-800 transition"
              >
                <Radio className="h-4 w-4 text-silver-400" />
                Dispatch Tower
              </Link>
            )}
            {canCompliance && (
              <Link
                to="/compliance"
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-slate-800 transition"
              >
                <Shield className="h-4 w-4 text-cyan-400" />
                Compliance
              </Link>
            )}
            {canOnboard && (
              <Link
                to="/settings/members"
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-slate-800 transition"
              >
                <UserPlus className="h-4 w-4 text-cyan-400" />
                Members &amp; Onboarding
              </Link>
            )}
            {canOrgProfile && (
              <Link
                to="/orgprofile"
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-slate-800 transition"
              >
                <Building2 className="h-4 w-4 text-slate-300" />
                Org Profile
              </Link>
            )}
          </div>
        </div>
      </div>

      {/* Permission-Driven KPI Cards */}
      {hasAnyWidget && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {canDuties && (
            <Link to="/duties" className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 hover:border-navy-600/40 transition">
              <div className="flex items-center justify-between">
                <div className="rounded-xl bg-navy-600/15 p-2.5 text-silver-400"><ClipboardList className="h-5 w-5" /></div>
                <ArrowRight className="h-4 w-4 text-slate-600 group-hover:text-silver-400 transition" />
              </div>
              <div className="mt-4">
                <p className="text-2xl font-bold text-white">{dutiesLoading ? '…' : activeDuties.length}</p>
                <p className="text-xs font-medium text-slate-400 mt-0.5">Active Duties</p>
                <p className="text-[11px] text-slate-500 mt-1">
                  {unassignedDuties.length} unassigned · {liveOnRoadDuties.length} on road
                </p>
              </div>
            </Link>
          )}

          {canBookings && (
            <Link to="/bookings" className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 hover:border-amber-500/40 transition">
              <div className="flex items-center justify-between">
                <div className="rounded-xl bg-amber-500/15 p-2.5 text-amber-400"><CalendarCheck className="h-5 w-5" /></div>
                <ArrowRight className="h-4 w-4 text-slate-600 group-hover:text-amber-400 transition" />
              </div>
              <div className="mt-4">
                <p className="text-2xl font-bold text-white">{bookings.length}</p>
                <p className="text-xs font-medium text-slate-400 mt-0.5">Bookings Pipeline</p>
                <p className="text-[11px] text-slate-500 mt-1">
                  {pendingRequests.length} awaiting confirmation · {confirmedBookings} confirmed
                </p>
              </div>
            </Link>
          )}

          {canVehicles && (
            <Link to="/compliance/vehicles" className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 hover:border-cyan-500/40 transition">
              <div className="flex items-center justify-between">
                <div className="rounded-xl bg-cyan-500/15 p-2.5 text-cyan-400"><Truck className="h-5 w-5" /></div>
                <ArrowRight className="h-4 w-4 text-slate-600 group-hover:text-cyan-400 transition" />
              </div>
              <div className="mt-4">
                <p className="text-2xl font-bold text-white">{availableVehicles} / {vehicles.length}</p>
                <p className="text-xs font-medium text-slate-400 mt-0.5">Vehicles Available</p>
                <p className="text-[11px] text-slate-500 mt-1">{vehicles.length - availableVehicles} deployed or maintenance</p>
              </div>
            </Link>
          )}

          {canDrivers && (
            <Link to="/compliance/drivers" className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 hover:border-emerald-500/40 transition">
              <div className="flex items-center justify-between">
                <div className="rounded-xl bg-emerald-500/15 p-2.5 text-emerald-400"><Users className="h-5 w-5" /></div>
                <ArrowRight className="h-4 w-4 text-slate-600 group-hover:text-emerald-400 transition" />
              </div>
              <div className="mt-4">
                <p className="text-2xl font-bold text-white">{availableDrivers} / {drivers.length}</p>
                <p className="text-xs font-medium text-slate-400 mt-0.5">Drivers Available</p>
                <p className="text-[11px] text-slate-500 mt-1">{onDutyDrivers} currently on duty</p>
              </div>
            </Link>
          )}

          {canCompliance && (
            <Link to="/compliance" className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 hover:border-rose-500/40 transition">
              <div className="flex items-center justify-between">
                <div className="rounded-xl bg-rose-500/15 p-2.5 text-rose-400"><ShieldAlert className="h-5 w-5" /></div>
                <ArrowRight className="h-4 w-4 text-slate-600 group-hover:text-rose-400 transition" />
              </div>
              <div className="mt-4">
                <p className="text-2xl font-bold text-white">{complianceAttention.length}</p>
                <p className="text-xs font-medium text-slate-400 mt-0.5">Compliance Attention</p>
                <p className="text-[11px] text-slate-500 mt-1">{complianceRecords.length} total tracked records</p>
              </div>
            </Link>
          )}

          {canBilling && (
            <Link to="/invoices" className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 hover:border-indigo-500/40 transition">
              <div className="flex items-center justify-between">
                <div className="rounded-xl bg-indigo-500/15 p-2.5 text-indigo-400"><FileText className="h-5 w-5" /></div>
                <ArrowRight className="h-4 w-4 text-slate-600 group-hover:text-indigo-400 transition" />
              </div>
              <div className="mt-4">
                <p className="text-2xl font-bold text-white">
                  ₹{Math.round(outstandingAmount).toLocaleString('en-IN')}
                </p>
                <p className="text-xs font-medium text-slate-400 mt-0.5">Receivables Due</p>
                <p className="text-[11px] text-slate-500 mt-1">{invoices.length} invoices recorded</p>
              </div>
            </Link>
          )}

          {canExpenses && (
            <Link to="/expenses" className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 hover:border-amber-500/40 transition">
              <div className="flex items-center justify-between">
                <div className="rounded-xl bg-amber-500/15 p-2.5 text-amber-400"><Receipt className="h-5 w-5" /></div>
                <ArrowRight className="h-4 w-4 text-slate-600 group-hover:text-amber-400 transition" />
              </div>
              <div className="mt-4">
                <p className="text-2xl font-bold text-white">
                  ₹{Math.round(totalExpenses).toLocaleString('en-IN')}
                </p>
                <p className="text-xs font-medium text-slate-400 mt-0.5">Tracked Expenses</p>
                <p className="text-[11px] text-slate-500 mt-1">{expenses.length} entries submitted</p>
              </div>
            </Link>
          )}

          {(canClients || canVendors) && (
            <Link
              to={canClients ? '/compliance/customers' : '/compliance/vendors'}
              className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 hover:border-slate-600 transition"
            >
              <div className="flex items-center justify-between">
                <div className="rounded-xl bg-slate-800 p-2.5 text-slate-300"><Building2 className="h-5 w-5" /></div>
                <ArrowRight className="h-4 w-4 text-slate-600 group-hover:text-slate-300 transition" />
              </div>
              <div className="mt-4">
                <p className="text-2xl font-bold text-white">
                  {canClients && canVendors
                    ? `${customers.length} / ${vendors.length}`
                    : canClients
                      ? customers.length
                      : vendors.length}
                </p>
                <p className="text-xs font-medium text-slate-400 mt-0.5">
                  {canClients && canVendors ? 'Clients / Vendors' : canClients ? 'Active Clients' : 'Active Vendors'}
                </p>
                <p className="text-[11px] text-slate-500 mt-1">Managed in Compliance Dashboard</p>
              </div>
            </Link>
          )}
        </div>
      )}

      {/* Role-Specific Operational Workspace */}
      {!hasAnyWidget ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-8 text-center space-y-3">
          <h2 className="text-lg font-semibold text-white">Welcome to your workspace</h2>
          <p className="text-sm text-slate-400 max-w-md mx-auto">
            Your current role has minimal operational widgets assigned. Manage your personal account and 2FA settings from User Profile.
          </p>
          <div className="pt-2">
            <Link
              to="/userprofile"
              className="inline-flex items-center gap-2 rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 transition"
            >
              Open User Profile
            </Link>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {canDuties && (
            <div className="lg:col-span-2 rounded-2xl border border-slate-800 bg-slate-900/60 overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
                <div>
                  <h2 className="text-base font-semibold text-white">Live Duties &amp; Dispatch Queue</h2>
                  <p className="text-xs text-slate-400">{completedDutiesCount} duties completed total</p>
                </div>
                <Link to="/duties" className="text-xs font-semibold text-silver-400 hover:text-silver-300 inline-flex items-center gap-1">
                  Open Duty Desk <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>

              {recentActiveDuties.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-400">
                  No active duties right now.
                </div>
              ) : (
                <div className="divide-y divide-slate-800/70">
                  {recentActiveDuties.map((duty) => (
                    <div key={duty.id} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-6 py-4 hover:bg-slate-800/25 transition">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <span className="font-mono text-sm font-semibold text-white">{duty.duty_number}</span>
                          <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${dutyStatusClass(duty.status)}`}>
                            {duty.status}
                          </span>
                        </div>
                        <p className="text-xs text-slate-400 truncate">
                          {duty.booking?.customer_name || 'Direct Booking'} · Pickup {new Date(duty.scheduled_start_time).toLocaleString()}
                        </p>
                      </div>
                      <div className="flex items-center gap-4 shrink-0 text-xs">
                        <span className={`inline-flex items-center gap-1 ${duty.driver?.full_name ? 'text-slate-300' : 'text-amber-400'}`}>
                          <UserCheck className="h-3.5 w-3.5" />
                          {duty.driver?.full_name || 'No Driver'}
                        </span>
                        <span className={`inline-flex items-center gap-1 ${duty.vehicle?.registration_number ? 'text-slate-300' : 'text-amber-400'}`}>
                          <Truck className="h-3.5 w-3.5" />
                          {duty.vehicle?.registration_number || 'No Vehicle'}
                        </span>
                        <Link to={canDispatch ? '/dispatch' : '/duties'} className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700">
                          Manage
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {canBookings && (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
                <h2 className="text-base font-semibold text-white">Booking Requests</h2>
                <Link to="/bookings" className="text-xs font-semibold text-silver-400 hover:text-silver-300 inline-flex items-center gap-1">
                  View all <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
              {pendingRequests.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  No pending booking requests.
                </div>
              ) : (
                <div className="divide-y divide-slate-800/70">
                  {pendingRequests.slice(0, 6).map((req) => (
                    <div key={req.id} className="px-6 py-3.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold text-white">{req.booking_number}</span>
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300 border border-amber-500/30">
                          {req.status}
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 truncate">
                        {customers.find((c) => c.id === req.customer_id)?.name || req.service_type} · {req.booking_type}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {!canDuties && !canBookings && (
            <div className="lg:col-span-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-6 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <UserCog className="h-5 w-5 text-cyan-400" />
                <div>
                  <p className="text-sm font-semibold text-white">Account &amp; Role Scope</p>
                  <p className="text-xs text-slate-400">Only sections granted to {roleBadgeLabel} are active and queried.</p>
                </div>
              </div>
              <Link to="/userprofile" className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700">
                My User Profile
              </Link>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
