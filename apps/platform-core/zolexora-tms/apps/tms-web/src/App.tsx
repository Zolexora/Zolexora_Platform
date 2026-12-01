import { BrowserRouter, Routes, Route, Navigate, Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ZolexoraAuthProvider } from '@zolexora/auth-client/react';
import { setBusinessSessionStorageMode } from '@zolexora/auth-client/business-session';
import { AUTH_SERVICE_PUBLIC_URL, TURNSTILE_SITE_KEY } from './lib/runtime';
import { purgeLegacyLocalSessions } from './lib/session';
import { PermissionRoute } from './components/PermissionRoute';
import {
  canManageMembers,
  canManageRoles,
  canViewComplianceDashboard,
  canViewOperatingUnits,
  canViewOrgProfile,
  hasAnyPermission,
} from './lib/permissions';
import { AuthenticationForm } from './components/authentication-form';
import { ProtectedRoute } from './routes/ProtectedRoute';
import { DashboardLayout } from './layouts/DashboardLayout';
import { DashboardPage } from './features/dashboard/DashboardPage';
import { BookingsPage } from './features/bookings/BookingsPage';
import { DutiesPage } from './features/duties/DutiesPage';
import { DispatchPage } from './features/dispatch/DispatchPage';
import { LiveTrackingPage } from './features/tracking/LiveTrackingPage';
import { GpsDevicesPage } from './features/tracking/GpsDevicesPage';
import { OurServicesPage as CreateServicesPage } from './features/operations/OurServicesPage';
import { VehiclesPage } from './features/fleet/VehiclesPage';
import { DriversPage } from './features/fleet/DriversPage';
import { CustomersPage } from './features/fleet/CustomersPage';
import { VendorsPage } from './features/fleet/VendorsPage';
import { RateCardsPage } from './features/rate-cards/RateCardsPage';
import { BillingPage } from './features/billing/BillingPage';
import { InvoicesPage } from './features/invoices/InvoicesPage';
import { PaymentsPage } from './features/billing/PaymentsPage';
import { PayablesPage } from './features/billing/PayablesPage';
import { ExpensesPage } from './features/expenses/ExpensesPage';
import { ReceivablesAgeingPage } from './features/billing/ReceivablesAgeingPage';
import { VendorPaymentHistoryPage } from './features/billing/VendorPaymentHistoryPage';
import { VendorSettlementsPage } from './features/billing/VendorSettlementsPage';
import { FinancialPeriodsPage } from './features/reports/FinancialPeriodsPage';
import { PnLReportsPage } from './features/reports/PnLReportsPage';
import { SlaSafetyReportPage } from './features/reports/SlaSafetyReportPage';
import { WorkspaceSettingsPage } from './features/organization/WorkspaceSettingsPage';
import { RolesPage } from './features/organization/RolesPage';
import { MembersPage } from './features/organization/MembersPage';
import { OperatingUnitsPage } from './features/operations/OperatingUnitsPage';
import CompliancePage from './pages/compliance/CompliancePage';
import { ApplicationRuntimeProvider } from './providers/ApplicationRuntimeProvider';
import { PublicLayout } from './layouts/PublicLayout';
import { LandingPage } from './pages/LandingPage';
import { OurServicesPage } from './pages/OurServicesPage';
import { SolutionsPage } from './pages/SolutionsPage';
import { PricingPage } from './pages/PricingPage';
import { AboutPage } from './pages/AboutPage';
import { ContactPage } from './pages/ContactPage';
import { ClientBookingsPage } from './features/client-bookings/ClientBookingsPage';
import { ClientDutiesPage } from './features/client-duties/ClientDutiesPage';
import { ClientInvoicesPage } from './features/client-invoices/ClientInvoicesPage';
import { ClientPaymentsPage } from './features/client-payments/ClientPaymentsPage';
import { UserProfilePage } from './features/profile/UserProfilePage';
import { AcceptInvitePage } from './pages/AcceptInvitePage';
import { PublicTrackingPage } from './pages/PublicTrackingPage';

setBusinessSessionStorageMode('session');
purgeLegacyLocalSessions();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      retry: 1,
    },
  },
});

function AuthPageWrapper({ children, showBack = false }: { children: React.ReactNode; showBack?: boolean }) {
  return (
    <div className="relative flex min-h-screen items-center justify-center bg-slate-950 p-4">
      {showBack && (
        <Link
          to="/"
          className="absolute top-6 left-6 inline-flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2 text-xs font-medium text-slate-300 hover:border-slate-700 hover:text-white transition"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back</span>
        </Link>
      )}
      {children}
    </div>
  );
}

