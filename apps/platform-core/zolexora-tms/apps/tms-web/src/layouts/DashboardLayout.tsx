
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Truck,
  LayoutDashboard,
  CalendarCheck,
  ClipboardList,
  Radio,
  FileText,
  CreditCard,
  Receipt,
  Shield,
  ChevronRight,
  Briefcase,
  Moon,
  Sun,
  Users,
  Building2,
  Navigation,
  LocateFixed,
} from 'lucide-react';
import { useAuth } from '../features/auth/useAuth';
import { useApplicationRuntime } from '../providers/ApplicationRuntimeProvider';
import { resolveServiceConfig } from '../lib/serviceConfig';
import { SidebarBrand, useAutoCollapseSidebar, useSidebarCollapsed } from '../components/SidebarBrand';
import { TopRightProfileMenu, SP_ADMIN_MENU_ITEMS } from '../components/TopRightProfileMenu';
import { useTheme } from '../hooks/useTheme';
import type { AuthCheckContext } from '../components/PermissionRoute';
import { canViewComplianceDashboard, hasAnyPermission } from '../lib/permissions';



interface NavItem {
  name: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  visible?: (cfg: ReturnType<typeof resolveServiceConfig>) => boolean;
  allow?: (auth: AuthCheckContext) => boolean;
}

interface NavGroup {
  section: string;
  items: NavItem[];
}

