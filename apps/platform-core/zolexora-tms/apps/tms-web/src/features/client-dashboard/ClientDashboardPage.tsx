import { useQuery } from '@tanstack/react-query';
import { CalendarCheck, MapPin, FileText, TrendingUp, ArrowRight, Plus, CreditCard } from 'lucide-react';
import { Link } from 'react-router-dom';
import { apiClient } from '../../lib/api';
import { useAuth } from '../auth/useAuth';
import { hasAnyPermission } from '../../lib/permissions';
import type { Booking, Duty } from '../../types';

interface ClientInvoice {
  id: string;
  invoice_number?: string | null;
  invoice_date?: string | null;
  due_date?: string | null;
  status: string;
  grand_total?: number | string;
  amount_due?: number | string;
}

function StatCard({
  label,
  value,
  sub,
  icon: Icon,
  color,
}: {
  label: string;
  value: string;
  sub?: string;
  icon: React.ComponentType<{ className?: string }>;
  color: string;
}) {
  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 flex items-center gap-4">
      <div className={`rounded-xl p-3 ${color}`}>
        <Icon className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <p className="text-xs text-slate-400">{label}</p>
        <p className="text-2xl font-bold text-white">{value}</p>
        {sub && <p className="text-[11px] text-slate-500 truncate mt-0.5">{sub}</p>}
      </div>
    </div>
  );
}

