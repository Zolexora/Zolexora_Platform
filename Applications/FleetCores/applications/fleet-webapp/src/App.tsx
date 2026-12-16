import { Suspense, lazy, type ComponentType } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Link, useLocation } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ZolexoraAuthProvider } from '@zolexora/auth-client/react';
import { setBusinessSessionStorageMode } from '@zolexora/auth-client/business-session';
import { AUTH_SERVICE_PUBLIC_URL, MYACCOUNT_PUBLIC_URL } from './lib/runtime';
import { purgeLegacyLocalSessions } from './lib/session';
import { PermissionRoute } from './components/PermissionRoute';
import { AuthProvider, useAuth } from './features/auth/useAuth';
import {
  canViewComplianceDashboard,
  canViewGeneralSettings,
  canViewVehiclesCompliance,
  hasAnyPermission,
} from './lib/permissions';
import { ProtectedRoute } from './routes/ProtectedRoute';
import { DashboardLayout } from './layouts/DashboardLayout';
import { ApplicationRuntimeProvider } from './providers/ApplicationRuntimeProvider';
import { PublicLayout } from './layouts/PublicLayout';
import { CentralAuthRedirect } from './components/CentralAuthRedirect';
import { WorkspaceSetup } from './components/workspace';

function lazyNamed<T extends Record<string, any>>(
  loader: () => Promise<T>,
  exportName: keyof T,
) {
  return lazy(() => loader().then((mod) => ({ default: mod[exportName] as ComponentType<any> })));
}

const DashboardPage = lazyNamed(() => import('./features/dashboard/DashboardPage'), 'DashboardPage');
const BookingsWorkspacePage = lazyNamed(() => import('./features/bookings/BookingsWorkspacePage'), 'BookingsWorkspacePage');
const DispatchPage = lazyNamed(() => import('./features/dispatch/DispatchPage'), 'DispatchPage');
const VehicleDriverAssignmentsPage = lazyNamed(() => import('./features/operations/VehicleDriverAssignmentsPage'), 'VehicleDriverAssignmentsPage');
const TrackingWorkspacePage = lazyNamed(() => import('./features/tracking/TrackingWorkspacePage'), 'TrackingWorkspacePage');
const VehiclesPage = lazyNamed(() => import('./features/fleet/VehiclesPage'), 'VehiclesPage');
const DriversPage = lazyNamed(() => import('./features/fleet/DriversPage'), 'DriversPage');
const CustomersPage = lazyNamed(() => import('./features/fleet/CustomersPage'), 'CustomersPage');
const VendorsPage = lazyNamed(() => import('./features/fleet/VendorsPage'), 'VendorsPage');
const BillingPage = lazyNamed(() => import('./features/billing/BillingPage'), 'BillingPage');
const InvoicesPage = lazyNamed(() => import('./features/invoices/InvoicesPage'), 'InvoicesPage');
const PaymentsPage = lazyNamed(() => import('./features/billing/PaymentsPage'), 'PaymentsPage');
const PayablesPage = lazyNamed(() => import('./features/billing/PayablesPage'), 'PayablesPage');
const ExpensesPage = lazyNamed(() => import('./features/expenses/ExpensesPage'), 'ExpensesPage');
const TollStatementsPage = lazyNamed(() => import('./features/finance/TollStatementsPage'), 'TollStatementsPage');
const ReceivablesAgeingPage = lazyNamed(() => import('./features/billing/ReceivablesAgeingPage'), 'ReceivablesAgeingPage');
const VendorPaymentHistoryPage = lazyNamed(() => import('./features/billing/VendorPaymentHistoryPage'), 'VendorPaymentHistoryPage');
const VendorSettlementsPage = lazyNamed(() => import('./features/billing/VendorSettlementsPage'), 'VendorSettlementsPage');
const FinancialPeriodsPage = lazyNamed(() => import('./features/reports/FinancialPeriodsPage'), 'FinancialPeriodsPage');
const PnLReportsPage = lazyNamed(() => import('./features/reports/PnLReportsPage'), 'PnLReportsPage');
const SlaSafetyReportPage = lazyNamed(() => import('./features/reports/SlaSafetyReportPage'), 'SlaSafetyReportPage');
const CompliancePage = lazy(() => import('./pages/compliance/CompliancePage'));
const LandingPage = lazyNamed(() => import('./pages/LandingPage'), 'LandingPage');
const OurServicesPage = lazyNamed(() => import('./pages/OurServicesPage'), 'OurServicesPage');
const SolutionsPage = lazyNamed(() => import('./pages/SolutionsPage'), 'SolutionsPage');
const PricingPage = lazyNamed(() => import('./pages/PricingPage'), 'PricingPage');
const AboutPage = lazyNamed(() => import('./pages/AboutPage'), 'AboutPage');
const ContactPage = lazyNamed(() => import('./pages/ContactPage'), 'ContactPage');
const ClientInvoicesPage = lazyNamed(() => import('./features/client-invoices/ClientInvoicesPage'), 'ClientInvoicesPage');
const ClientPaymentsPage = lazyNamed(() => import('./features/client-payments/ClientPaymentsPage'), 'ClientPaymentsPage');
const UserProfilePage = lazyNamed(() => import('./features/profile/UserProfilePage'), 'UserProfilePage');
const GeneralSettingsPage = lazyNamed(() => import('./features/settings/GeneralSettingsPage'), 'GeneralSettingsPage');
const OAuthCallbackPage = lazyNamed(() => import('./pages/OAuthCallbackPage'), 'OAuthCallbackPage');
const PublicTrackingPage = lazyNamed(() => import('./pages/PublicTrackingPage'), 'PublicTrackingPage');

