'use client';

import React, { useState } from 'react';
import { AccountDiagnosticAlert } from '@/lib/types';

interface DiagnosticBannerProps {
  alerts: AccountDiagnosticAlert[];
  overallThresholdAlert?: boolean;
}

export default function DiagnosticBanner({
  alerts,
  overallThresholdAlert = false,
}: DiagnosticBannerProps) {
  const [dismissed, setDismissed] = useState<Record<string, boolean>>({});

  const alertKey = (alert: AccountDiagnosticAlert) =>
    `${alert.event}-${alert.connection_id}-${alert.expected_secret}`;
  const activeAlerts = alerts.filter((alert) => !dismissed[alertKey(alert)]);

  if (activeAlerts.length === 0 && !overallThresholdAlert) {
    return null;
  }

  const dismiss = (key: string) => {
    setDismissed((prev) => ({ ...prev, [key]: true }));
  };

  return (
    <div className="space-y-2 mb-6">
      {/* 90% Database Storage Threshold Alert */}
      {overallThresholdAlert && !dismissed['db-threshold'] && (
        <div className="flex items-center justify-between p-3 sm:p-4 rounded-lg bg-[var(--danger-soft)] border border-[var(--danger-border)] text-[var(--danger)] text-sm shadow-sm">
          <div className="flex items-start sm:items-center space-x-3">
            <span className="text-xl sm:text-2xl">🚨</span>
            <div>
              <span className="font-semibold text-[var(--danger)]">
                Critical Reference Capacity Threshold Reached (≥90%):
              </span>{' '}
              One or more databases reached 90% of the displayed reference limit. Review the actual provider plan and retention policy with its owner.
            </div>
          </div>
          <button
            onClick={() => dismiss('db-threshold')}
            className="ml-3 text-[var(--danger)] hover:opacity-80 text-xs px-2 py-1 rounded bg-[var(--danger-soft)] hover:bg-[var(--danger-border)] transition-colors"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Account Missing Credential / Degraded Diagnostics */}
      {activeAlerts.map((alert) => {
        const key = alertKey(alert);
        const isCritical = alert.severity === 'CRITICAL';
        return (
          <div
            key={key}
            className={`flex items-center justify-between p-3 sm:p-4 rounded-lg text-sm border shadow-sm ${
              isCritical
                ? 'bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)]'
                : 'bg-[var(--warning-soft)] border-[var(--warning-border)] text-[var(--warning)]'
            }`}
          >
            <div className="flex items-start sm:items-center space-x-3">
              <span className="text-xl">{isCritical ? '⚠️' : '⚡'}</span>
              <div>
                <span className="font-bold uppercase tracking-wider text-xs px-2 py-0.5 rounded bg-[var(--surface-soft)] mr-2 border border-[var(--border)]">
                  {alert.event}
                </span>
                <span className="font-semibold">
                  Connection: {alert.connection_alias} ({alert.provider})
                </span>
                <p className="mt-0.5 text-xs text-[var(--ink)]">
                  {alert.message} — Expected Secret:{' '}
                  <code className="text-[var(--warning)] font-mono bg-[var(--surface-soft)] px-1 py-0.5 rounded">
                    {alert.expected_secret}
                  </code>{' '}
                  at Infisical path{' '}
                  <code className="text-[var(--ink)] font-mono bg-[var(--surface-soft)] px-1 py-0.5 rounded">
                    {alert.infisical_path}
                  </code>
                </p>
              </div>
            </div>
            <button
              onClick={() => dismiss(key)}
              className="ml-3 text-xs px-2 py-1 rounded bg-[var(--surface-soft)] hover:bg-[var(--border)] text-[var(--ink)] transition-colors"
            >
              Dismiss
            </button>
          </div>
        );
      })}
    </div>
  );
}
