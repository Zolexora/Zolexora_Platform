import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { IndianRupee, TrendingUp, TrendingDown, Activity, AlertCircle } from 'lucide-react';
import { apiClient } from '../../lib/api';

interface PnLSummary {
  organisation_id: string;
  start_date?: string | null;
  end_date?: string | null;
  currency: string;
  total_revenue_gross: string | number;
  total_revenue_net: string | number;
  total_taxes_collected: string | number;
  total_vendor_driver_payables: string | number;
  total_operational_expenses: string | number;
  total_direct_costs: string | number;
  gross_profit: string | number;
  gross_margin_percentage: string | number;
}

export function PnLReportsPage() {
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const params = new URLSearchParams();
  if (startDate) params.set('start_date', startDate);
  if (endDate) params.set('end_date', endDate);
  const qs = params.toString();

  const { data: plSummary, isLoading } = useQuery({
    queryKey: ['pl-summary', startDate, endDate],
    queryFn: () => apiClient<PnLSummary>(`/api/v1/pl/summary${qs ? `?${qs}` : ''}`),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Profit & Loss Dashboard</h1>
          <p className="text-sm text-slate-400">Live operational financial summary from invoices, payables, and expenses.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <input
            type="date"
            aria-label="Start date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-white"
          />
          <span className="text-slate-500">to</span>
          <input
            type="date"
            aria-label="End date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-white"
          />
          {(startDate || endDate) && (
            <button
              type="button"
              onClick={() => { setStartDate(''); setEndDate(''); }}
              className="rounded-xl border border-slate-700 px-3 py-2 text-slate-300 hover:bg-slate-800"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {isLoading ? (
        <div className="flex justify-center p-12">
          <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-t-2 border-navy-500"></div>
        </div>
      ) : !plSummary ? (
        <div className="flex justify-center p-12 text-slate-400">Failed to load P&L summary.</div>
      ) : (
        <div className="grid gap-6">
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-6">
              <div className="flex items-center gap-2 text-sm font-medium text-silver-300 mb-2">
                <TrendingUp className="h-4 w-4" /> Billed Revenue (Net)
              </div>
              <div className="text-3xl font-bold text-white">
                <IndianRupee className="inline h-6 w-6 text-slate-500" /> {plSummary.total_revenue_net ?? 0}
              </div>
              <p className="text-xs text-slate-500 mt-2">
                Gross: {plSummary.total_revenue_gross ?? 0} · Taxes: {plSummary.total_taxes_collected ?? 0}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-6">
              <div className="flex items-center gap-2 text-sm font-medium text-rose-400 mb-2">
                <TrendingDown className="h-4 w-4" /> Vendor Costs
              </div>
              <div className="text-3xl font-bold text-white">
                <IndianRupee className="inline h-6 w-6 text-slate-500" /> {plSummary.total_vendor_driver_payables ?? 0}
              </div>
              <p className="text-xs text-slate-500 mt-2">From Approved &amp; Settled Payables</p>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-6">
              <div className="flex items-center gap-2 text-sm font-medium text-silver-500 mb-2">
                <Activity className="h-4 w-4" /> Operational Expenses
              </div>
              <div className="text-3xl font-bold text-white">
                <IndianRupee className="inline h-6 w-6 text-slate-500" /> {plSummary.total_operational_expenses ?? 0}
              </div>
              <p className="text-xs text-slate-500 mt-2">Fuel, Tolls, Maint. (Direct Costs: {plSummary.total_direct_costs ?? 0})</p>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-navy-900/20 p-6">
              <div className="flex items-center gap-2 text-sm font-medium text-silver-400 mb-2">
                <IndianRupee className="h-4 w-4" /> Gross Margin
              </div>
              <div className="text-3xl font-bold text-white">
                <IndianRupee className="inline h-6 w-6 text-navy-300" /> {plSummary.gross_profit ?? 0}
              </div>
              <p className="text-xs text-silver-300 mt-2">
                {plSummary.gross_margin_percentage ?? '0.00'}% Margin
              </p>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-6">
            <div className="flex items-center gap-2 text-slate-400 mb-4">
              <AlertCircle className="h-5 w-5" />
              <h3 className="font-semibold text-white">Financial Independence Note</h3>
            </div>
            <p className="text-sm text-slate-300 leading-relaxed">
              In accordance with the Zolexora Fleetcores financial architecture, <strong>Customer Price</strong> is completely decoupled from <strong>Vendor Cost</strong>.
              The revenue figures above are derived exclusively from the Customer-side deterministic Rate Cards evaluated at Duty completion,
              while the Vendor Costs are derived from the independent Provider-side Rate Cards (e.g. for DCOs or Fleet Owners).
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
