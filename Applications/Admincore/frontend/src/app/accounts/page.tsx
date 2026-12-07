'use client';

import React, { useEffect, useState } from 'react';
import AccountTable from '@/components/AccountTable';
import ConnectionForm from '@/components/ConnectionForm';
import { fetchAccounts } from '@/lib/api';
import { AccountDiagnosticAlert, DiscoveredAccount } from '@/lib/types';

export default function ConnectionsPage() {
  const [accounts, setAccounts] = useState<DiscoveredAccount[]>([]);
  const [alerts, setAlerts] = useState<AccountDiagnosticAlert[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadAccounts = async () => {
    setLoadError(null);
    try {
      const response = await fetchAccounts();
      setAccounts(response.accounts);
      setAlerts(response.alerts);
    } catch (reason: unknown) {
      setLoadError(reason instanceof Error ? reason.message : 'Connections are unavailable.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadAccounts();
    const interval = setInterval(loadAccounts, 30000);
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="space-y-6">
      <div className="border-b border-[var(--border)] pb-4">
        <h1 className="text-2xl font-black tracking-tight text-[var(--ink)]">Connections</h1>
        <p className="text-sm text-[var(--muted)] mt-1">
          Supabase, MongoDB, R2, email, Cloudflare and Firebase accounts to monitor and use. Values stay in Infisical; the panel only stores key names.
        </p>
      </div>

      {loadError && <p role="alert" className="rounded border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">Connections unavailable: {loadError}</p>}
      {alerts.map((alert) => (
        <div key={`${alert.connection_id}:${alert.expected_secret}`} role="alert" className="rounded border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">
          <p>{alert.message}</p>
          <p className="mt-1 text-xs">Expected Infisical key: <code>{alert.expected_secret}</code> at <code>{alert.infisical_path}</code></p>
        </div>
      ))}
      <ConnectionForm onSaved={loadAccounts} />

      {isLoading ? (
        <div className="text-center py-12 text-[var(--muted)] text-sm">Loading connections…</div>
      ) : (
        <AccountTable initialAccounts={accounts} onAccountsUpdated={loadAccounts} />
      )}
    </div>
  );
}
