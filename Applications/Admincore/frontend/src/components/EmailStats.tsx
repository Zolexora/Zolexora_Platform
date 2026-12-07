'use client';

import { EmailDeliveryHealthResponse } from '@/lib/types';

function percent(value: number | null): string {
  return value === null ? '—' : `${value.toFixed(1)}%`;
}

export default function EmailStats({ data }: { data: EmailDeliveryHealthResponse }) {
  return (
    <section className="space-y-3 rounded-lg border border-[var(--border)] bg-[var(--surface-solid)] p-4">
      <div>
        <h2 className="font-bold text-[var(--ink)]">Delivery Health by Product</h2>
        <p className="mt-1 text-xs text-[var(--muted)]">
          Aggregated from {data.retained_log_count.toLocaleString()} {data.source === 'mongodb_mirror' ? 'MongoDB mirror logs' : 'locally retained logs'}. Delivery and bounce rates use provider-reported recipient outcomes; open and click rates use messages with at least one delivered recipient.
        </p>
        {data.mirror_pending_count > 0 && (
          <p className="mt-1 text-xs text-[var(--warning)]">
            {data.mirror_pending_count.toLocaleString()} log or webhook updates are waiting to sync to MongoDB; mirrored history may be incomplete.
          </p>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[850px] text-left text-xs">
          <thead className="text-[var(--muted)]">
            <tr>
              <th className="py-2 pr-3">Product</th>
              <th className="px-2">Sent</th>
              <th className="px-2">Failed</th>
              <th className="px-2">Unknown</th>
              <th className="px-2">Delivered recipients</th>
              <th className="px-2">Delivery rate</th>
              <th className="px-2">Bounce rate</th>
              <th className="px-2">Open rate</th>
              <th className="px-2">Click rate</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)] text-[var(--ink)]">
            {data.products.map((item) => (
              <tr key={item.product}>
                <td className="py-2 pr-3 font-medium text-[var(--ink)]">{item.product}</td>
                <td className="px-2">{item.messages_sent}</td>
                <td className="px-2">{item.messages_failed}</td>
                <td className="px-2">{item.messages_unknown}</td>
                <td className="px-2">{item.delivered_recipients.toLocaleString()}</td>
                <td className="px-2">{percent(item.delivery_rate_percent)}</td>
                <td className="px-2">{percent(item.bounce_rate_percent)}</td>
                <td className="px-2">{percent(item.open_rate_percent)}</td>
                <td className="px-2">{percent(item.click_rate_percent)}</td>
              </tr>
            ))}
            {data.products.length === 0 && (
              <tr><td colSpan={9} className="py-5 text-center text-[var(--muted)]">No retained email logs yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
