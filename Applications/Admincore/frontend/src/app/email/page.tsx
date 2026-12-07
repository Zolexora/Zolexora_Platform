'use client';

import React, { useEffect, useState } from 'react';
import EmailQuotaBar from '@/components/EmailQuotaBar';
import EmailStats from '@/components/EmailStats';
import EmailAlertSettings from '@/components/EmailAlertSettings';
import EmailLogViewer from '@/components/EmailLogViewer';
import { fetchEmailAlertRules, fetchEmailDeliveryHealth, fetchEmailQuotas, fetchEmailLogs } from '@/lib/api';
import { EmailAlertRules, EmailDeliveryHealthResponse, ProductQuotaMetric, ProviderQuotaMetric, EmailLogRecord } from '@/lib/types';

export default function EmailOperationsPage() {
  const [providers, setProviders] = useState<ProviderQuotaMetric[]>([]);
  const [productQuotas, setProductQuotas] = useState<ProductQuotaMetric[]>([]);
  const [deliveryHealth, setDeliveryHealth] = useState<EmailDeliveryHealthResponse | null>(null);
  const [alertRules, setAlertRules] = useState<EmailAlertRules | null>(null);
  const [initialLogs, setInitialLogs] = useState<EmailLogRecord[]>([]);
  const [totalLogs, setTotalLogs] = useState<number>(0);
  const [logSource, setLogSource] = useState<'mongodb_mirror' | 'local_retained'>('local_retained');
  const [mirrorPendingCount, setMirrorPendingCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [quotasError, setQuotasError] = useState<string | null>(null);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [deliveryError, setDeliveryError] = useState<string | null>(null);
  const [alertRulesError, setAlertRulesError] = useState<string | null>(null);

  const loadData = async () => {
    setIsLoading(true);
    setQuotasError(null);
    setLogsError(null);
    setDeliveryError(null);
    const [quotasResult, logsResult, deliveryResult] = await Promise.allSettled([
      fetchEmailQuotas(),
      fetchEmailLogs({ page: 1, limit: 20 }),
      fetchEmailDeliveryHealth(),
    ]);
    if (quotasResult.status === 'fulfilled') {
      setProviders(quotasResult.value.providers);
      setProductQuotas(quotasResult.value.products);
    }
    else setQuotasError((quotasResult.reason as Error).message || 'Provider quota data is unavailable.');
    if (logsResult.status === 'fulfilled') {
      setInitialLogs(logsResult.value.logs);
      setTotalLogs(logsResult.value.total);
      setLogSource(logsResult.value.source);
      setMirrorPendingCount(logsResult.value.mirror_pending_count);
    } else setLogsError((logsResult.reason as Error).message || 'Email history is unavailable.');
    if (deliveryResult.status === 'fulfilled') setDeliveryHealth(deliveryResult.value);
    else setDeliveryError((deliveryResult.reason as Error).message || 'Delivery health is unavailable.');
    setIsLoading(false);
  };

  useEffect(() => {
    loadData();
    fetchEmailAlertRules().then(setAlertRules).catch((error: Error) => {
      setAlertRulesError(error.message || 'Email alert settings are unavailable.');
    });
    const interval = setInterval(loadData, 30000);
    return () => clearInterval(interval);
  }, []);

  const totalSentToday = providers.reduce((acc, curr) => acc + curr.daily_used, 0);
  const outcomes = initialLogs.filter((l) => l.status !== 'queued' && l.status !== 'unknown');
  const acceptedCount = outcomes.filter((l) => l.status !== 'failed').length;
  const emailOutcomes = initialLogs.reduce((counts, log) => {
    counts.delivered += (log.delivered_count ?? 0) || (log.status === 'delivered' ? log.recipient_count ?? 1 : 0);
    counts.bounced += (log.bounced_count ?? 0) || (log.status === 'bounced' ? log.recipient_count ?? 1 : 0);
    counts.complained += (log.complained_count ?? 0) || (log.status === 'complained' ? log.recipient_count ?? 1 : 0);
    counts.suppressed += (log.suppressed_count ?? 0) || (log.status === 'suppressed' ? log.recipient_count ?? 1 : 0);
    counts.failed += log.status === 'failed' ? log.recipient_count ?? 1 : 0;
    return counts;
  }, { delivered: 0, bounced: 0, complained: 0, suppressed: 0, failed: 0 });
  const deliveryEvents = emailOutcomes.delivered + emailOutcomes.bounced + emailOutcomes.complained + emailOutcomes.suppressed + emailOutcomes.failed;
  const unsuccessfulEvents = emailOutcomes.bounced + emailOutcomes.complained + emailOutcomes.suppressed + emailOutcomes.failed;
  const acceptanceRate = outcomes.length ? Number(((acceptedCount / outcomes.length) * 100).toFixed(1)) : null;
  const bounceRate = deliveryEvents
    ? Number(((unsuccessfulEvents / deliveryEvents) * 100).toFixed(1))
    : null;

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--border)] pb-4">
        <div>
          <h1 className="text-2xl font-black tracking-tight text-[var(--ink)]">
            Unified Transactional Email Gateway
          </h1>
          <p className="text-sm text-[var(--muted)] mt-1">
            Provider failover across Resend, Brevo, and SendGrid. Search the configured MongoDB history with a local 10,000-log fallback; signed Resend delivery events update records idempotently.
          </p>
        </div>
        <button
          onClick={loadData}
          disabled={isLoading}
          className="self-start sm:self-auto px-3.5 py-1.5 bg-[var(--surface-soft)] hover:bg-[var(--surface-solid)] border border-[var(--border)] text-[var(--ink)] rounded text-xs font-medium transition-colors"
        >
          {isLoading ? 'Updating...' : '↻ Refresh Status'}
        </button>
      </div>

      {quotasError && <p role="alert" className="rounded border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">Quota data unavailable: {quotasError}</p>}
      {logsError && <p role="alert" className="rounded border border-[var(--warning-border)] bg-[var(--warning-soft)] p-3 text-sm text-[var(--warning)]">Email history unavailable: {logsError}</p>}
      {deliveryError && <p role="alert" className="rounded border border-[var(--warning-border)] bg-[var(--warning-soft)] p-3 text-sm text-[var(--warning)]">Delivery health unavailable: {deliveryError}</p>}
      {alertRulesError && <p role="alert" className="rounded border border-[var(--warning-border)] bg-[var(--warning-soft)] p-3 text-sm text-[var(--warning)]">Email alert settings unavailable: {alertRulesError}</p>}

      <section>
        <EmailQuotaBar
          providers={providers}
          products={productQuotas}
          totalSentToday={totalSentToday}
          acceptanceRatePercent={acceptanceRate}
          bounceRatePercent={bounceRate}
        />
      </section>

      {deliveryHealth && <EmailStats data={deliveryHealth} />}
      {alertRules && (
        <EmailAlertSettings
          rules={alertRules}
          products={deliveryHealth?.products ?? []}
          providers={providers}
          onSaved={setAlertRules}
        />
      )}

      <section>
        <EmailLogViewer
          initialLogs={initialLogs}
          initialTotal={totalLogs}
          initialSource={logSource}
          initialMirrorPendingCount={mirrorPendingCount}
        />
      </section>
    </div>
  );
}
