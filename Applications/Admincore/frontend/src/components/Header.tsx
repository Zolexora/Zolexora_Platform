'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { fetchSystemHealth, fetchDatabaseHealth } from '@/lib/api';

export default function Header() {
  const pathname = usePathname();
  const [healthStatus, setHealthStatus] = useState<'healthy' | 'degraded' | 'unhealthy' | 'unconfigured'>('healthy');
  const [isRefreshing, setIsRefreshing] = useState(false);

  const loadHealth = async () => {
    setIsRefreshing(true);
    try {
      const [sysHealth, dbHealth] = await Promise.all([
        fetchSystemHealth(),
        fetchDatabaseHealth(),
      ]);
      if (sysHealth.status === 'ok' && dbHealth.overall_status === 'healthy') {
        setHealthStatus('healthy');
      } else if (sysHealth.status === 'ok' && dbHealth.overall_status === 'unconfigured') {
        setHealthStatus('unconfigured');
      } else if (dbHealth.overall_status === 'unhealthy') {
        setHealthStatus('unhealthy');
      } else {
        setHealthStatus('degraded');
      }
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
  }, []);

  const navLinks = [
    { href: '/', label: 'Fleet Overview' },
    { href: '/databases', label: 'Database & Storage Capacity' },
    { href: '/accounts', label: 'Dynamic Account Manager' },
    { href: '/email', label: 'Email Operations Panel' },
    { href: '/admin-audit', label: 'Admin Activity Audit' },
  ];

  return (
    <header className="bg-[var(--surface-solid)] border-b border-[var(--border)] text-[var(--ink)] sticky top-0 z-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          {/* Logo & Platform Info */}
          <div className="flex items-center space-x-4">
            <Link href="/" className="flex items-center space-x-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--accent)] font-bold text-[var(--accent-ink)] shadow-md text-lg">
                Z
              </span>
              <div>
                <div className="flex items-center space-x-2">
                  <span className="font-extrabold tracking-wider text-base text-[var(--ink)]">ZOLEXORA</span>
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--border)]">
                    CONTROL PLANE
                  </span>
                </div>
                <p className="text-xs text-[var(--muted)]">Admincore • Web Entry 3095</p>
              </div>
            </Link>
          </div>

          {/* Quick Health & Environment Badges */}
          <div className="flex items-center space-x-3">
            <div className="hidden md:flex items-center space-x-2 px-2.5 py-1 rounded-md bg-[var(--surface-soft)] border border-[var(--border)] text-xs">
              <span className="text-[var(--muted)]">Environments:</span>
              <span className="font-medium text-[var(--success)]">P1 (Edge)</span>
              <span className="text-[var(--muted)]">•</span>
              <span className="font-medium text-[var(--accent)]">P2 (K3s ARM)</span>
            </div>

            <button
              onClick={loadHealth}
              title="Click to refresh system health"
              className={`flex items-center space-x-2 px-3 py-1 rounded-full text-xs font-medium transition-all ${
                healthStatus === 'healthy'
                  ? 'bg-[var(--success-soft)] text-[var(--success)] border border-[var(--success-border)]'
                  : healthStatus === 'unconfigured'
                  ? 'bg-[var(--surface-soft)] text-[var(--muted)] border border-[var(--border)]'
                  : healthStatus === 'unhealthy'
                  ? 'bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)]'
                  : 'bg-[var(--warning-soft)] text-[var(--warning)] border border-[var(--warning-border)]'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  healthStatus === 'healthy'
                    ? 'bg-[var(--success)] animate-pulse'
                    : healthStatus === 'unconfigured'
                    ? 'bg-[var(--surface-soft)]'
                    : healthStatus === 'unhealthy'
                    ? 'bg-[var(--danger)]'
                    : 'bg-[var(--warning)]'
                }`}
              />
              <span>
                {healthStatus === 'healthy'
                  ? 'Operational'
                  : healthStatus === 'unconfigured'
                  ? 'No databases'
                  : healthStatus === 'unhealthy'
                  ? 'Database unavailable'
                  : 'Degraded'}
              </span>
              {isRefreshing && <span className="text-[10px] opacity-75">↻</span>}
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <nav className="flex space-x-1 sm:space-x-4 border-t border-[var(--border)] pt-1 pb-2 overflow-x-auto">
          {navLinks.map((link) => {
            const isActive = pathname === link.href;
            return (
              <Link
                key={link.href}
                href={link.href}
                className={`px-3 py-1.5 text-xs sm:text-sm font-medium rounded-md whitespace-nowrap transition-colors ${
                  isActive
                    ? 'bg-[var(--surface-soft)] text-[var(--ink)] shadow-sm border border-[var(--border)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-soft)]'
                }`}
              >
                {link.label}
              </Link>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
