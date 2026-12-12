import { Suspense, lazy, useEffect, useState } from 'react';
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
  CheckCircle2,
  XCircle,
  Navigation,
  Maximize2,
  Minimize2,
  MapPin,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { apiClient } from '../../lib/api';
import { useAuth } from '../auth/useAuth';
import { useApplicationRuntime } from '../../providers/ApplicationRuntimeProvider';
import { resolveServiceConfig } from '../../lib/serviceConfig';
import {
  canManageMembers,
  canViewComplianceDashboard,
  canViewOrgProfile,
  hasAnyPermission,
} from '../../lib/permissions';
import type { DutyLifecycleStatus } from '../../types';

const ClientDashboardPage = lazy(() =>
  import('../client-dashboard/ClientDashboardPage').then((m) => ({ default: m.ClientDashboardPage })),
);

interface DashboardSummaryDuty {
  id: string;
  duty_number: string;
  status: DutyLifecycleStatus;
  scheduled_start_time: string | null;
  booking?: { customer_name?: string | null; pickup_address?: string; drop_address?: string };
  driver?: { full_name?: string } | null;
  vehicle?: { registration_number?: string } | null;
}

interface DashboardSummaryBooking {
  id: string;
  booking_number: string;
  booking_type: string;
  service_type?: string | null;
  customer_name?: string | null;
  status: string;
}

interface DashboardSummaryResponse {
  counts: {
    vehicles_total: number;
    available_vehicles: number;
    drivers_total: number;
    available_drivers: number;
    on_duty_drivers: number;
    customers_total: number;
    vendors_total: number;
    bookings_total: number;
    pending_bookings: number;
    confirmed_bookings: number;
    duties_total: number;
    active_duties: number;
    unassigned_duties: number;
    live_on_road_duties: number;
    pending_acceptance_duties?: number;
    dispatched_duties?: number;
    completed_duties: number;
    cancelled_duties?: number;
    rejected_duties?: number;
    compliance_attention: number;
    invoices_total: number;
    outstanding_amount: number;
    total_expenses: number;
  };
  recent_active_duties: DashboardSummaryDuty[];
  recent_pending_requests: DashboardSummaryBooking[];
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
    case 'STARTED':
      return 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30';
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
  const navigate = useNavigate();
  const auth = useAuth();
  const { organisation, authMe, isCommander } = auth;
  const runtime = useApplicationRuntime();
  const serviceConfig = resolveServiceConfig(runtime, authMe?.workspace_type);

  const isClientExperience =
    (serviceConfig.client && !serviceConfig.service_provider) ||
    authMe?.workspace_type === 'CLIENT' ||
    organisation?.workspace_type === 'CLIENT' ||
    (authMe?.role_code || '').trim().toLowerCase() === 'client';

  // Permission flags (only render widgets the caller actually has rights to inspect)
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
  const hasAnyWidget =
    canDuties || canBookings || canVehicles || canDrivers || canClients || canVendors || canCompliance || canBilling || canExpenses;

  const [isQueueFullscreen, setIsQueueFullscreen] = useState(false);

