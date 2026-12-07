'use client';

import { useEffect, useState } from 'react';
import { fetchAdminAudit } from '@/lib/api';
import type { AdminAuditEvent } from '@/lib/types';

const PAGE_SIZE = 50;

export default function AdminAuditPage() {
  const [events, setEvents] = useState<AdminAuditEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setError(null);
    fetchAdminAudit({ page, limit: PAGE_SIZE })
      .then((response) => {
        if (!active) return;
        setEvents(response.events);
        setTotal(response.total);
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setError(reason instanceof Error ? reason.message : 'Admin activity is unavailable.');
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => { active = false; };
  }, [page]);

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 border-b border-[var(--border)] pb-4">
        <div>
          <h1 className="text-2xl font-black tracking-tight text-[var(--ink)]">Admin Activity Audit</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Admincore changes and verification-record views, with response status. Request bodies and secret values are not recorded.
          </p>
        </div>
        <span className="text-xs text-[var(--muted)]">Most recent {total.toLocaleString()} events · capped at 10,000</span>
      </div>

      {error && <p role="alert" className="rounded border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">Audit history unavailable: {error}</p>}

      <div className="overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--surface-solid)]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[var(--border)] bg-[var(--surface-soft)] text-[var(--muted)] uppercase">
            <tr>
              <th className="px-4 py-3">Time (UTC)</th>
              <th className="px-4 py-3">Admin ID</th>
              <th className="px-4 py-3">Action</th>
              <th className="px-4 py-3">Resource</th>
              <th className="px-4 py-3 text-right">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {events.map((event) => (
              <tr key={event.id} className="hover:bg-[var(--surface-soft)]">
                <td className="px-4 py-3 whitespace-nowrap font-mono text-[var(--muted)]">
                  {new Date(event.occurred_at).toLocaleString([], { timeZone: 'UTC' })}
                </td>
                <td className="px-4 py-3 font-mono text-[var(--ink)]">{event.actor_id}</td>
                <td className="px-4 py-3 font-semibold text-[var(--ink)]">{event.action}</td>
                <td className="px-4 py-3 font-mono text-[var(--ink)]">{event.resource}</td>
                <td className="px-4 py-3 text-right">
                  <span className={`rounded border px-2 py-1 font-mono ${
                    event.status_code < 400
                      ? 'border-[var(--success-border)] bg-[var(--success-soft)] text-[var(--success)]'
                      : 'border-[var(--warning-border)] bg-[var(--warning-soft)] text-[var(--warning)]'
                  }`}>
                    {event.status_code}
                  </span>
                </td>
              </tr>
            ))}
            {!isLoading && events.length === 0 && !error && (
              <tr><td colSpan={5} className="px-4 py-12 text-center text-[var(--muted)]">No admin activity recorded yet.</td></tr>
            )}
            {isLoading && (
              <tr><td colSpan={5} className="px-4 py-12 text-center text-[var(--muted)]">Loading audit history…</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-xs text-[var(--muted)]">
        <span>Page {page} of {pageCount}</span>
        <div className="flex gap-2">
          <button type="button" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={page === 1 || isLoading}
            className="rounded border border-[var(--border)] bg-[var(--surface-soft)] px-3 py-1.5 text-[var(--ink)] disabled:opacity-40">Previous</button>
          <button type="button" onClick={() => setPage((current) => Math.min(pageCount, current + 1))} disabled={page >= pageCount || isLoading}
            className="rounded border border-[var(--border)] bg-[var(--surface-soft)] px-3 py-1.5 text-[var(--ink)] disabled:opacity-40">Next</button>
        </div>
      </div>
    </div>
  );
}