setBusinessSessionStorageMode('session');
purgeLegacyLocalSessions();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      gcTime: 1000 * 60 * 15,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

function RouteLoader() {
  return (
    <div className="flex min-h-[40vh] items-center justify-center text-sm text-slate-400">
      Loading view...
    </div>
  );
}

function LegacyOperationsRedirect({ view }: { view: 'all' | 'duties' }) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  params.set('view', view);
  return <Navigate to={`/bookings?${params.toString()}`} replace />;
}

function AuthPageWrapper({ children, showBack = false }: { children: React.ReactNode; showBack?: boolean }) {
  return (
    <div className="relative flex min-h-screen items-center justify-center bg-[var(--page-bg)] p-4 text-[var(--ink)]">
      {showBack && (
        <Link
          to="/"
          className="absolute left-4 top-4 inline-flex min-h-10 items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-xs font-medium text-[var(--muted)] transition hover:text-[var(--ink)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)] sm:left-6 sm:top-6"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back</span>
        </Link>
      )}
      {children}
    </div>
  );
}

function FleetcoresOnboardingRoute() {
  const { businessSession, authMe, isLoading } = useAuth();

  if (isLoading) {
    return (
      <AuthPageWrapper>
        <RouteLoader />
      </AuthPageWrapper>
    );
  }

  if (!businessSession || !authMe) {
    return <Navigate to="/authentication" replace />;
  }

  if (authMe.organisation_id) {
    return <Navigate to="/dashboard" replace />;
  }

  return (
    <AuthPageWrapper>
      <WorkspaceSetup />
    </AuthPageWrapper>
  );
}

