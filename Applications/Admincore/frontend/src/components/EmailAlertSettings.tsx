'use client';

import { useEffect, useState } from 'react';
import { updateEmailAlertRules } from '@/lib/api';
import { EmailAlertRules, EmailProductHealth, ProviderQuotaMetric } from '@/lib/types';

interface EmailAlertSettingsProps {
  rules: EmailAlertRules;
  products: EmailProductHealth[];
  providers: ProviderQuotaMetric[];
  onSaved: (rules: EmailAlertRules) => void;
}

export default function EmailAlertSettings({ rules, products, providers, onSaved }: EmailAlertSettingsProps) {
  const [providerThreshold, setProviderThreshold] = useState(String(rules.provider_usage_threshold_percent));
  const [bounceThresholds, setBounceThresholds] = useState<Record<string, string>>(
    Object.fromEntries(Object.entries(rules.bounce_rate_thresholds).map(([slug, value]) => [slug, String(value)])),
  );
  const [newProduct, setNewProduct] = useState('');
  const [newBounceThreshold, setNewBounceThreshold] = useState('5');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setProviderThreshold(String(rules.provider_usage_threshold_percent));
    setBounceThresholds(Object.fromEntries(
      Object.entries(rules.bounce_rate_thresholds).map(([slug, value]) => [slug, String(value)]),
    ));
  }, [rules]);

  const providerLimit = Number(providerThreshold);
  const activeAlerts = [
    ...providers
      .filter((provider) => provider.usage_percentage >= providerLimit)
      .map((provider) => ({
        key: `provider-${provider.account_id}`,
        message: `${provider.name || provider.provider} is at ${provider.usage_percentage.toFixed(1)}% of its daily limit.`,
      })),
    ...products.flatMap((product) => {
      const threshold = Number(bounceThresholds[product.product]);
      return Number.isFinite(threshold) && product.bounce_rate_percent !== null && product.bounce_rate_percent >= threshold
        ? [{
            key: `product-${product.product}`,
            message: `${product.product} bounce rate is ${product.bounce_rate_percent.toFixed(1)}% (threshold ${threshold}%).`,
          }]
        : [];
    }),
  ];

  const addProductRule = () => {
    const slug = newProduct.trim();
    const threshold = Number(newBounceThreshold);
    if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(slug) || !Number.isFinite(threshold) || threshold <= 0 || threshold > 100) {
      setError('Enter a valid product slug and a bounce threshold from 0.1 to 100%.');
      return;
    }
    setBounceThresholds((current) => ({ ...current, [slug]: String(threshold) }));
    setNewProduct('');
    setError(null);
    setSaved(false);
  };

  const save = async () => {
    const usage = Number(providerThreshold);
    const thresholds = Object.fromEntries(Object.entries(bounceThresholds).map(([slug, value]) => [slug, Number(value)]));
    if (!Number.isFinite(usage) || usage <= 0 || usage > 100 ||
        Object.values(thresholds).some((value) => !Number.isFinite(value) || value <= 0 || value > 100)) {
      setError('All thresholds must be greater than 0% and at most 100%.');
      return;
    }
    setIsSaving(true);
    setError(null);
    setSaved(false);
    try {
      const updated = await updateEmailAlertRules({
        provider_usage_threshold_percent: usage,
        bounce_rate_thresholds: thresholds,
      });
      onSaved(updated);
      setSaved(true);
    } catch (e) {
      setError((e as Error).message || 'Could not save email alert rules.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section className="space-y-4 rounded-lg border border-[var(--border)] bg-[var(--surface-solid)] p-4">
      <div>
        <h2 className="font-bold text-[var(--ink)]">Email Alerts</h2>
        <p className="mt-1 text-xs text-[var(--muted)]">Thresholds are evaluated from current delivery outcomes and provider quota usage.</p>
      </div>

      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Active alerts</h3>
        {activeAlerts.length ? (
          <ul className="space-y-1">
            {activeAlerts.map((alert) => (
              <li key={alert.key} className="rounded border border-[var(--warning-border)] bg-[var(--warning-soft)] px-3 py-2 text-xs text-[var(--warning)]">
                {alert.message}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-[var(--muted)]">No email thresholds are currently crossed.</p>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <label className="flex items-center justify-between gap-3 text-xs text-[var(--ink)]">
          Provider daily usage alert
          <span className="flex items-center gap-2">
            <input
              aria-label="Provider usage alert threshold percent"
              type="number"
              min="1"
              max="100"
              step="1"
              value={providerThreshold}
              onChange={(event) => setProviderThreshold(event.target.value)}
              className="w-20 rounded border border-[var(--border)] bg-[var(--surface-soft)] px-2 py-1 text-right text-[var(--ink)]"
            />
            %
          </span>
        </label>

        <div className="space-y-2">
          <h3 className="text-xs font-semibold text-[var(--ink)]">Product bounce thresholds</h3>
          {Object.entries(bounceThresholds).sort(([a], [b]) => a.localeCompare(b)).map(([slug, value]) => (
            <div key={slug} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-xs text-[var(--muted)]">{slug}</span>
              <input
                aria-label={`${slug} bounce threshold percent`}
                type="number"
                min="0.1"
                max="100"
                step="0.1"
                value={value}
                onChange={(event) => setBounceThresholds((current) => ({ ...current, [slug]: event.target.value }))}
                className="w-20 rounded border border-[var(--border)] bg-[var(--surface-soft)] px-2 py-1 text-right text-xs text-[var(--ink)]"
              />
              <span className="text-xs text-[var(--muted)]">%</span>
              <button
                type="button"
                aria-label={`Remove ${slug} bounce threshold`}
                onClick={() => setBounceThresholds((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== slug)))}
                className="rounded px-2 py-1 text-xs text-[var(--muted)] hover:bg-[var(--surface-soft)] hover:text-[var(--ink)]"
              >
                Remove
              </button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <input
              aria-label="New product slug"
              value={newProduct}
              onChange={(event) => setNewProduct(event.target.value.toLowerCase())}
              maxLength={80}
              placeholder="product-slug"
              className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--surface-soft)] px-2 py-1 text-xs text-[var(--ink)]"
            />
            <input
              aria-label="New product bounce threshold percent"
              type="number"
              min="0.1"
              max="100"
              step="0.1"
              value={newBounceThreshold}
              onChange={(event) => setNewBounceThreshold(event.target.value)}
              className="w-20 rounded border border-[var(--border)] bg-[var(--surface-soft)] px-2 py-1 text-right text-xs text-[var(--ink)]"
            />
            <button type="button" onClick={addProductRule} className="rounded bg-[var(--surface-soft)] px-3 py-1 text-xs text-[var(--ink)] hover:bg-[var(--surface-soft)]">
              Add product
            </button>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-3 border-t border-[var(--border)] pt-3">
        <button type="button" onClick={save} disabled={isSaving} className="rounded bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-ink)] disabled:opacity-50">
          {isSaving ? 'Saving…' : 'Save alert rules'}
        </button>
        {saved && <span role="status" className="text-xs text-[var(--success)]">Alert rules saved.</span>}
        {error && <span role="alert" className="text-xs text-[var(--danger)]">{error}</span>}
      </div>
    </section>
  );
}
