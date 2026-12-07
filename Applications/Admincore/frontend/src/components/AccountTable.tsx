'use client';

import React, { useState } from 'react';
import { DiscoveredAccount, AccountStatus, AccountSyncResponse } from '@/lib/types';
import { deleteConnection, syncAccounts, updateAccountStatus } from '@/lib/api';

interface AccountTableProps {
  initialAccounts: DiscoveredAccount[];
  onAccountsUpdated?: () => void;
}

export default function AccountTable({
  initialAccounts: accounts,
  onAccountsUpdated,
}: AccountTableProps) {
  const [actionError, setActionError] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<AccountSyncResponse | null>(null);
  const [updatingAccountId, setUpdatingAccountId] = useState<string | null>(null);
  const [filterProvider, setFilterProvider] = useState<string>('ALL');

  const handleSync = async () => {
    setIsSyncing(true);
    setSyncResult(null);
    try {
      const res = await syncAccounts();
      setSyncResult(res);
      if (onAccountsUpdated) onAccountsUpdated();
    } catch (e) {
      console.error('Account sync failed:', e);
      setSyncResult({
        status: 'failed',
        discovered_count: accounts.length,
        active_count: accounts.filter((a) => a.status === 'ACTIVE').length,
        throttled_count: accounts.filter((a) => a.status === 'QUOTA_THROTTLED').length,
        degraded_count: accounts.filter((a) => a.status === 'DEGRADED').length,
        disconnected_count: accounts.filter((a) => a.status === 'DISCONNECTED').length,
        diagnostics: [`Sync request failed: ${e instanceof Error ? e.message : String(e)}`],
        timestamp: new Date().toISOString(),
      });
    } finally {
      setIsSyncing(false);
    }
  };

  const handleStatusChange = async (accountId: string, newStatus: AccountStatus) => {
    setUpdatingAccountId(accountId);
    try {
      await updateAccountStatus(accountId, newStatus);
      if (onAccountsUpdated) onAccountsUpdated();
    } catch (e: any) {
      setActionError(e?.message || 'Status update failed');
    } finally {
      setUpdatingAccountId(null);
    }
  };

  const handleRemove = async (account: DiscoveredAccount) => {
    if (!window.confirm(`Remove "${account.alias}"? Its values in Infisical are not touched.`)) return;
    setUpdatingAccountId(account.id);
    try {
      await deleteConnection(account.id);
      if (onAccountsUpdated) onAccountsUpdated();
    } catch (e: any) {
      setActionError(e?.message || 'Remove failed');
    } finally {
      setUpdatingAccountId(null);
    }
  };

  const getStatusBadge = (status: AccountStatus) => {
    switch (status) {
      case 'ACTIVE':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--success-soft)] text-[var(--success)] border border-[var(--success-border)]">
            ACTIVE
          </span>
        );
      case 'DRAINING':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--warning-soft)] text-[var(--warning)] border border-[var(--warning-border)]">
            DRAINING
          </span>
        );
      case 'DEGRADED':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--warning-soft)] text-[var(--warning)] border border-[var(--warning-border)]">
            DEGRADED
          </span>
        );
      case 'QUOTA_THROTTLED':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)]">
            QUOTA_THROTTLED
          </span>
        );
      case 'DISCONNECTED':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--surface-soft)] text-[var(--muted)] border border-[var(--border)]">
            DISCONNECTED
          </span>
        );
    }
  };

  const getProviderBadge = (provider: string) => {
    return (
      <span className="px-2 py-0.5 rounded text-[11px] font-semibold uppercase border bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--border)]">
        {provider}
      </span>
    );
  };

  const filteredAccounts = accounts.filter((acc) => {
    if (filterProvider !== 'ALL' && acc.provider !== filterProvider) return false;
    return true;
  });

  return (
    <div className="space-y-4">
      {/* Top Action Bar with Sync Trigger & Filters */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 bg-[var(--surface-solid)] border border-[var(--border)] p-4 rounded-lg">
        <div>
          <h3 className="text-base font-bold text-[var(--ink)]">Connections</h3>
          <p className="text-xs text-[var(--muted)]">
            DISCONNECTED means a named key is missing in Infisical. DEGRADED means its provider probe failed. Draining connections are skipped by email routing and storage.
          </p>
        </div>

        <div className="flex items-center space-x-3 w-full sm:w-auto justify-between sm:justify-end">
          <select
            value={filterProvider}
            onChange={(e) => setFilterProvider(e.target.value)}
            className="bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] text-xs rounded px-2.5 py-1.5 focus:ring-1 focus:ring-[var(--ring)] focus:outline-none"
          >
            <option value="ALL">All Providers</option>
            <option value="supabase">Supabase</option>
            <option value="mongodb">MongoDB</option>
            <option value="r2">Cloudflare R2</option>
            <option value="cloudflare">Cloudflare</option>
            <option value="firebase">Firebase</option>
            <option value="resend">Resend</option>
            <option value="brevo">Brevo</option>
            <option value="sendgrid">SendGrid</option>
          </select>

          <button
            onClick={handleSync}
            disabled={isSyncing}
            className="px-3.5 py-1.5 bg-[var(--accent)] hover:opacity-90 disabled:bg-[var(--accent-soft)] disabled:opacity-60 text-[var(--accent-ink)] rounded text-xs font-semibold shadow flex items-center space-x-1.5 transition-colors whitespace-nowrap"
          >
            <span>{isSyncing ? 'Reloading…' : 'Reload from Infisical'}</span>
          </button>
        </div>
      </div>

      {/* Sync Status Feedback Toast/Banner */}
      {syncResult && (
        <div
          className={`p-3 rounded-lg text-xs border flex items-center justify-between ${
            syncResult.status === 'success'
              ? 'bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)]'
              : 'bg-[var(--warning-soft)] border-[var(--warning-border)] text-[var(--warning)]'
          }`}
        >
          <div>
            <span className="font-semibold uppercase tracking-wider mr-2">
              Sync Status: {syncResult.status}
            </span>
            Loaded {syncResult.discovered_count} connections ({syncResult.active_count} active,{' '}
            {syncResult.throttled_count} throttled, {syncResult.degraded_count} degraded,{' '}
            {syncResult.disconnected_count} disconnected).
            {syncResult.diagnostics.length > 0 && (
              <p className="mt-1 text-[11px] opacity-90">{syncResult.diagnostics.join(' • ')}</p>
            )}
          </div>
          <button
            onClick={() => setSyncResult(null)}
            className="text-xs px-2 py-0.5 rounded bg-[var(--surface-soft)] hover:bg-[var(--surface-solid)] ml-2"
          >
            ✕
          </button>
        </div>
      )}

      {actionError && (
        <div className="p-3 rounded-lg text-xs border bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)] flex justify-between">
          <span>{actionError}</span>
          <button onClick={() => setActionError(null)} className="ml-2">✕</button>
        </div>
      )}

      {/* Accounts Table */}
      <div className="bg-[var(--surface-solid)] border border-[var(--border)] rounded-lg overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--page-bg)] text-[var(--muted)] uppercase font-semibold border-b border-[var(--border)]">
              <tr>
                <th className="px-4 py-3">Provider</th>
                <th className="px-4 py-3">Account Alias</th>
                <th className="px-4 py-3">Target / Project ID</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Quota Consumption</th>
                <th className="px-4 py-3">Latency</th>
                <th className="px-4 py-3 text-right">Operational Mode</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {filteredAccounts.map((account) => {
                const isUpdating = updatingAccountId === account.id;
                const quotaPercent = Math.min(100, Math.max(0, account.quota_percentage || 0));
                const isThrottled = account.status === 'QUOTA_THROTTLED' || quotaPercent >= 90;

                return (
                  <tr key={account.id} className="hover:bg-[var(--surface-soft)] transition-colors">
                    <td className="px-4 py-3">
                      {getProviderBadge(account.provider)}
                    </td>
                    <td className="px-4 py-3 font-semibold text-[var(--ink)]">
                      {account.alias}
                    </td>
                    <td className="px-4 py-3 font-mono text-[var(--ink)]">
                      {account.project_id_or_account_id}
                    </td>
                    <td className="px-4 py-3">
                      {getStatusBadge(account.status)}
                      {account.health_detail && (
                        <p className="mt-1 max-w-56 text-[10px] text-[var(--warning)]" title={account.health_detail}>
                          {account.health_detail}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 min-w-[180px]">
                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-[var(--muted)]">
                            {account.daily_quota_used !== null && account.daily_quota_used !== undefined
                              ? `${account.daily_quota_used} / ${account.daily_quota_total} (day)`
                              : account.monthly_quota_used !== null && account.monthly_quota_used !== undefined
                              ? `${(account.monthly_quota_used / (1024 * 1024)).toFixed(0)} MB / ${(
                                  (account.monthly_quota_total || 0) /
                                  (1024 * 1024)
                                ).toFixed(0)} MB`
                              : '—'}
                          </span>
                          <span
                            className={`font-semibold ${
                              isThrottled ? 'text-[var(--danger)]' : 'text-[var(--ink)]'
                            }`}
                          >
                            {quotaPercent.toFixed(1)}%
                          </span>
                        </div>
                        <div className="w-full bg-[var(--page-bg)] rounded-full h-1.5 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              isThrottled
                                ? 'bg-[var(--danger)]'
                                : quotaPercent >= 70
                                ? 'bg-[var(--warning)]'
                                : 'bg-[var(--success)]'
                            }`}
                            style={{ width: `${quotaPercent}%` }}
                          />
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[var(--ink)]">
                      {account.latency_ms ? `${account.latency_ms}ms` : '—'}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <select
                        value={account.status === 'DRAINING' ? 'DRAINING' : 'ACTIVE'}
                        disabled={isUpdating}
                        onChange={(e) =>
                          handleStatusChange(account.id, e.target.value as AccountStatus)
                        }
                        className="bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] text-xs rounded px-2 py-1 focus:ring-1 focus:ring-[var(--ring)] focus:outline-none"
                      >
                        <option value="ACTIVE">ACTIVE</option>
                        <option value="DRAINING">DRAINING</option>
                      </select>
                      <button
                        onClick={() => handleRemove(account)}
                        disabled={isUpdating}
                        className="ml-2 rounded border border-[var(--danger-border)] px-2 py-1 text-xs text-[var(--danger)] hover:bg-[var(--danger-soft)] disabled:opacity-50"
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {filteredAccounts.length === 0 && (
            <div className="text-center py-8 text-[var(--muted)] text-xs">
              No connections yet. Add one above.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