export function App() {
  const authUrl = AUTH_SERVICE_PUBLIC_URL();
  if (!authUrl || !TURNSTILE_SITE_KEY()) {
    return (
      <AuthPageWrapper>
        <p className="text-sm text-rose-300">
          Sign-in is not configured: set TMS_AUTH_SERVICE_PUBLIC_URL and TMS_TURNSTILE_SITE_KEY in Infisical.
        </p>
      </AuthPageWrapper>
    );
  }
  return (
    <QueryClientProvider client={queryClient}>
      <ZolexoraAuthProvider authUrl={authUrl} product="zolexora-tms" storageMode="session" optimisticHydration>
          <BrowserRouter>
          <Routes>
            {/* Public Editorial Marketing Pages */}
            <Route element={<PublicLayout />}>
              <Route path="/" element={<LandingPage />} />
              <Route path="/our-services" element={<OurServicesPage />} />
              <Route path="/ourservisess" element={<Navigate to="/our-services" replace />} />
              <Route path="/services" element={<Navigate to="/our-services" replace />} />
              <Route path="/solutions" element={<SolutionsPage />} />
              <Route path="/pricing" element={<PricingPage />} />
              <Route path="/about" element={<AboutPage />} />
              <Route path="/contact" element={<ContactPage />} />
            </Route>

            {/* Authentication & Invites */}
            <Route path="/authentication" element={<AuthPageWrapper showBack><AuthenticationForm /></AuthPageWrapper>} />
            <Route path="/invite" element={<AcceptInvitePage />} />
            <Route path="/invites/accept" element={<AcceptInvitePage />} />
            <Route path="/t/:token" element={<PublicTrackingPage />} />
            <Route path="/login" element={<Navigate to="/authentication" replace />} />
            <Route path="/onboarding" element={<Navigate to="/authentication" replace />} />
            <Route path="/auth" element={<Navigate to="/authentication" replace />} />

            {/* Unified Workspace */}
            <Route element={<ProtectedRoute />}>
              <Route element={<ApplicationRuntimeProvider><DashboardLayout /></ApplicationRuntimeProvider>}>
                <Route path="/dashboard" element={<DashboardPage />} />
                <Route path="/bookings" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['operations', 'bookings', 'view'], ['operations', 'bookings', 'create']])}><BookingsPage /></PermissionRoute>} />
                <Route path="/duties" element={<PermissionRoute allow={(a) => a.hasPermission('operations', 'duties', 'view')}><DutiesPage /></PermissionRoute>} />
                <Route path="/dispatch" element={<PermissionRoute allow={(a) => a.hasPermission('operations', 'dispatch', 'view')}><DispatchPage /></PermissionRoute>} />
                <Route path="/tracking" element={<Navigate to="/tracking/live" replace />} />
                <Route path="/tracking/live" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['operations', 'tracking', 'view'], ['operations', 'duties', 'view']])}><LiveTrackingPage /></PermissionRoute>} />
                <Route path="/tracking/devices" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['operations', 'devices', 'view'], ['operations', 'devices', 'manage'], ['operations', 'tracking', 'view'], ['fleet', 'vehicles', 'view']])}><GpsDevicesPage /></PermissionRoute>} />
                <Route path="/create-services" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['operations', 'services', 'view'], ['operations', 'services', 'create'], ['operations', 'bookings', 'view']])}><CreateServicesPage /></PermissionRoute>} />

                {/* Org Profile & Operating Units under Org */}
                <Route path="/orgprofile" element={<PermissionRoute allow={canViewOrgProfile} title="Organisation Profile Restricted"><WorkspaceSettingsPage /></PermissionRoute>} />
                <Route path="/orgprofile/operating-units" element={<PermissionRoute allow={canViewOperatingUnits}><OperatingUnitsPage /></PermissionRoute>} />
                <Route path="/settings" element={<Navigate to="/orgprofile" replace />} />
                <Route path="/settings/operating-units" element={<Navigate to="/orgprofile/operating-units" replace />} />
                <Route path="/settings/roles" element={<PermissionRoute allow={canManageRoles}><RolesPage /></PermissionRoute>} />
                <Route path="/settings/members" element={<PermissionRoute allow={canManageMembers}><MembersPage /></PermissionRoute>} />

                {/* Compliance Dashboard & Ongoing Party Management */}
                <Route path="/compliance" element={<PermissionRoute allow={canViewComplianceDashboard}><CompliancePage /></PermissionRoute>} />
                <Route path="/compliance/vehicles" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['fleet', 'vehicles', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']])}><VehiclesPage /></PermissionRoute>} />
                <Route path="/compliance/drivers" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['fleet', 'drivers', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']])}><DriversPage complianceOnly /></PermissionRoute>} />
                <Route path="/compliance/customers" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['crm', 'clients', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']])}><CustomersPage complianceOnly /></PermissionRoute>} />
                <Route path="/compliance/vendors" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['crm', 'vendors', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']])}><VendorsPage complianceOnly /></PermissionRoute>} />
                <Route path="/settings/drivers" element={<Navigate to="/compliance/drivers" replace />} />
                <Route path="/settings/clients" element={<Navigate to="/compliance/customers" replace />} />
                <Route path="/settings/vendors" element={<Navigate to="/compliance/vendors" replace />} />

                {/* Finance & Reports */}
                <Route path="/rate-cards" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['finance', 'rate_cards', 'view'], ['finance', 'billing', 'view']])}><RateCardsPage /></PermissionRoute>} />
                <Route path="/rate-cards/customers" element={<Navigate to="/rate-cards" replace />} />
                <Route path="/rate-cards/vendors" element={<Navigate to="/rate-cards" replace />} />
                <Route path="/billing" element={<PermissionRoute allow={(a) => a.hasPermission('finance', 'billing', 'view')}><BillingPage /></PermissionRoute>} />
                <Route path="/invoices" element={<PermissionRoute allow={(a) => a.hasPermission('finance', 'billing', 'view')}><InvoicesPage /></PermissionRoute>} />
                <Route path="/payments" element={<PermissionRoute allow={(a) => a.hasPermission('finance', 'billing', 'view')}><PaymentsPage /></PermissionRoute>} />
                <Route path="/payables" element={<PermissionRoute allow={(a) => a.hasPermission('finance', 'vendor_payments', 'view')}><PayablesPage /></PermissionRoute>} />
                <Route path="/vendor-settlements" element={<PermissionRoute allow={(a) => a.hasPermission('finance', 'vendor_payments', 'view')}><VendorSettlementsPage /></PermissionRoute>} />
                <Route path="/vendor-payments" element={<PermissionRoute allow={(a) => a.hasPermission('finance', 'vendor_payments', 'view')}><VendorPaymentHistoryPage /></PermissionRoute>} />
                <Route path="/receivables" element={<PermissionRoute allow={(a) => a.hasPermission('finance', 'billing', 'view')}><ReceivablesAgeingPage /></PermissionRoute>} />
                <Route path="/financial-periods" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['reports', 'finance', 'view'], ['finance', 'billing', 'view']])}><FinancialPeriodsPage /></PermissionRoute>} />
                <Route path="/expenses" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['finance', 'expenses', 'view'], ['finance', 'expenses', 'create'], ['finance', 'billing', 'view']])}><ExpensesPage /></PermissionRoute>} />
                <Route path="/reports/pnl" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['reports', 'finance', 'view'], ['finance', 'billing', 'view']])}><PnLReportsPage /></PermissionRoute>} />
                <Route path="/reports/sla-safety" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['reports', 'operations', 'view'], ['operations', 'duties', 'view']])}><SlaSafetyReportPage /></PermissionRoute>} />

                {/* Personal User Profile (always accessible to any signed-in user) */}
                <Route path="/userprofile" element={<UserProfilePage />} />
                <Route path="/profile" element={<Navigate to="/userprofile" replace />} />

                {/* Client Portal Views */}
                <Route path="/client-bookings" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['operations', 'bookings', 'view'], ['operations', 'bookings', 'create']])}><ClientBookingsPage /></PermissionRoute>} />
                <Route path="/client-duties" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['operations', 'duties', 'view'], ['operations', 'tracking', 'view'], ['operations', 'bookings', 'view']])}><ClientDutiesPage /></PermissionRoute>} />
                <Route path="/client-invoices" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['finance', 'billing', 'view'], ['operations', 'bookings', 'view']])}><ClientInvoicesPage /></PermissionRoute>} />
                <Route path="/client-payments" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['finance', 'billing', 'view'], ['operations', 'bookings', 'view']])}><ClientPaymentsPage /></PermissionRoute>} />
              </Route>
            </Route>

            {/* Legacy /sp/* & /client/* redirects */}
            <Route path="/sp/*" element={<Navigate to="/dashboard" replace />} />
            <Route path="/client/*" element={<Navigate to="/dashboard" replace />} />

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </ZolexoraAuthProvider>
    </QueryClientProvider>
  );
}