  useEffect(() => {
    if (!isQueueFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsQueueFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isQueueFullscreen]);

  const { data: summary, isLoading: summaryLoading } = useQuery({
    queryKey: ['dashboard-summary', organisation?.id],
    queryFn: () => apiClient<DashboardSummaryResponse>('/api/v1/auth/dashboard-summary'),
    enabled: !isClientExperience && hasAnyWidget && !!organisation?.id,
  });

  const { data: expandedDuties, isLoading: expandedDutiesLoading } = useQuery({
    queryKey: ['dashboard-live-duties-full', organisation?.id],
    queryFn: () => apiClient<DashboardSummaryDuty[]>('/api/v1/duties?limit=200'),
    enabled: !isClientExperience && canDuties && isQueueFullscreen && !!organisation?.id,
  });

  if (isClientExperience) {
    return (
      <Suspense fallback={<div className="p-8 text-sm text-slate-400">Loading client portal...</div>}>
        <ClientDashboardPage />
      </Suspense>
    );
  }

  const c = summary?.counts;
  const dutiesTotal = c?.duties_total ?? 0;
  const activeDutiesCount = c?.active_duties ?? 0;
  const unassignedDutiesCount = c?.unassigned_duties ?? 0;
  const liveOnRoadDutiesCount = c?.live_on_road_duties ?? 0;
  const pendingAcceptanceDutiesCount = c?.pending_acceptance_duties ?? 0;
  const dispatchedDutiesCount = c?.dispatched_duties ?? 0;
  const completedDutiesCount = c?.completed_duties ?? 0;
  const cancelledDutiesCount = c?.cancelled_duties ?? 0;
  const rejectedDutiesCount = c?.rejected_duties ?? 0;

  const vehiclesTotal = c?.vehicles_total ?? 0;
  const availableVehicles = c?.available_vehicles ?? 0;
  const driversTotal = c?.drivers_total ?? 0;
  const availableDrivers = c?.available_drivers ?? 0;
  const onDutyDrivers = c?.on_duty_drivers ?? 0;
  const customersTotal = c?.customers_total ?? 0;
  const vendorsTotal = c?.vendors_total ?? 0;

  const bookingsTotal = c?.bookings_total ?? 0;
  const pendingBookingsCount = c?.pending_bookings ?? 0;
  const confirmedBookings = c?.confirmed_bookings ?? 0;
  const complianceAttentionCount = c?.compliance_attention ?? 0;
  const outstandingAmount = c?.outstanding_amount ?? 0;
  const invoicesTotal = c?.invoices_total ?? 0;
  const totalExpenses = c?.total_expenses ?? 0;

  const recentActiveDuties = summary?.recent_active_duties ?? [];
  const pendingRequests = summary?.recent_pending_requests ?? [];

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
              {canDuties && unassignedDutiesCount > 0 && (
                <Link
                  to="/duties"
                  className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-semibold text-amber-300 border border-amber-500/30 hover:bg-amber-500/25 transition"
                >
                  <Clock className="h-3 w-3" />
                  {unassignedDutiesCount} {unassignedDutiesCount === 1 ? 'duty needs' : 'duties need'} crew
                </Link>
              )}
              {canCompliance && complianceAttentionCount > 0 && (
                <Link
                  to="/compliance"
                  className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/15 px-3 py-1 text-xs font-semibold text-rose-300 border border-rose-500/30 hover:bg-rose-500/25 transition"
                >
                  <ShieldAlert className="h-3 w-3" />
                  {complianceAttentionCount} compliance alerts
                </Link>
              )}
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
              {organisation?.name || 'Zolexora Fleetcores Workspace'}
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
            <>
              <Link to="/duties" className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 hover:border-navy-600/40 transition">
                <div className="flex items-center justify-between">
                  <div className="rounded-xl bg-navy-600/15 p-2.5 text-silver-400"><ClipboardList className="h-5 w-5" /></div>
                  <ArrowRight className="h-4 w-4 text-slate-600 group-hover:text-silver-400 transition" />
                </div>
                <div className="mt-4">
                  <p className="text-2xl font-bold text-white">{summaryLoading ? '…' : activeDutiesCount}</p>
                  <p className="text-xs font-medium text-slate-400 mt-0.5">Active Duties</p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {unassignedDutiesCount} unassigned · {pendingAcceptanceDutiesCount} awaiting accept
                  </p>
                </div>
              </Link>

              <Link to="/duties?status=IN_TRANSIT" className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 hover:border-indigo-500/40 transition">
                <div className="flex items-center justify-between">
                  <div className="rounded-xl bg-indigo-500/15 p-2.5 text-indigo-400"><Navigation className="h-5 w-5" /></div>
                  <ArrowRight className="h-4 w-4 text-slate-600 group-hover:text-indigo-400 transition" />
                </div>
                <div className="mt-4">
                  <p className="text-2xl font-bold text-white">{summaryLoading ? '…' : liveOnRoadDutiesCount}</p>
                  <p className="text-xs font-medium text-slate-400 mt-0.5">On Road Now</p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {dispatchedDutiesCount} dispatched · pickup to drop
                  </p>
                </div>
              </Link>

              <Link to="/duties?status=DUTY_COMPLETED" className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 hover:border-emerald-500/40 transition">
                <div className="flex items-center justify-between">
                  <div className="rounded-xl bg-emerald-500/15 p-2.5 text-emerald-400"><CheckCircle2 className="h-5 w-5" /></div>
                  <ArrowRight className="h-4 w-4 text-slate-600 group-hover:text-emerald-400 transition" />
                </div>
                <div className="mt-4">
                  <p className="text-2xl font-bold text-white">{summaryLoading ? '…' : completedDutiesCount}</p>
                  <p className="text-xs font-medium text-slate-400 mt-0.5">Completed Duties</p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Out of {dutiesTotal} total duties
                  </p>
                </div>
              </Link>

              <Link to="/duties" className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 hover:border-rose-500/40 transition">
                <div className="flex items-center justify-between">
                  <div className="rounded-xl bg-rose-500/15 p-2.5 text-rose-400"><XCircle className="h-5 w-5" /></div>
                  <ArrowRight className="h-4 w-4 text-slate-600 group-hover:text-rose-400 transition" />
                </div>
                <div className="mt-4">
                  <p className="text-2xl font-bold text-white">{summaryLoading ? '…' : rejectedDutiesCount}</p>
                  <p className="text-xs font-medium text-slate-400 mt-0.5">Rejected Duties</p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {cancelledDutiesCount} cancelled duties
                  </p>
                </div>
              </Link>
            </>
          )}

          {canBookings && (
            <Link to="/bookings" className="group rounded-2xl border border-slate-800 bg-slate-900/60 p-5 hover:border-amber-500/40 transition">
              <div className="flex items-center justify-between">
                <div className="rounded-xl bg-amber-500/15 p-2.5 text-amber-400"><CalendarCheck className="h-5 w-5" /></div>
                <ArrowRight className="h-4 w-4 text-slate-600 group-hover:text-amber-400 transition" />
              </div>
              <div className="mt-4">
                <p className="text-2xl font-bold text-white">{bookingsTotal}</p>
                <p className="text-xs font-medium text-slate-400 mt-0.5">Bookings Pipeline</p>
                <p className="text-[11px] text-slate-500 mt-1">
                  {pendingBookingsCount} awaiting confirmation · {confirmedBookings} confirmed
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
                <p className="text-2xl font-bold text-white">{availableVehicles} / {vehiclesTotal}</p>
                <p className="text-xs font-medium text-slate-400 mt-0.5">Vehicles Available</p>
                <p className="text-[11px] text-slate-500 mt-1">{vehiclesTotal - availableVehicles} deployed or maintenance</p>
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
                <p className="text-2xl font-bold text-white">{availableDrivers} / {driversTotal}</p>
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
                <p className="text-2xl font-bold text-white">{complianceAttentionCount}</p>
                <p className="text-xs font-medium text-slate-400 mt-0.5">Compliance Attention</p>
                <p className="text-[11px] text-slate-500 mt-1">Tracked alerts across entities</p>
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
                <p className="text-[11px] text-slate-500 mt-1">{invoicesTotal} invoices recorded</p>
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
                <p className="text-[11px] text-slate-500 mt-1">Total approved &amp; logged</p>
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
                    ? `${customersTotal} / ${vendorsTotal}`
                    : canClients
                      ? customersTotal
                      : vendorsTotal}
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
          {canDuties && (() => {
            const displayDuties = isQueueFullscreen
              ? (expandedDuties ?? recentActiveDuties)
              : recentActiveDuties;
            return (
              <div
                className={
                  isQueueFullscreen
                    ? 'fixed inset-0 z-50 flex flex-col bg-slate-950/95 backdrop-blur-md p-4 sm:p-6 overflow-hidden'
                    : 'lg:col-span-3 rounded-2xl border border-slate-800 bg-slate-900/60 overflow-hidden'
                }
              >
                <div
                  className={
                    isQueueFullscreen
                      ? 'flex flex-col flex-1 min-h-0 rounded-2xl border border-slate-800 bg-slate-900/90 overflow-hidden shadow-2xl'
                      : ''
                  }
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-6 py-4">
                    <div>
                      <h2 className="text-base font-semibold text-white">Live Duties &amp; Dispatch Queue</h2>
                      <p className="text-xs text-slate-400">
                        {activeDutiesCount} active · {completedDutiesCount} completed · {rejectedDutiesCount} rejected
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setIsQueueFullscreen((v) => !v)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 transition"
                      >
                        {isQueueFullscreen ? (
                          <>
                            <Minimize2 className="h-3.5 w-3.5" />
                            Exit Full Screen
                          </>
                        ) : (
                          <>
                            <Maximize2 className="h-3.5 w-3.5" />
                            Full Screen
                          </>
                        )}
                      </button>
                      <Link
                        to="/duties"
                        onClick={() => setIsQueueFullscreen(false)}
                        className="text-xs font-semibold text-silver-400 hover:text-silver-300 inline-flex items-center gap-1"
                      >
                        Open Duty Desk <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    </div>
                  </div>

                  {isQueueFullscreen && expandedDutiesLoading && !expandedDuties ? (
                    <div className="p-8 text-center text-sm text-slate-400">
                      Loading live duties queue...
                    </div>
                  ) : displayDuties.length === 0 ? (
                    <div className="p-8 text-center text-sm text-slate-400">
                      No active duties right now.
                    </div>
                  ) : (
                    <div
                      className={`divide-y divide-slate-800/70 ${
                        isQueueFullscreen ? 'flex-1 overflow-y-auto' : ''
                      }`}
                    >
                      {displayDuties.map((duty) => (
                        <div
                          key={duty.id}
                          onClick={() => {
                            setIsQueueFullscreen(false);
                            navigate(`/duties?dutyId=${duty.id}`);
                          }}
                          className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 px-6 py-4 hover:bg-slate-800/35 transition cursor-pointer"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-2.5 flex-wrap">
                              <span className="font-mono text-sm font-semibold text-white">{duty.duty_number}</span>
                              <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${dutyStatusClass(duty.status)}`}>
                                {duty.status}
                              </span>
                            </div>
                            <p className="text-xs text-slate-400 truncate">
                              {duty.booking?.customer_name || 'Direct Booking'}
                              {duty.scheduled_start_time ? ` · Pickup ${new Date(duty.scheduled_start_time).toLocaleString()}` : ''}
                            </p>
                            {(duty.booking?.pickup_address || duty.booking?.drop_address) && (
                              <p className="text-[11px] text-slate-500 flex items-center gap-1.5 truncate">
                                <MapPin className="h-3 w-3 shrink-0 text-slate-400" />
                                <span className="truncate">
                                  {duty.booking?.pickup_address || '—'} → {duty.booking?.drop_address || '—'}
                                </span>
                              </p>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-4 shrink-0 text-xs">
                            <span className={`inline-flex items-center gap-1 ${duty.driver?.full_name ? 'text-slate-300' : 'text-amber-400'}`}>
                              <UserCheck className="h-3.5 w-3.5" />
                              {duty.driver?.full_name || 'No Driver'}
                            </span>
                            <span className={`inline-flex items-center gap-1 ${duty.vehicle?.registration_number ? 'text-slate-300' : 'text-amber-400'}`}>
                              <Truck className="h-3.5 w-3.5" />
                              {duty.vehicle?.registration_number || 'No Vehicle'}
                            </span>
                            {canDispatch && (
                              <Link
                                to="/dispatch"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setIsQueueFullscreen(false);
                                }}
                                className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                              >
                                Dispatch Board
                              </Link>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {canBookings && (
            <div className="lg:col-span-3 rounded-2xl border border-slate-800 bg-slate-900/60 overflow-hidden">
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
                        {req.customer_name || req.service_type || 'Request'} · {req.booking_type}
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
