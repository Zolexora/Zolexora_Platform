import { Suspense, lazy, type ComponentType } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ZolexoraAuthProvider } from '@zolexora/auth-client/react';
import { setBusinessSessionStorageMode } from '@zolexora/auth-client/business-session';
import { AUTH_SERVICE_PUBLIC_URL, MYACCOUNT_PUBLIC_URL } from './lib/runtime';
import { purgeLegacyLocalSessions } from './lib/session';
import { PermissionRoute } from './components/PermissionRoute';
import { AuthProvider, useAuth } from './features/auth/useAuth';
import {
  canManageMembers,
  canManageRoles,
  canViewComplianceDashboard,
  canViewOperatingUnits,
  canViewOrgProfile,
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
const BookingsPage = lazyNamed(() => import('./features/bookings/BookingsPage'), 'BookingsPage');
const DutiesPage = lazyNamed(() => import('./features/duties/DutiesPage'), 'DutiesPage');
const DispatchPage = lazyNamed(() => import('./features/dispatch/DispatchPage'), 'DispatchPage');
const LiveTrackingPage = lazyNamed(() => import('./features/tracking/LiveTrackingPage'), 'LiveTrackingPage');
const GpsDevicesPage = lazyNamed(() => import('./features/tracking/GpsDevicesPage'), 'GpsDevicesPage');
const CreateServicesPage = lazyNamed(() => import('./features/operations/OurServicesPage'), 'OurServicesPage');
const VehiclesPage = lazyNamed(() => import('./features/fleet/VehiclesPage'), 'VehiclesPage');
const DriversPage = lazyNamed(() => import('./features/fleet/DriversPage'), 'DriversPage');
const CustomersPage = lazyNamed(() => import('./features/fleet/CustomersPage'), 'CustomersPage');
const VendorsPage = lazyNamed(() => import('./features/fleet/VendorsPage'), 'VendorsPage');
const RateCardsPage = lazyNamed(() => import('./features/rate-cards/RateCardsPage'), 'RateCardsPage');
const BillingPage = lazyNamed(() => import('./features/billing/BillingPage'), 'BillingPage');
const InvoicesPage = lazyNamed(() => import('./features/invoices/InvoicesPage'), 'InvoicesPage');
const PaymentsPage = lazyNamed(() => import('./features/billing/PaymentsPage'), 'PaymentsPage');
const PayablesPage = lazyNamed(() => import('./features/billing/PayablesPage'), 'PayablesPage');
const ExpensesPage = lazyNamed(() => import('./features/expenses/ExpensesPage'), 'ExpensesPage');
const ReceivablesAgeingPage = lazyNamed(() => import('./features/billing/ReceivablesAgeingPage'), 'ReceivablesAgeingPage');
const VendorPaymentHistoryPage = lazyNamed(() => import('./features/billing/VendorPaymentHistoryPage'), 'VendorPaymentHistoryPage');
const VendorSettlementsPage = lazyNamed(() => import('./features/billing/VendorSettlementsPage'), 'VendorSettlementsPage');
const FinancialPeriodsPage = lazyNamed(() => import('./features/reports/FinancialPeriodsPage'), 'FinancialPeriodsPage');
const PnLReportsPage = lazyNamed(() => import('./features/reports/PnLReportsPage'), 'PnLReportsPage');
const SlaSafetyReportPage = lazyNamed(() => import('./features/reports/SlaSafetyReportPage'), 'SlaSafetyReportPage');
const WorkspaceSettingsPage = lazyNamed(() => import('./features/organization/WorkspaceSettingsPage'), 'WorkspaceSettingsPage');
const RolesPage = lazyNamed(() => import('./features/organization/RolesPage'), 'RolesPage');
const MembersPage = lazyNamed(() => import('./features/organization/MembersPage'), 'MembersPage');
const OperatingUnitsPage = lazyNamed(() => import('./features/operations/OperatingUnitsPage'), 'OperatingUnitsPage');
const CompliancePage = lazy(() => import('./pages/compliance/CompliancePage'));
const LandingPage = lazyNamed(() => import('./pages/LandingPage'), 'LandingPage');
const OurServicesPage = lazyNamed(() => import('./pages/OurServicesPage'), 'OurServicesPage');
const SolutionsPage = lazyNamed(() => import('./pages/SolutionsPage'), 'SolutionsPage');
const PricingPage = lazyNamed(() => import('./pages/PricingPage'), 'PricingPage');
const AboutPage = lazyNamed(() => import('./pages/AboutPage'), 'AboutPage');
const ContactPage = lazyNamed(() => import('./pages/ContactPage'), 'ContactPage');
const ClientBookingsPage = lazyNamed(() => import('./features/client-bookings/ClientBookingsPage'), 'ClientBookingsPage');
const ClientDutiesPage = lazyNamed(() => import('./features/client-duties/ClientDutiesPage'), 'ClientDutiesPage');
const ClientInvoicesPage = lazyNamed(() => import('./features/client-invoices/ClientInvoicesPage'), 'ClientInvoicesPage');
const ClientPaymentsPage = lazyNamed(() => import('./features/client-payments/ClientPaymentsPage'), 'ClientPaymentsPage');
const UserProfilePage = lazyNamed(() => import('./features/profile/UserProfilePage'), 'UserProfilePage');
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
    <AuthPageWrapper showBack>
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
          Sign-in is not configured: set TMS_AUTH_SERVICE_PUBLIC_URL in Infisical.
        </p>
      </AuthPageWrapper>
    );
  }
  return (
    <QueryClientProvider client={queryClient}>
      <ZolexoraAuthProvider authUrl={authUrl} myAccountUrl={myAccountUrl} product="tms" storageMode="session" optimisticHydration>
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

                    {/* Personal User Profile */}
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
            </Suspense>
          </BrowserRouter>
        </AuthProvider>
      </ZolexoraAuthProvider>
    </QueryClientProvider>
  );
}
export default App;
