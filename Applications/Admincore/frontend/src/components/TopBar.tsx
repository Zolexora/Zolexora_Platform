'use client';

import React, { useState, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { fetchSystemHealth, fetchDatabaseHealth } from '@/lib/api';
import { useAdminAuth } from './AuthGate';
import { useTheme } from './ThemeProvider';
import { MenuIcon, RefreshIcon } from './icons';

interface TopBarProps {
  isSidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onMobileMenuToggle: () => void;
  permissions: ReadonlySet<string>;
}

export default function TopBar({
  onToggleSidebar,
  onMobileMenuToggle,
  permissions,
}: TopBarProps) {
  const pathname = usePathname();
  const { user, signOut } = useAdminAuth();
  const { theme, toggleTheme } = useTheme();
  const [healthStatus, setHealthStatus] = useState<'healthy' | 'degraded' | 'unhealthy' | 'unconfigured'>('healthy');
  const [environment, setEnvironment] = useState<string>('Development');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastCheck, setLastCheck] = useState<string>('');

  const handleSignOut = () => {
    void signOut();
  };

  const loadHealth = async () => {
    setIsRefreshing(true);
    try {
      const sysHealth = await fetchSystemHealth();
      const dbHealth = permissions.has('admincore:telemetry:read')
        ? await fetchDatabaseHealth()
        : null;
      setEnvironment(sysHealth.environment || 'Development');
      if (!dbHealth) {
        setHealthStatus(sysHealth.status === 'ok' ? 'healthy' : 'degraded');
      } else if (sysHealth.status === 'ok' && dbHealth.overall_status === 'healthy') {
        setHealthStatus('healthy');
      } else if (sysHealth.status === 'ok' && dbHealth.overall_status === 'unconfigured') {
        setHealthStatus('unconfigured');
      } else {
        setHealthStatus(dbHealth.overall_status === 'unhealthy' ? 'unhealthy' : 'degraded');
      }
      setLastCheck(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    } catch {
      setHealthStatus('degraded');
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    loadHealth();
    const interval = setInterval(loadHealth, 30000);
    return () => clearInterval(interval);
  }, [permissions, user]);

  const getBreadcrumb = () => {
    switch (pathname) {
      case '/databases':
        return { category: 'Infrastructure', title: 'Database & Storage Capacity' };
      case '/accounts':
        return { category: 'Secrets & IAM', title: 'Dynamic Account Manager' };
      case '/email':
        return { category: 'Communications', title: 'Email Operations Panel' };
      case '/admin-audit':
        return { category: 'Security', title: 'Admin Activity Audit' };
      default:
        return { category: 'Platform Core', title: 'Fleet Overview & Command Center' };
    }
  };

  const breadcrumb = getBreadcrumb();

  return (
    <header className="sticky top-0 z-30 flex h-16 w-full items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] backdrop-blur-xl px-4 sm:px-6 lg:px-8">
      {/* Left: Mobile Toggle + Breadcrumb */}
      <div className="flex items-center space-x-3 sm:space-x-4">
        {/* Mobile Hamburger */}
        <button
          onClick={onMobileMenuToggle}
          className="lg:hidden p-2 rounded-xl text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-soft)] focus:outline-none"
          title="Open Navigation Menu"
        >
          <MenuIcon className="w-5 h-5" />
        </button>

        {/* Desktop Collapse Toggle Shortcut */}
        <button
          onClick={onToggleSidebar}
          className="hidden lg:flex p-2 rounded-xl text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-soft)] transition-colors"
          title="Toggle Aside Panel"
        >
          <MenuIcon className="w-5 h-5" />
        </button>

        {/* Breadcrumb Display */}
        <div className="flex items-center space-x-2 text-xs sm:text-sm">
          <span className="text-[var(--muted)] font-medium hidden md:inline">{breadcrumb.category}</span>
          <span className="text-[var(--muted)] hidden md:inline">/</span>
          <span className="font-bold text-[var(--ink)] tracking-tight text-sm sm:text-base">
            {breadcrumb.title}
          </span>
        </div>
      </div>

      {/* Right: Operational Status & Controls */}
      <div className="flex items-center space-x-2.5 sm:space-x-3.5">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          className="rounded-lg border border-[var(--border)] bg-[var(--surface-solid)] px-3 py-2 text-xs font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-soft)] hover:text-[var(--ink)]"
        >
          {theme === 'dark' ? '☼ Light' : '☾ Dark'}
        </button>

        {/* Environment Badge */}
        <div className="hidden md:flex items-center space-x-2 px-3 py-1 rounded-full bg-[var(--surface-solid)] border border-[var(--border)] text-xs">
          <span className="text-[var(--muted)]">Environment:</span>
          <span className="font-semibold text-[var(--success)] capitalize">{environment}</span>
          <span className="text-[var(--muted)]">•</span>
          <span className="font-semibold text-[var(--accent)]">Web Entry :3095</span>
        </div>

        {/* Refresh Trigger */}
        <button
          onClick={loadHealth}
          disabled={isRefreshing}
          className={`flex items-center justify-center p-2 rounded-lg bg-[var(--surface-solid)] hover:bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--muted)] hover:text-[var(--ink)] transition-colors ${
            isRefreshing ? 'animate-spin text-[var(--accent)]' : ''
          }`}
          title={lastCheck ? `Refreshed at ${lastCheck}` : 'Refresh health telemetry'}
        >
          <RefreshIcon className="w-4 h-4" />
        </button>

        {/* Health Status Indicator Badge */}
        <div
          className={`flex items-center space-x-2 px-3 py-1 rounded-full text-xs font-semibold border transition-all ${
            healthStatus === 'healthy'
              ? 'bg-[var(--success-soft)] text-[var(--success)] border-[var(--success-border)] shadow-sm '
              : healthStatus === 'unconfigured'
                ? 'bg-[var(--surface-soft)] text-[var(--muted)] border-[var(--border)]'
              : healthStatus === 'unhealthy'
              ? 'bg-[var(--danger-soft)] text-[var(--danger)] border-[var(--danger-border)]'
              : 'bg-[var(--warning-soft)] text-[var(--warning)] border-[var(--warning-border)] shadow-sm '
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              healthStatus === 'healthy'
                ? 'bg-[var(--success)] animate-pulse'
                : healthStatus === 'unconfigured'
                ? 'bg-[var(--muted)]'
                : healthStatus === 'unhealthy'
                ? 'bg-[var(--danger)]'
                : 'bg-[var(--warning)]'
            }`}
          />
          <span className="capitalize">
            {healthStatus === 'healthy'
              ? 'System Operational'
              : healthStatus === 'unconfigured'
              ? 'No database connections'
              : healthStatus === 'unhealthy'
              ? 'Database unavailable'
              : 'Degraded'}
          </span>
        </div>

        <button
          onClick={() => void handleSignOut()}
          title={user?.email ? `Signed in as ${user.email}` : undefined}
          className="px-3 py-1 rounded-lg bg-[var(--surface-solid)] hover:bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] hover:text-[var(--ink)] text-xs font-medium transition-colors"
        >
          Sign out
        </button>
      </div>
    </header>
  );
}
