import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ReceiptText } from 'lucide-react';
import { apiClient } from '../lib/api';

interface TripTollEntry {
  toll_name: string;
  amount: string | number;
  crossed_at?: string | null;
  receipt_url?: string | null;
  notes?: string | null;
}

interface FastagPlazaComparison {
  plaza_name: string;
  driver_amount: string | number;
  fastag_amount: string | number;
  variance: string | number;
  matched: boolean;
}

interface FastagReconciliationResponse {
  trip_id: string;
  trip_number: string;
  driver_manual_toll: string | number;
  fastag_synced_toll: string | number;
  variance: string | number;
  duplicate_count: number;
  driver_tolls: TripTollEntry[];
  plaza_comparisons: FastagPlazaComparison[];
}

interface TripTollReconciliationCardProps {
  tripId: string;
}

function fmtInr(value: string | number): string {
  const num = Number(value);
  return Number.isFinite(num) ? `₹${num.toFixed(2)}` : '₹0.00';
}

function plazaStatus(row: FastagPlazaComparison): { label: string; cls: string } {
  const driver = Number(row.driver_amount);
  const fastag = Number(row.fastag_amount);
  if (row.matched) {
    return { label: 'Matched', cls: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30' };
  }
  if (driver > 0 && fastag === 0) {
    return { label: 'Driver only', cls: 'bg-amber-500/10 text-amber-300 border-amber-500/30' };
  }
  if (driver === 0 && fastag > 0) {
    return { label: 'FASTag only', cls: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/30' };
  }
  return { label: 'Mismatch', cls: 'bg-rose-500/10 text-rose-300 border-rose-500/30' };
}

/**
 * Displays per-plaza driver toll entries compared against synced FASTag deductions for a trip.
 */
export function TripTollReconciliationCard({ tripId }: TripTollReconciliationCardProps) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['fastag-reconciliation', tripId],
    queryFn: () =>
      apiClient<FastagReconciliationResponse>(`/api/v1/integrations/fastag/trips/${tripId}/reconciliation`),
    enabled: Boolean(tripId),
    retry: false,
  });

  if (isLoading || isError || !data) return null;

  const totalDriver = Number(data.driver_manual_toll);
  const totalFastag = Number(data.fastag_synced_toll);
  const totalVariance = Number(data.variance);
  const hasAnyData =
    data.plaza_comparisons.length > 0 ||
    data.driver_tolls.length > 0 ||
    totalDriver > 0 ||
    totalFastag > 0;

  if (!hasAnyData) return null;

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ReceiptText className="h-4 w-4 text-cyan-300" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Toll &amp; FASTag Reconciliation
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {data.duplicate_count > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-medium text-amber-300">
              <AlertTriangle className="h-3 w-3" />
              {data.duplicate_count} duplicate{data.duplicate_count === 1 ? '' : 's'}
            </span>
          )}
          {totalVariance === 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-300">
              <CheckCircle2 className="h-3 w-3" />
              Balanced
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 font-mono font-medium text-rose-300">
              Variance: {totalVariance > 0 ? '+' : ''}{fmtInr(totalVariance)}
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 text-xs">
        <div className="rounded-lg border border-slate-800/80 bg-slate-900/50 p-2.5">
          <div className="text-[11px] text-slate-500">Driver Total</div>
          <div className="font-mono font-semibold text-white">{fmtInr(totalDriver)}</div>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-900/50 p-2.5">
          <div className="text-[11px] text-slate-500">FASTag Synced</div>
          <div className="font-mono font-semibold text-cyan-300">{fmtInr(totalFastag)}</div>
        </div>
        <div className="rounded-lg border border-slate-800/80 bg-slate-900/50 p-2.5">
          <div className="text-[11px] text-slate-500">Variance</div>
          <div className={`font-mono font-semibold ${totalVariance === 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
            {totalVariance > 0 ? '+' : ''}{fmtInr(totalVariance)}
          </div>
        </div>
      </div>

      {data.plaza_comparisons.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-slate-800/80">
          <table className="w-full min-w-[440px] text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/70 text-[10px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2">Plaza</th>
                <th className="px-3 py-2 text-right">Driver</th>
                <th className="px-3 py-2 text-right">FASTag</th>
                <th className="px-3 py-2 text-right">Variance</th>
                <th className="px-3 py-2 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {data.plaza_comparisons.map((row) => {
                const status = plazaStatus(row);
                const variance = Number(row.variance);
                return (
                  <tr key={row.plaza_name} className="text-slate-300">
                    <td className="px-3 py-2 font-medium text-white">{row.plaza_name}</td>
                    <td className="px-3 py-2 text-right font-mono">{fmtInr(row.driver_amount)}</td>
                    <td className="px-3 py-2 text-right font-mono text-cyan-300">{fmtInr(row.fastag_amount)}</td>
                    <td className={`px-3 py-2 text-right font-mono ${variance === 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                      {variance > 0 ? '+' : ''}{fmtInr(variance)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${status.cls}`}>
                        {status.label}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
