'use client';

import React, { useEffect, useRef, useState } from 'react';
import FleetGrid from '@/components/FleetGrid';
import DiagnosticBanner from '@/components/DiagnosticBanner';
import { fetchFleetOverview, fetchAccounts } from '@/lib/api';
import { FleetService, AccountDiagnosticAlert } from '@/lib/types';

export default function FleetOverviewPage() {
  const [services, setServices] = useState<FleetService[]>([]);
  const [alerts, setAlerts] = useState<AccountDiagnosticAlert[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [fleetError, setFleetError] = useState<string | null>(null);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const loadingRef = useRef(false);

  const loadData = async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setIsLoading(true);
    setFleetError(null);
    setAccountsError(null);
    try {
      const [fleetResult, accountsResult] = await Promise.allSettled([
        fetchFleetOverview(),
        fetchAccounts(),
      ]);
      if (fleetResult.status === 'fulfilled') {
        setServices(fleetResult.value);
      } else {
        setFleetError(fleetResult.reason instanceof Error ? fleetResult.reason.message : 'Fleet overview is unavailable.');
      }
      if (accountsResult.status === 'fulfilled') {
        setAlerts(accountsResult.value.alerts);
      } else {
        setAccountsError(accountsResult.reason instanceof Error ? accountsResult.reason.message : 'Connection diagnostics are unavailable.');
      }
    } finally {
      loadingRef.current = false;
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    const interval = setInterval(loadData, 30000);
    return () => clearInterval(interval);
  }, []);

  const degradedApps = services.filter((service) =>
    service.environment === 'Platform Apps' && (service.status === 'degraded' || service.status === 'critical')
  );

  return (
    <div className="space-y-6">
      <div className="border-b border-[var(--border)] pb-4">
        <h1 className="text-2xl font-black tracking-tight text-[var(--ink)]">
          Command Center Fleet Overview
        </h1>
        <p className="text-sm text-[var(--muted)] mt-1">
          Live health checks for product gateways, routed web apps, documented backend routes, shared AuthGuard services, Admincore, and provider connections.
        </p>
      </div>

      {fleetError && <p role="alert" className="rounded border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">Latest fleet check failed; showing the last successful results if available: {fleetError}</p>}
      {accountsError && <p role="alert" className="rounded border border-[var(--warning-border)] bg-[var(--warning-soft)] p-3 text-sm text-[var(--warning)]">Connection diagnostics refresh failed; prior alerts may be stale: {accountsError}</p>}
      {degradedApps.length > 0 && (
        <section role="alert" aria-live="polite" className="rounded border border-[var(--danger-border)] bg-[var(--danger-soft)] p-4 text-sm text-[var(--danger)]">
          <p className="font-semibold">{degradedApps.length} product health checks need attention</p>
          <p className="mt-1 text-[var(--danger)]">
            {degradedApps.slice(0, 5).map((service) => service.name).join(', ')}
            {degradedApps.length > 5 ? `, and ${degradedApps.length - 5} more` : ''}
          </p>
        </section>
      )}
      <DiagnosticBanner alerts={alerts} />

      <FleetGrid
        services={services}
        onRefresh={loadData}
        isLoading={isLoading}
      />
    </div>
  );
}