export function App() {
  const authUrl = AUTH_SERVICE_PUBLIC_URL();
  const myAccountUrl = MYACCOUNT_PUBLIC_URL();
  if (!authUrl) {
    return (
      <AuthPageWrapper>
        <p className="text-sm text-rose-300">
          Sign-in is not configured: set FLEETCORES_AUTH_SERVICE_PUBLIC_URL in Infisical.
        </p>
      </AuthPageWrapper>
    );
  }
  return (
    <QueryClientProvider client={queryClient}>
      <ZolexoraAuthProvider authUrl={authUrl} myAccountUrl={myAccountUrl} product="fleetcores" storageMode="session" optimisticHydration>
        <AuthProvider>
          <BrowserRouter>
            <Suspense fallback={<RouteLoader />}>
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

                {/* Authentication & Central OAuth Callback */}
                <Route path="/authentication" element={<AuthPageWrapper showBack><CentralAuthRedirect /></AuthPageWrapper>} />
                <Route path="/auth/callback" element={<OAuthCallbackPage />} />
                <Route path="/invite" element={<Navigate to="/authentication" replace />} />
                <Route path="/invites/accept" element={<Navigate to="/authentication" replace />} />
                <Route path="/t/:token" element={<PublicTrackingPage />} />
                <Route path="/login" element={<Navigate to="/authentication" replace />} />
                <Route path="/onboarding" element={<FleetcoresOnboardingRoute />} />
                <Route path="/auth" element={<Navigate to="/authentication" replace />} />

                {/* Unified Workspace */}
                <Route element={<ProtectedRoute />}>
                  <Route element={<ApplicationRuntimeProvider><DashboardLayout /></ApplicationRuntimeProvider>}>
                    <Route path="/dashboard" element={<DashboardPage />} />
                    <Route path="/bookings" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['operations', 'bookings', 'view'], ['operations', 'bookings', 'create'], ['operations', 'bookings', 'edit'], ['operations', 'bookings', 'confirm'], ['operations', 'duties', 'view'], ['operations', 'duties', 'create'], ['operations', 'duties', 'edit'], ['operations', 'duties', 'assign'], ['operations', 'duties', 'complete'], ['operations', 'dispatch', 'view'], ['operations', 'dispatch', 'assign']])}><BookingsWorkspacePage /></PermissionRoute>} />
                    <Route path="/operations" element={<LegacyOperationsRedirect view="all" />} />
                    <Route path="/duties" element={<LegacyOperationsRedirect view="duties" />} />
                    <Route path="/dispatch" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['operations', 'dispatch', 'view']])}><DispatchPage /></PermissionRoute>} />
                    <Route path="/driver-vehicle-assignments" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['operations', 'vehicle_driver_assignments', 'view'], ['operations', 'vehicle_driver_assignments', 'assign']])}><VehicleDriverAssignmentsPage /></PermissionRoute>} />
                    <Route path="/tracking" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['operations', 'tracking', 'view'], ['operations', 'dispatch', 'view'], ['operations', 'devices', 'view'], ['operations', 'devices', 'manage'], ['operations', 'bookings', 'view']])}><TrackingWorkspacePage /></PermissionRoute>} />
                    <Route path="/tracking/live" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['operations', 'tracking', 'view'], ['operations', 'dispatch', 'view'], ['operations', 'devices', 'view'], ['operations', 'devices', 'manage'], ['operations', 'bookings', 'view']])}><TrackingWorkspacePage /></PermissionRoute>} />
                    <Route path="/tracking/devices" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['operations', 'tracking', 'view'], ['operations', 'dispatch', 'view'], ['operations', 'devices', 'view'], ['operations', 'devices', 'manage'], ['operations', 'bookings', 'view']])}><TrackingWorkspacePage /></PermissionRoute>} />
                    <Route path="/create-services" element={<Navigate to="/settings/general?section=services" replace />} />

                    {/* Org Profile & Operating Units under Org */}
                    <Route path="/orgprofile" element={<Navigate to="/settings/general?section=organisation" replace />} />
                    <Route path="/orgprofile/operating-units" element={<Navigate to="/settings/general?section=operating-units" replace />} />
                    <Route path="/settings" element={<Navigate to="/settings/general" replace />} />
                    <Route path="/settings/general" element={<PermissionRoute allow={canViewGeneralSettings}><GeneralSettingsPage /></PermissionRoute>} />
                    <Route path="/settings/operating-units" element={<Navigate to="/settings/general?section=operating-units" replace />} />
                    <Route path="/settings/roles" element={<Navigate to="/settings/general?section=roles" replace />} />
                    <Route path="/settings/members" element={<Navigate to="/settings/general?section=members" replace />} />

                    {/* Compliance Dashboard & Ongoing Party Management */}
                    <Route path="/compliance" element={<PermissionRoute allow={canViewComplianceDashboard}><CompliancePage /></PermissionRoute>} />
                    <Route path="/compliance/vehicles" element={<PermissionRoute allow={canViewVehiclesCompliance}><VehiclesPage /></PermissionRoute>} />
                    <Route path="/compliance/drivers" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['fleet', 'drivers', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']])}><DriversPage complianceOnly /></PermissionRoute>} />
                    <Route path="/compliance/customers" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['crm', 'clients', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']])}><CustomersPage complianceOnly /></PermissionRoute>} />
                    <Route path="/compliance/vendors" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['crm', 'vendors', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']])}><VendorsPage complianceOnly /></PermissionRoute>} />
                    <Route path="/settings/drivers" element={<Navigate to="/compliance/drivers" replace />} />
                    <Route path="/settings/clients" element={<Navigate to="/compliance/customers" replace />} />
                    <Route path="/settings/vendors" element={<Navigate to="/compliance/vendors" replace />} />

                    {/* Finance & Reports */}
                    <Route path="/rate-cards" element={<Navigate to="/settings/general?section=rate-cards" replace />} />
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
                    <Route path="/expenses" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['finance', 'expenses', 'view'], ['finance', 'expenses', 'create'], ['operations', 'duties', 'edit']])}><ExpensesPage /></PermissionRoute>} />
                    <Route path="/toll-statements" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['finance', 'toll_statements', 'view'], ['finance', 'toll_statements', 'upload']])}><TollStatementsPage /></PermissionRoute>} />
                    <Route path="/reports/pnl" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['reports', 'finance', 'view'], ['finance', 'billing', 'view']])}><PnLReportsPage /></PermissionRoute>} />
                    <Route path="/reports/sla-safety" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['reports', 'sla_safety', 'view']])}><SlaSafetyReportPage /></PermissionRoute>} />

                    {/* Personal User Profile */}
                    <Route path="/userprofile" element={<UserProfilePage />} />
                    <Route path="/profile" element={<Navigate to="/userprofile" replace />} />

                    {/* Client Portal Views */}
                    <Route path="/client-duties" element={<PermissionRoute allow={(a) => hasAnyPermission(a, [['operations', 'tracking', 'view'], ['operations', 'dispatch', 'view'], ['operations', 'devices', 'view'], ['operations', 'devices', 'manage'], ['operations', 'bookings', 'view']])}><TrackingWorkspacePage /></PermissionRoute>} />
                    <Route path="/client-invoices" element={<PermissionRoute allow={(a) => a.hasPermission('finance', 'billing', 'view')}><ClientInvoicesPage /></PermissionRoute>} />
                    <Route path="/client-payments" element={<PermissionRoute allow={(a) => a.hasPermission('finance', 'billing', 'view')}><ClientPaymentsPage /></PermissionRoute>} />
                  </Route>
                </Route>

                {/* Legacy /sp/* & /client/* redirects */}
                <Route path="/sp/*" element={<Navigate to="/dashboard" replace />} />
                <Route path="/client/*" element={<Navigate to="/dashboard" replace />} />

                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </BrowserRouter>
        </AuthProvider>
      </ZolexoraAuthProvider>
    </QueryClientProvider>
  );
}
export default App;
