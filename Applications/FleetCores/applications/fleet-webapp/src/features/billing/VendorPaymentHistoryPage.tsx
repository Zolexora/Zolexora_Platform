import { useQuery } from '@tanstack/react-query';
import { CreditCard, IndianRupee } from 'lucide-react';
import { fetchAllPages } from '../../lib/api';

interface SettlementHistoryItem {
  id: string;
  payable_id: string;
  payable_reference: string;
  payee_name?: string | null;
  amount: string | number;
  settlement_date: string;
  payment_reference?: string | null;
  notes?: string | null;
  currency: string;
}

export function VendorPaymentHistoryPage() {
  const { data: settlements = [], isLoading } = useQuery({
    queryKey: ['settlement-history'],
    queryFn: () => fetchAllPages<SettlementHistoryItem>('/api/v1/payables/settlements/history', 500),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Vendor Payment History</h1>
        <p className="text-sm text-slate-400">Ledger of completed payout settlements to vendors and drivers.</p>
      </div>

      {isLoading ? (
        <div className="flex justify-center p-12">
          <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-t-2 border-navy-500"></div>
        </div>
      ) : settlements.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-12 text-center">
          <div className="rounded-2xl bg-navy-800/40 p-4 text-silver-400 mb-4">
            <CreditCard className="h-8 w-8" />
          </div>
          <h3 className="text-base font-semibold text-white">No vendor payouts recorded</h3>
          <p className="mt-1 text-sm text-slate-400">Record settlement payouts on approved payables to see them here.</p>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/50 overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr>
                <th className="p-4 font-medium">Settlement Date</th>
                <th className="p-4 font-medium">Payable Ref</th>
                <th className="p-4 font-medium">Payee</th>
                <th className="p-4 font-medium">Bank Ref / UTR</th>
                <th className="p-4 font-medium">Notes</th>
                <th className="p-4 font-medium text-right">Amount Paid</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {settlements.map((s) => (
                <tr key={s.id} className="hover:bg-slate-800/30 transition">
                  <td className="p-4 text-slate-300">{new Date(s.settlement_date).toLocaleDateString('en-IN')}</td>
                  <td className="p-4 font-mono text-white">{s.payable_reference}</td>
                  <td className="p-4 text-slate-200">{s.payee_name || '-'}</td>
                  <td className="p-4 font-mono text-slate-300">{s.payment_reference || '-'}</td>
                  <td className="p-4 text-slate-400">{s.notes || '-'}</td>
                  <td className="p-4 text-right font-semibold text-emerald-300">
                    <IndianRupee className="inline h-3 w-3 text-slate-500" /> {s.amount}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
