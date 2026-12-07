'use client';

import React from 'react';
import { ProductQuotaMetric, ProviderQuotaMetric } from '@/lib/types';

interface EmailQuotaBarProps {
  providers: ProviderQuotaMetric[];
  products: ProductQuotaMetric[];
  totalSentToday?: number;
  acceptanceRatePercent?: number | null;
  bounceRatePercent?: number | null;
}

export default function EmailQuotaBar({
  providers,
  products,
  totalSentToday = 0,
  acceptanceRatePercent = null,
  bounceRatePercent = null,
}: EmailQuotaBarProps) {
  const getProviderColor = (providerName: string) => {
    switch (providerName) {
      case 'resend':
        return {
          name: 'Resend Primary',
          tier: '100 recipients / day',
          badge: 'bg-[var(--surface-soft)] text-[var(--ink)] border-[var(--border)]',
        };
      case 'brevo':
        return {
          name: 'Brevo Backup',
          tier: '300 recipients / day',
          badge: 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--border)]',
        };
      case 'sendgrid':
        return {
          name: 'SendGrid Tertiary',
          tier: '100 recipients / day',
          badge: 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--border)]',
        };
      default:
        return {
          name: providerName,
          tier: 'Standard',
          badge: 'bg-[var(--surface-soft)] text-[var(--ink)] border-[var(--border)]',
        };
    }
  };

  return (
    <div className="space-y-6">
      {/* Delivery Health Metrics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-[var(--surface-solid)] border border-[var(--border)] rounded-lg p-4">
          <p className="text-xs font-semibold text-[var(--muted)] uppercase tracking-wider">
            Recipients Counted Against Limit Today
          </p>
          <div className="flex items-baseline space-x-2 mt-1">
            <span className="text-2xl font-extrabold text-[var(--ink)]">{totalSentToday}</span>
              <span className="text-xs text-[var(--muted)]">across {providers.length} configured email connections today</span>
          </div>
        </div>

        <div className="bg-[var(--surface-solid)] border border-[var(--border)] rounded-lg p-4">
          <p className="text-xs font-semibold text-[var(--muted)] uppercase tracking-wider">
            Provider Acceptance Rate
          </p>
          <div className="flex items-baseline space-x-2 mt-1">
            <span className="text-2xl font-extrabold text-[var(--success)]">
              {acceptanceRatePercent === null ? '—' : `${acceptanceRatePercent}%`}
            </span>
            <span className="text-xs text-[var(--muted)]">based on recent send logs</span>
          </div>
        </div>

        <div className="bg-[var(--surface-solid)] border border-[var(--border)] rounded-lg p-4">
          <p className="text-xs font-semibold text-[var(--muted)] uppercase tracking-wider">
            Undelivered or Adverse Outcome Rate
          </p>
          <div className="flex items-baseline space-x-2 mt-1">
            <span
              className={`text-2xl font-extrabold ${
                bounceRatePercent !== null && bounceRatePercent > 2 ? 'text-[var(--danger)]' : 'text-[var(--ink)]'
              }`}
            >
              {bounceRatePercent === null ? '—' : `${bounceRatePercent}%`}
            </span>
            <span className="text-xs text-[var(--muted)]">recipient outcomes in the latest 20 logs</span>
          </div>
        </div>
      </div>

      {/* Provider Daily Quota Progress Bars */}
      <div className="bg-[var(--surface-solid)] border border-[var(--border)] rounded-lg p-5">
        <div className="flex justify-between items-center mb-4">
          <div>
            <h3 className="text-base font-bold text-[var(--ink)]">Daily Multi-Provider Quotas</h3>
            <p className="text-xs text-[var(--muted)]">
              Failover starts before a provider reaches 90% of the panel reference limit. Accepted and ambiguous submissions count against quota; usage persists across restarts and resets at UTC midnight.
            </p>
          </div>
          <span className="text-xs font-mono text-[var(--accent)] px-2 py-1 rounded bg-[var(--accent-soft)] border border-[var(--border)]">
            Failover order: Resend → Brevo → SendGrid
          </span>
        </div>

        <div className="space-y-4">
          {providers.map((p) => {
            const info = getProviderColor(p.provider);
            const percent = Math.min(100, Math.max(0, p.usage_percentage));
            const isCritical = percent >= 90 || p.is_throttled;

            return (
              <div
                key={p.account_id}
                className="bg-[var(--page-bg)] border border-[var(--border)] rounded-lg p-3.5 space-y-2"
              >
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center space-x-2">
                    <span className={`px-2 py-0.5 rounded text-[11px] font-bold border ${info.badge}`}>
                      {p.provider.toUpperCase()}
                    </span>
                    <span className="font-semibold text-[var(--ink)]">{info.name}</span>
                    <span className="text-[var(--muted)] font-mono text-[11px]">
                      ({p.name || p.account_id})
                    </span>
                  </div>

                  <div className="flex items-center space-x-3">
                    <span className="text-[var(--ink)] font-mono">
                      <strong>{p.daily_used}</strong> / {p.daily_limit} today
                    </span>
                    <span
                      className={`font-semibold ${
                        isCritical
                          ? 'text-[var(--danger)] font-bold'
                          : percent >= 70
                          ? 'text-[var(--warning)]'
                          : 'text-[var(--success)]'
                      }`}
                    >
                      {percent.toFixed(1)}%
                    </span>
                    {p.is_throttled && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)] font-bold uppercase">
                        Throttled
                      </span>
                    )}
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="w-full bg-[var(--surface-solid)] rounded-full h-2.5 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      isCritical
                        ? 'bg-[var(--danger)]'
                        : percent >= 70
                        ? 'bg-[var(--warning)]'
                        : 'bg-[var(--success)]'
                    }`}
                    style={{ width: `${percent}%` }}
                  />
                </div>

                <div className="flex justify-between items-center text-[11px] text-[var(--muted)]">
                  <span>Remaining today: {p.remaining_today} emails</span>
              <span>Panel reference limit: {info.tier}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="bg-[var(--surface-solid)] border border-[var(--border)] rounded-lg p-5">
        <div className="mb-4">
          <h3 className="text-base font-bold text-[var(--ink)]">Per-Product Daily Limits</h3>
          <p className="text-xs text-[var(--muted)]">
            Configured in Admincore&apos;s Infisical `EMAIL_PRODUCT_KEYS`; each limit is enforced across concurrent sends and resets at UTC midnight.
          </p>
        </div>
        {products.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">No product email keys or daily limits are configured.</p>
        ) : (
          <div className="space-y-4">
            {products.map((product) => {
              const percent = Math.min(100, Math.max(0, product.usage_percentage));
              const isCritical = percent >= 90 || product.is_throttled;
              return (
                <div key={product.product} className="bg-[var(--page-bg)] border border-[var(--border)] rounded-lg p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[var(--ink)]">{product.product}</span>
                    <span className="text-[var(--ink)] font-mono"><strong>{product.daily_used}</strong> / {product.daily_limit} recipients today</span>
                  </div>
                  <div className="w-full bg-[var(--surface-solid)] rounded-full h-2.5 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${isCritical ? 'bg-[var(--danger)]' : percent >= 70 ? 'bg-[var(--warning)]' : 'bg-[var(--success)]'}`}
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                  <div className="flex justify-between text-[11px] text-[var(--muted)]">
                    <span>Remaining today: {product.remaining_today} recipients</span>
                    <span className={isCritical ? 'text-[var(--danger)]' : 'text-[var(--muted)]'}>{percent.toFixed(1)}% used</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