const navigation: NavGroup[] = [
  {
    section: 'Overview',
    items: [
      { name: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
    ],
  },
  {
    section: 'Operations',
    items: [
      {
        name: 'Create Services',
        href: '/create-services',
        icon: Briefcase,
        visible: (c) => c.service_provider || c.client,
        allow: (a) => hasAnyPermission(a, [['operations', 'services', 'view'], ['operations', 'services', 'create'], ['operations', 'bookings', 'view']]),
      },
      {
        name: 'Bookings',
        href: '/bookings',
        icon: CalendarCheck,
        visible: (c) => c.service_provider,
        allow: (a) => hasAnyPermission(a, [['operations', 'bookings', 'view'], ['operations', 'bookings', 'create']]),
      },
      {
        name: 'Book Transport',
        href: '/client-bookings',
        icon: CalendarCheck,
        visible: (c) => c.client,
        allow: (a) => hasAnyPermission(a, [['operations', 'bookings', 'view'], ['operations', 'bookings', 'create']]),
      },
      {
        name: 'Duties',
        href: '/duties',
        icon: ClipboardList,
        visible: (c) => c.service_provider,
        allow: (a) => a.hasPermission('operations', 'duties', 'view'),
      },
      {
        name: 'Dispatch Board',
        href: '/dispatch',
        icon: Radio,
        visible: (c) => c.service_provider,
        allow: (a) => a.hasPermission('operations', 'dispatch', 'view'),
      },
      {
        name: 'SLA & Safety Audit',
        href: '/reports/sla-safety',
        icon: Shield,
        visible: (c) => c.service_provider && c.passenger,
        allow: (a) => hasAnyPermission(a, [['reports', 'operations', 'view'], ['operations', 'duties', 'view']]),
      },
    ],
  },
  {
    section: 'GPS & Tracking',
    items: [
      {
        name: 'Live Tracking',
        href: '/tracking/live',
        icon: Navigation,
        visible: (c) => c.service_provider,
        allow: (a) => hasAnyPermission(a, [['operations', 'tracking', 'view'], ['operations', 'duties', 'view']]),
      },
      {
        name: 'GPS Devices',
        href: '/tracking/devices',
        icon: LocateFixed,
        visible: (c) => c.service_provider,
        allow: (a) => hasAnyPermission(a, [['operations', 'devices', 'view'], ['operations', 'devices', 'manage'], ['operations', 'tracking', 'view'], ['fleet', 'vehicles', 'view']]),
      },
      {
        name: 'Trip Tracking',
        href: '/client-duties',
        icon: Navigation,
        visible: (c) => c.client,
        allow: (a) => hasAnyPermission(a, [['operations', 'duties', 'view'], ['operations', 'tracking', 'view'], ['operations', 'bookings', 'view']]),
      },
    ],
  },
  {
    section: 'Compliance & Management',
    items: [
      { name: 'Compliance Dashboard', href: '/compliance', icon: Shield, visible: (c) => c.service_provider, allow: canViewComplianceDashboard },
      { name: 'Vehicles Compliance', href: '/compliance/vehicles', icon: Truck, visible: (c) => c.service_provider, allow: (a) => hasAnyPermission(a, [['fleet', 'vehicles', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']]) },
      { name: 'Drivers Compliance', href: '/compliance/drivers', icon: Users, visible: (c) => c.service_provider, allow: (a) => hasAnyPermission(a, [['fleet', 'drivers', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']]) },
      { name: 'Clients Compliance', href: '/compliance/customers', icon: Building2, visible: (c) => c.service_provider, allow: (a) => hasAnyPermission(a, [['crm', 'clients', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']]) },
      { name: 'Vendors Compliance', href: '/compliance/vendors', icon: Building2, visible: (c) => c.service_provider, allow: (a) => hasAnyPermission(a, [['crm', 'vendors', 'view'], ['compliance', 'records', 'view'], ['compliance', 'records', 'verify']]) },
    ],
  },
  {
    section: 'Finance',
    items: [
      { name: 'Rate Cards', href: '/rate-cards', icon: FileText, visible: (c) => c.service_provider, allow: (a) => hasAnyPermission(a, [['finance', 'rate_cards', 'view'], ['finance', 'billing', 'view']]) },
      { name: 'Billing', href: '/billing', icon: FileText, visible: (c) => c.service_provider, allow: (a) => a.hasPermission('finance', 'billing', 'view') },
      { name: 'Invoices', href: '/invoices', icon: Receipt, visible: (c) => c.service_provider, allow: (a) => a.hasPermission('finance', 'billing', 'view') },
      { name: 'Payments', href: '/payments', icon: CreditCard, visible: (c) => c.service_provider, allow: (a) => a.hasPermission('finance', 'billing', 'view') },
      { name: 'Receivables', href: '/receivables', icon: CreditCard, visible: (c) => c.service_provider, allow: (a) => a.hasPermission('finance', 'billing', 'view') },
      { name: 'Payables', href: '/payables', icon: Receipt, visible: (c) => c.service_provider, allow: (a) => a.hasPermission('finance', 'vendor_payments', 'view') },
      { name: 'Vendor Settlements', href: '/vendor-settlements', icon: Receipt, visible: (c) => c.service_provider, allow: (a) => a.hasPermission('finance', 'vendor_payments', 'view') },
      { name: 'Payment History', href: '/vendor-payments', icon: CreditCard, visible: (c) => c.service_provider, allow: (a) => a.hasPermission('finance', 'vendor_payments', 'view') },
      { name: 'Expenses', href: '/expenses', icon: Receipt, visible: (c) => c.service_provider, allow: (a) => hasAnyPermission(a, [['finance', 'expenses', 'view'], ['finance', 'expenses', 'create'], ['finance', 'billing', 'view']]) },
      { name: 'Profit & Loss', href: '/reports/pnl', icon: FileText, visible: (c) => c.service_provider, allow: (a) => hasAnyPermission(a, [['reports', 'finance', 'view'], ['finance', 'billing', 'view']]) },
      { name: 'Financial Periods', href: '/financial-periods', icon: FileText, visible: (c) => c.service_provider, allow: (a) => hasAnyPermission(a, [['reports', 'finance', 'view'], ['finance', 'billing', 'view']]) },
      { name: 'Client Invoices', href: '/client-invoices', icon: Receipt, visible: (c) => c.client, allow: (a) => hasAnyPermission(a, [['finance', 'billing', 'view'], ['operations', 'bookings', 'view']]) },
      { name: 'Client Payments', href: '/client-payments', icon: CreditCard, visible: (c) => c.client, allow: (a) => hasAnyPermission(a, [['finance', 'billing', 'view'], ['operations', 'bookings', 'view']]) },
    ],
  },
];

export function DashboardLayout() {
  const auth = useAuth();
  const { user, authMe, organisation, zolexoraOrgId, personalSignedIn, isCommander, switchBusiness, signOut } = auth;
  const runtime = useApplicationRuntime();
  const serviceConfig = resolveServiceConfig(runtime, authMe?.workspace_type);
  const navigate = useNavigate();
  const { collapsed, toggleCollapsed, collapse } = useSidebarCollapsed();
  const sidebarRef = useAutoCollapseSidebar(collapsed, collapse);
  const { theme, toggle: toggleTheme } = useTheme();

  const opsModule = runtime.modules['operations'];
  const financeModule = runtime.modules['finance'];
  const visibleAdminItems = SP_ADMIN_MENU_ITEMS.filter((item) => !item.allow || item.allow(auth));

  const filteredNavigation = navigation.map(group => {
    const visibleItems = group.items.filter(item => {
      if (item.visible && !item.visible(serviceConfig)) return false;
      if (item.allow && !item.allow(auth)) return false;
      if (group.section === 'Operations') {
        if (opsModule?.enabled === false) return false;
        const pageCode =
          item.name === 'Bookings' ? 'bookings' :
          item.name === 'Duties' ? 'duties' :
          item.name === 'Dispatch Board' ? 'dispatch' : null;
        if (pageCode && opsModule?.pages?.[pageCode]?.enabled === false) return false;
      }
      if (group.section === 'Finance' && item.href === '/billing') {
        if (financeModule?.enabled === false || financeModule?.pages?.['billing']?.enabled === false) return false;
      }
      return true;
    });
    return { ...group, items: visibleItems };
  }).filter(group => group.items.length > 0);

  const handleSignOut = async () => {
    await signOut();
    navigate('/authentication');
  };

  const handleSwitchBusiness = async () => {
    await switchBusiness();
    navigate('/authentication');
  };

  return (
    <div className="flex min-h-screen bg-slate-950 text-slate-100 antialiased">
      {/* Sidebar */}
      <aside
        ref={sidebarRef}
        className={`fixed inset-y-0 left-0 z-40 flex flex-col border-r border-slate-800/80 bg-slate-900/90 backdrop-blur-xl transition-all duration-200 ${
          collapsed ? 'w-20' : 'w-64'
        }`}
      >
        {/* Brand Header */}
        <SidebarBrand
          applicationName={runtime.branding.application_name}
          subtitle="Transport Hub"
          collapsed={collapsed}
          onToggleCollapse={toggleCollapsed}
        />

        {/* Navigation Sections */}
        <nav className={`flex-1 overflow-y-auto overflow-x-hidden py-4 ${collapsed ? 'px-2 space-y-3' : 'px-3 space-y-6'}`}>
          {filteredNavigation.map((group) => (
            <div key={group.section} className="space-y-1">
              {!collapsed && (
                <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  {group.section}
                </p>
              )}
              <div className={collapsed ? 'space-y-1' : 'mt-2 space-y-0.5'}>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.name}
                      to={item.href}
                      title={collapsed ? item.name : undefined}
                      className={({ isActive }) =>
                        `group flex items-center rounded-lg text-sm font-medium transition ${
                          collapsed ? 'justify-center px-2 py-2.5' : 'justify-between px-3 py-2'
                        } ${
                          isActive
                            ? 'bg-navy-600 text-white shadow-md shadow-navy-800/20'
                            : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
                        }`
                      }
                    >
                      <div className="flex items-center gap-3">
                        <Icon className="h-4 w-4 shrink-0" />
                        {!collapsed && <span>{item.name}</span>}
                      </div>
                      {!collapsed && (
                        <ChevronRight className="h-3.5 w-3.5 opacity-0 group-hover:opacity-100 transition-opacity" />
                      )}
                    </NavLink>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </aside>

      {/* Main Content Area */}
      <div className={`flex flex-1 flex-col min-w-0 transition-all duration-200 ${collapsed ? 'pl-20' : 'pl-64'}`}>
        {/* Top bar */}
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-slate-800/80 bg-slate-950/80 px-8 backdrop-blur-md">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <span>Workspace</span>
            <span>/</span>
            <span className="font-semibold text-slate-200">{organisation?.name || 'Zolexora TMS'}</span>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-700 bg-slate-900/80 text-slate-300 transition hover:bg-slate-800 hover:text-white"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <div className="hidden md:flex items-center gap-2 rounded-full border border-silver-700/30 bg-silver-900/60 px-3 py-1 text-xs font-medium text-silver-300">
              <span className="h-2 w-2 rounded-full bg-silver-300 animate-pulse" />
              API Connected: Render
            </div>

            <TopRightProfileMenu
              displayName={authMe?.full_name || user?.email || 'Authenticated User'}
              subtitle={authMe?.zolexora_id || user?.email || 'Manage Account'}
              organisationName={organisation?.name || 'Zolexora TMS'}
              organisationType={organisation?.organisation_type || 'Transport Org'}
              zolexoraOrgId={zolexoraOrgId || (organisation?.id ? organisation.id.substring(0, 6) : null)}
              roleLabel={authMe?.role_code || 'Member'}
              isCommander={isCommander}
              personalSignedIn={personalSignedIn}
              profileHref="/userprofile"
              adminItems={visibleAdminItems}
              onSwitchBusiness={handleSwitchBusiness}
              onSignOut={handleSignOut}
              accent="navy"
            />
          </div>
        </header>

        {/* Page Body */}
        <main className="flex-1 p-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