function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function ClientDashboardPage() {
  const auth = useAuth();
  const { organisation, isCommander } = auth;

  const canBookings = hasAnyPermission(auth, [
    ['operations', 'bookings', 'view'],
    ['operations', 'bookings', 'create'],
  ]);
  const canCreateBooking = hasAnyPermission(auth, [['operations', 'bookings', 'create']]);
  const canDuties = hasAnyPermission(auth, [
    ['operations', 'duties', 'view'],
    ['operations', 'tracking', 'view'],
    ['operations', 'bookings', 'view'],
  ]);
  const canBilling = hasAnyPermission(auth, [
    ['finance', 'billing', 'view'],
    ['operations', 'bookings', 'view'],
  ]);

  const { data: bookings = [], isLoading: bookingsLoading } = useQuery({
    queryKey: ['client-dashboard-bookings'],
    queryFn: () => apiClient<Booking[]>('/api/v1/bookings?limit=100'),
    enabled: canBookings,
  });

  const { data: duties = [], isLoading: dutiesLoading } = useQuery({
    queryKey: ['client-dashboard-duties'],
    queryFn: () => apiClient<Duty[]>('/api/v1/duties?limit=100'),
    enabled: canDuties,
  });

  const { data: invoices = [], isLoading: invoicesLoading } = useQuery({
    queryKey: ['client-dashboard-invoices'],
    queryFn: () => apiClient<ClientInvoice[]>('/api/v1/invoices'),
    enabled: canBilling,
  });

  const activeBookings = bookings.filter((b) =>
    ['DRAFT', 'REQUESTED', 'CONFIRMED'].includes(b.status),
  );
  const inTransitDuties = duties.filter((d) =>
    ['DISPATCHED', 'ARRIVED_PICKUP', 'IN_TRANSIT', 'ARRIVED_DROP'].includes(d.status),
  );
  const unpaidInvoices = invoices.filter((inv) =>
    ['FINALIZED', 'PARTIALLY_PAID'].includes(inv.status),
  );
  const totalUnpaidAmount = unpaidInvoices.reduce(
    (sum, inv) => sum + Number(inv.amount_due ?? inv.grand_total ?? 0),
    0,
  );

  const now = new Date();
  const currentMonthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const mtdSpend = invoices
    .filter(
      (inv) =>
        inv.status !== 'CANCELLED' &&
        (inv.invoice_date || '').startsWith(currentMonthPrefix),
    )
    .reduce((sum, inv) => sum + Number(inv.grand_total ?? 0), 0);

  return (
    <div className="space-y-8">
      {/* Header Banner */}
      <div className="rounded-2xl border border-cyan-800/30 bg-gradient-to-r from-cyan-950/40 via-slate-900/70 to-slate-900/60 p-6 sm:p-8">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <span className="inline-flex items-center rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 text-xs font-semibold text-cyan-300">
              Client Portal
            </span>
            <h1 className="mt-3 text-2xl sm:text-3xl font-bold text-white">
              Welcome, {organisation?.name || 'Client Workspace'}
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              Request transport bookings, monitor live trip execution, and track invoices &amp; payments in one place.
            </p>
          </div>

          <div className="flex flex-wrap gap-2.5">
            {(canCreateBooking || isCommander) && (
              <Link
                to="/client-bookings"
                className="inline-flex items-center gap-2 rounded-xl bg-cyan-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-cyan-500 transition"
              >
                <Plus className="h-4 w-4" />
                Book Transport
              </Link>
            )}
            {canDuties && (
              <Link
                to="/client-duties"
                className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/70 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-slate-800 transition"
              >
                <MapPin className="h-4 w-4 text-cyan-400" />
                Track Trips
              </Link>
            )}
          </div>
        </div>
      </div>

      {/* Live Client KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {canBookings && (
          <StatCard
            label="Active Requests"
            value={bookingsLoading ? '…' : String(activeBookings.length)}
            sub={`${bookings.filter((b) => b.status === 'REQUESTED').length} awaiting confirmation`}
            icon={CalendarCheck}
            color="bg-cyan-900/40 text-cyan-400"
          />
        )}
        {canDuties && (
          <StatCard
            label="Trips In Transit"
            value={dutiesLoading ? '…' : String(inTransitDuties.length)}
            sub={`${duties.length} total scheduled trips`}
            icon={MapPin}
            color="bg-blue-900/40 text-blue-400"
          />
        )}
        {canBilling && (
          <StatCard
            label="Unpaid Invoices"
            value={invoicesLoading ? '…' : String(unpaidInvoices.length)}
            sub={totalUnpaidAmount > 0 ? `${formatInr(totalUnpaidAmount)} due` : 'All cleared'}
            icon={FileText}
            color="bg-amber-900/40 text-amber-400"
          />
        )}
        {canBilling && (
          <StatCard
            label="Total Spend (MTD)"
            value={invoicesLoading ? '…' : formatInr(mtdSpend)}
            sub="Current billing month"
            icon={TrendingUp}
            color="bg-emerald-900/40 text-emerald-400"
          />
        )}
      </div>

      {/* Recent Bookings & Live Trips */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {canBookings && (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
              <h2 className="text-sm font-semibold text-white">Recent Booking Requests</h2>
              <Link to="/client-bookings" className="text-xs font-medium text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1">
                View all <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            {bookings.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No transport bookings yet. Click &ldquo;Book Transport&rdquo; to create your first request.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {bookings.slice(0, 5).map((b) => (
                  <div key={b.id} className="flex items-center justify-between px-5 py-3.5 text-sm">
                    <div className="min-w-0">
                      <p className="font-mono font-medium text-white truncate">{b.booking_number}</p>
                      <p className="text-xs text-slate-400 truncate">
                        {b.route_info?.pickup_address || 'Pickup'} → {b.route_info?.drop_address || 'Drop'}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-full border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
                      {b.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {canDuties && (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
              <h2 className="text-sm font-semibold text-white">Live &amp; Upcoming Trips</h2>
              <Link to="/client-duties" className="text-xs font-medium text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1">
                Track trips <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            {duties.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No active trips right now.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70">
                {duties.slice(0, 5).map((d) => (
                  <div key={d.id} className="flex items-center justify-between px-5 py-3.5 text-sm">
                    <div className="min-w-0">
                      <p className="font-mono font-medium text-white truncate">{d.duty_number}</p>
                      <p className="text-xs text-slate-400 truncate">
                        {d.driver?.full_name || 'Crew pending'} {d.vehicle?.registration_number ? `· ${d.vehicle.registration_number}` : ''}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-full border border-cyan-700/40 bg-cyan-950/40 px-2.5 py-0.5 text-[11px] font-medium text-cyan-300">
                      {d.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Quick Actions */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
        <h2 className="text-sm font-semibold text-slate-300 mb-4">Quick Actions</h2>
        <div className="flex flex-wrap gap-3">
          {canBookings && (
            <Link
              to="/client-bookings"
              className="rounded-xl border border-cyan-700/40 bg-cyan-900/20 px-4 py-2 text-sm font-medium text-cyan-400 hover:bg-cyan-900/40 transition"
            >
              + Book Transport
            </Link>
          )}
          {canBilling && (
            <>
              <Link
                to="/client-invoices"
                className="rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800 transition"
              >
                View Invoices
              </Link>
              <Link
                to="/client-payments"
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800 transition"
              >
                <CreditCard className="h-4 w-4" />
                Payments
              </Link>
            </>
          )}
          {canDuties && (
            <Link
              to="/client-duties"
              className="rounded-xl border border-slate-700 bg-slate-800/60 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800 transition"
            >
              Track Trips
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
