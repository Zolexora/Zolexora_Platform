'use client';

import React, { useEffect, useState } from 'react';
import { EmailLogRecord, EmailSendResponse } from '@/lib/types';
import { fetchEmailLogs, sendTestEmail } from '@/lib/api';

interface EmailLogViewerProps {
  initialLogs: EmailLogRecord[];
  initialTotal: number;
  initialSource: 'mongodb_mirror' | 'local_retained';
  initialMirrorPendingCount: number;
}

export default function EmailLogViewer({ initialLogs, initialTotal, initialSource, initialMirrorPendingCount }: EmailLogViewerProps) {
  const [logs, setLogs] = useState<EmailLogRecord[]>(initialLogs);
  const [total, setTotal] = useState<number>(initialTotal);
  const [source, setSource] = useState(initialSource);
  const [mirrorPendingCount, setMirrorPendingCount] = useState(initialMirrorPendingCount);
  const [page, setPage] = useState<number>(1);
  const [limit] = useState<number>(20);

  // Filters
  const [filterProduct, setFilterProduct] = useState('');
  const [filterProvider, setFilterProvider] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  // Test Send Modal State
  const [isTestModalOpen, setIsTestModalOpen] = useState(false);
  const [testProduct, setTestProduct] = useState('zolexora-fleetcores');
  const [testRecipient, setTestRecipient] = useState('');
  const [testSenderEmail, setTestSenderEmail] = useState('');
  const [testSubject, setTestSubject] = useState('Admincore Health Test');
  const [testSending, setTestSending] = useState(false);
  const [sendResult, setSendResult] = useState<EmailSendResponse | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (page === 1 && !filterProduct && !filterProvider && !filterStatus && !searchQuery && !fromDate && !toDate) {
      setLogs(initialLogs);
      setTotal(initialTotal);
      setSource(initialSource);
      setMirrorPendingCount(initialMirrorPendingCount);
    }
  }, [initialLogs, initialTotal, initialSource, initialMirrorPendingCount, page, filterProduct, filterProvider, filterStatus, searchQuery, fromDate, toDate]);

  const loadLogs = async (newPage = 1, filters = {
    product: filterProduct,
    provider: filterProvider,
    status: filterStatus,
    search: searchQuery.trim(),
    from_date: fromDate,
    to_date: toDate,
  }) => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const res = await fetchEmailLogs({
        product: filters.product || undefined,
        provider: filters.provider || undefined,
        status: filters.status || undefined,
        search: filters.search || undefined,
        from_date: filters.from_date || undefined,
        to_date: filters.to_date || undefined,
        page: newPage,
        limit,
      });
      setLogs(res.logs);
      setTotal(res.total);
      setSource(res.source);
      setMirrorPendingCount(res.mirror_pending_count);
      setPage(newPage);
    } catch (e) {
      console.error('Failed to load email logs:', e);
      setLoadError((e as Error).message || 'Email history is unavailable.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleApplyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    void loadLogs(1);
  };

  const handleResetFilters = () => {
    setFilterProduct('');
    setFilterProvider('');
    setFilterStatus('');
    setSearchQuery('');
    setFromDate('');
    setToDate('');
    void loadLogs(1, { product: '', provider: '', status: '', search: '', from_date: '', to_date: '' });
  };

  const handleSendTest = async (e: React.FormEvent) => {
    e.preventDefault();
    setTestSending(true);
    setSendResult(null);
    setSendError(null);
    try {
      const res = await sendTestEmail({
        product: testProduct,
        to: [testRecipient],
        subject: testSubject,
        text_content: `Automated test email dispatched from Admincore at ${new Date().toISOString()}`,
        ...(testSenderEmail.trim() ? { sender_email: testSenderEmail.trim() } : {}),
      });
      setSendResult(res);
      // Reload logs after dispatch
      setTimeout(() => {
        loadLogs(1);
      }, 500);
    } catch (e: any) {
      console.error('Test email send failed:', e);
      setSendError(e?.message || 'Test email could not be sent.');
    } finally {
      setTestSending(false);
    }
  };

  const getStatusBadge = (status: EmailLogRecord['status']) => {
    switch (status) {
      case 'delivered':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--success-soft)] text-[var(--success)] border border-[var(--success-border)]">
            Delivered
          </span>
        );
      case 'sent':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--border)]">
            Sent
          </span>
        );
      case 'queued':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--border)]">
            Queued
          </span>
        );
      case 'bounced':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)]">
            Bounced
          </span>
        );
      case 'partially_delivered':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--warning-soft)] text-[var(--warning)] border border-[var(--warning-border)]">
            Partial outcomes
          </span>
        );
      case 'complained':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)]">
            Complaint
          </span>
        );
      case 'suppressed':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--warning-soft)] text-[var(--warning)] border border-[var(--warning-border)]">
            Suppressed
          </span>
        );
      case 'delayed':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--warning-soft)] text-[var(--warning)] border border-[var(--warning-border)]">
            Delayed
          </span>
        );
      case 'failed':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)]">
            Failed
          </span>
        );
      case 'unknown':
        return (
          <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[var(--warning-soft)] text-[var(--warning)] border border-[var(--warning-border)]">
            Outcome unknown
          </span>
        );
    }
  };

  return (
    <div className="space-y-4">
      {loadError && <p role="alert" className="rounded border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">Email history unavailable: {loadError}</p>}
      {/* Search & Filter Controls */}
      <div className="bg-[var(--surface-solid)] border border-[var(--border)] p-4 rounded-lg space-y-3">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
          <div>
            <h3 className="text-base font-bold text-[var(--ink)]">Email Delivery Logs</h3>
            <p className="text-xs text-[var(--muted)]">
              {source === 'mongodb_mirror' ? 'Searching the configured MongoDB email history.' : 'Showing locally retained history (up to 10,000 logs).'}
            </p>
            {mirrorPendingCount > 0 && (
              <p className="mt-1 text-xs text-[var(--warning)]">
                {mirrorPendingCount.toLocaleString()} MongoDB mirror sync items remain; history may be incomplete.
              </p>
            )}
          </div>

          <div className="flex items-center space-x-2">
            <button
              onClick={() => setIsTestModalOpen(true)}
              className="px-3.5 py-1.5 bg-[var(--accent)] hover:opacity-90 text-[var(--accent-ink)] rounded text-xs font-semibold shadow transition-colors"
            >
              ✉️ Send Test Dispatch
            </button>
            <button
              onClick={() => loadLogs(page)}
              disabled={isLoading}
              className="px-3 py-1.5 bg-[var(--surface-soft)] hover:bg-[var(--surface-solid)] text-[var(--ink)] rounded text-xs border border-[var(--border)]"
            >
              {isLoading ? 'Loading...' : '↻ Refresh'}
            </button>
          </div>
        </div>

        <form onSubmit={handleApplyFilters} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-2">
          <input
            type="text"
            aria-label="Search retained email logs"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            maxLength={100}
            placeholder="Search email history..."
            className="bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] text-xs rounded px-3 py-1.5 focus:ring-1 focus:ring-[var(--ring)] focus:outline-none"
          />

          <input
            type="text"
            aria-label="Filter by product slug"
            value={filterProduct}
            onChange={(e) => setFilterProduct(e.target.value)}
            maxLength={80}
            placeholder="Product slug (all products)"
            className="bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] text-xs rounded px-2.5 py-1.5 focus:ring-1 focus:ring-[var(--ring)] focus:outline-none"
          />

          <select
            value={filterProvider}
            onChange={(e) => setFilterProvider(e.target.value)}
            className="bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] text-xs rounded px-2.5 py-1.5 focus:ring-1 focus:ring-[var(--ring)] focus:outline-none"
          >
            <option value="">All Providers</option>
            <option value="resend">Resend</option>
            <option value="brevo">Brevo</option>
            <option value="sendgrid">SendGrid</option>
          </select>

          <input
            type="date"
            aria-label="From date (UTC)"
            value={fromDate}
            max={toDate || undefined}
            onChange={(e) => setFromDate(e.target.value)}
            className="bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] text-xs rounded px-2.5 py-1.5 focus:ring-1 focus:ring-[var(--ring)] focus:outline-none"
          />

          <input
            type="date"
            aria-label="To date (UTC)"
            value={toDate}
            min={fromDate || undefined}
            onChange={(e) => setToDate(e.target.value)}
            className="bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] text-xs rounded px-2.5 py-1.5 focus:ring-1 focus:ring-[var(--ring)] focus:outline-none"
          />

          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] text-xs rounded px-2.5 py-1.5 focus:ring-1 focus:ring-[var(--ring)] focus:outline-none"
          >
            <option value="">All Statuses</option>
            <option value="delivered">Delivered</option>
            <option value="sent">Sent</option>
            <option value="queued">Queued</option>
            <option value="bounced">Bounced</option>
            <option value="partially_delivered">Partial outcomes</option>
            <option value="complained">Complaint</option>
            <option value="suppressed">Suppressed</option>
            <option value="delayed">Delayed</option>
            <option value="failed">Failed</option>
            <option value="unknown">Outcome unknown</option>
          </select>

          <div className="flex space-x-1.5">
            <button
              type="submit"
              className="flex-1 px-3 py-1.5 bg-[var(--surface-soft)] hover:bg-[var(--surface-solid)] text-[var(--ink)] rounded text-xs font-semibold border border-[var(--border)] transition-colors"
            >
              Filter
            </button>
            <button
              type="button"
              onClick={handleResetFilters}
              className="px-2.5 py-1.5 bg-[var(--surface-soft)] hover:bg-[var(--surface-solid)] text-[var(--muted)] hover:text-[var(--ink)] rounded text-xs border border-[var(--border)] transition-colors"
            >
              Reset
            </button>
          </div>
        </form>
      </div>

      {/* Logs Table */}
      <div className="bg-[var(--surface-solid)] border border-[var(--border)] rounded-lg overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[var(--page-bg)] text-[var(--muted)] uppercase font-semibold border-b border-[var(--border)]">
              <tr>
                <th className="px-4 py-3">Timestamp (UTC)</th>
                <th className="px-4 py-3">Product</th>
                <th className="px-4 py-3">Recipients</th>
                <th className="px-4 py-3">Subject</th>
                <th className="px-4 py-3">Provider & Account</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {logs.map((log) => (
                <tr key={log.id} className="hover:bg-[var(--surface-soft)] transition-colors">
                  <td className="px-4 py-3 font-mono text-[var(--muted)] whitespace-nowrap">
                    {new Date(log.sent_at).toLocaleString([], {
                      year: 'numeric',
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                      timeZone: 'UTC',
                    })}
                  </td>
                  <td className="px-4 py-3 font-semibold text-[var(--ink)] whitespace-nowrap">
                    <span className="px-2 py-0.5 rounded bg-[var(--surface-soft)] border border-[var(--border)] text-[11px]">
                      {log.product}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-[var(--accent)]">
                    {log.recipient}
                    {(log.recipient_count ?? 1) > 1 && (
                      <span className="ml-2 text-[var(--muted)]" title={`${log.recipient_count} recipients total`}>
                        +{(log.recipient_count ?? 1) - 1} more
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-[var(--ink)] font-medium max-w-xs truncate" title={log.subject}>
                    {log.subject}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <span className="text-[var(--ink)] uppercase font-semibold mr-1">
                      {log.provider}
                    </span>
                    <span className="text-[var(--muted)] text-[11px]">({log.account})</span>
                  </td>
                  <td className="px-4 py-3">
                    {getStatusBadge(log.status)}
                  </td>
                  <td className="px-4 py-3 text-right text-[var(--muted)]">
                    <div className="flex flex-col items-end gap-1">
                      {log.bounce_reason && (
                        <span className="text-[var(--danger)] font-mono text-[11px] truncate max-w-xs" title={log.bounce_reason}>
                          {log.bounce_reason}
                        </span>
                      )}
                      {log.outcome_note && (
                        <span className="text-[var(--warning)] text-[11px] max-w-xs" title={log.outcome_note}>
                          {log.outcome_note}
                        </span>
                      )}
                      {(log.delivered_count ?? 0) + (log.bounced_count ?? 0) + (log.complained_count ?? 0) + (log.suppressed_count ?? 0) > 0 && (
                        <span className="text-[var(--muted)] text-[11px]">
                          {log.delivered_count ?? 0} delivered · {log.bounced_count ?? 0} bounced
                          {(log.complained_count ?? 0) > 0 ? ` · ${log.complained_count ?? 0} complained` : ''}
                          {(log.suppressed_count ?? 0) > 0 ? ` · ${log.suppressed_count ?? 0} suppressed` : ''}
                          {' '}of {log.recipient_count ?? 1}
                        </span>
                      )}
                      {log.clicked ? (
                        <span className="text-[var(--success)] text-[11px]">✓ Clicked</span>
                      ) : log.opened ? (
                        <span className="text-[var(--success)] text-[11px]">✓ Opened</span>
                      ) : log.status === 'delivered' ? (
                        <span className="text-[var(--muted)] text-[11px]">Delivered</span>
                      ) : !log.bounce_reason && !((log.delivered_count ?? 0) + (log.bounced_count ?? 0) + (log.complained_count ?? 0) + (log.suppressed_count ?? 0)) ? (
                        <span className="text-[var(--muted)] text-[11px]">—</span>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {logs.length === 0 && (
          <div className="text-center py-10 text-[var(--muted)] text-xs">
            No email logs found matching criteria.
          </div>
        )}

        {/* Pagination Footer */}
        <div className="p-3 border-t border-[var(--border)] flex items-center justify-between text-xs text-[var(--muted)]">
          <span>
            Showing {logs.length} of {total} records
          </span>
          <div className="flex space-x-2">
            <button
              onClick={() => loadLogs(Math.max(1, page - 1))}
              disabled={page <= 1}
              className="px-2.5 py-1 bg-[var(--surface-soft)] disabled:opacity-40 text-[var(--ink)] rounded border border-[var(--border)]"
            >
              Previous
            </button>
            <span className="px-2.5 py-1 bg-[var(--page-bg)] font-mono text-[var(--ink)] rounded border border-[var(--border)]">
              Page {page}
            </span>
            <button
              onClick={() => loadLogs(page + 1)}
              disabled={page * limit >= total}
              className="px-2.5 py-1 bg-[var(--surface-soft)] disabled:opacity-40 text-[var(--ink)] rounded border border-[var(--border)]"
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {/* Test Email Dispatch Modal */}
      {isTestModalOpen && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--surface-solid)] border border-[var(--border)] rounded-xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
              <h3 className="text-lg font-bold text-[var(--ink)]">Send Transactional Test Email</h3>
              <button
                onClick={() => {
                  setIsTestModalOpen(false);
                  setSendResult(null);
                }}
                className="text-[var(--muted)] hover:text-[var(--ink)] text-lg font-bold p-1"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSendTest} className="space-y-3 text-xs">
              <div>
                <label className="block text-[var(--muted)] mb-1">Source Product:</label>
                <select
                  value={testProduct}
                  onChange={(e) => setTestProduct(e.target.value)}
                  className="w-full bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] rounded p-2 focus:ring-1 focus:ring-[var(--ring)] focus:outline-none"
                >
                  <option value="zolexora-fleetcores">zolexora-fleetcores</option>
                  <option value="zolexora-ims">zolexora-ims</option>
                  <option value="clarityfi">clarityfi</option>
                  <option value="marketplace">marketplace</option>
                </select>
              </div>

              <div>
                <label className="block text-[var(--muted)] mb-1">Recipient Address:</label>
                <input
                  type="email"
                  required
                  value={testRecipient}
                  onChange={(e) => setTestRecipient(e.target.value)}
                  className="w-full bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] rounded p-2 focus:ring-1 focus:ring-[var(--ring)] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[var(--muted)] mb-1">Sender Address (optional if set on provider):</label>
                <input
                  type="email"
                  value={testSenderEmail}
                  onChange={(e) => setTestSenderEmail(e.target.value)}
                  className="w-full bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] rounded p-2 focus:ring-1 focus:ring-[var(--ring)] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[var(--muted)] mb-1">Email Subject:</label>
                <input
                  type="text"
                  required
                  value={testSubject}
                  onChange={(e) => setTestSubject(e.target.value)}
                  className="w-full bg-[var(--surface-soft)] border border-[var(--border)] text-[var(--ink)] rounded p-2 focus:ring-1 focus:ring-[var(--ring)] focus:outline-none"
                />
              </div>

              {sendError && <p role="alert" className="rounded border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-[var(--danger)]">{sendError}</p>}
              {sendResult && (
                <div
                  className={`p-3 rounded border ${
                    sendResult.status === 'unknown'
                      ? 'bg-[var(--warning-soft)] border-[var(--warning-border)] text-[var(--warning)]'
                      : sendResult.success
                      ? 'bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)]'
                      : 'bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)]'
                  }`}
                >
                  <div className="font-semibold">
                    {sendResult.status === 'unknown'
                      ? '⚠ Outcome Unknown'
                      : sendResult.success ? '✓ Dispatch Successful' : '✕ Dispatch Failed'}
                  </div>
                  <div className="text-[11px] mt-1 space-y-0.5">
                    <p>Provider: {sendResult.provider_used} ({sendResult.account_used})</p>
                    <p>{sendResult.status === 'unknown' ? 'Request reference:' : 'Message ID:'} {sendResult.message_id}</p>
                    <p>Status: {sendResult.status}</p>
                    {sendResult.detail && <p>{sendResult.detail}</p>}
                  </div>
                </div>
              )}

              <div className="flex justify-end space-x-2 pt-3 border-t border-[var(--border)]">
                <button
                  type="button"
                  onClick={() => {
                    setIsTestModalOpen(false);
                    setSendResult(null);
                    setSendError(null);
                  }}
                  className="px-4 py-2 bg-[var(--surface-soft)] hover:bg-[var(--surface-solid)] text-[var(--ink)] rounded text-xs transition-colors"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={testSending}
                  className="px-4 py-2 bg-[var(--accent)] hover:opacity-90 disabled:bg-[var(--accent-soft)] text-[var(--accent-ink)] rounded text-xs font-semibold shadow transition-colors"
                >
                  {testSending ? 'Routing & Sending...' : 'Dispatch Email'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
