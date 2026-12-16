import { useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CreditCard, IndianRupee, Plus, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, fetchAllPages } from '../../lib/api';
import { CsvImportProgressOverlay } from '../../components/CsvImportProgressOverlay';
import { FormModal } from '../../components/FormModal';
import { SearchableSelect } from '../../components/SearchableSelect';
import { useAuth } from '../auth/useAuth';

interface ReconcileResponse {
  status: string;
  message: string;
  matched_payments: number;
  unmatched_rows: number;
  errors: string[];
}

export function PaymentsPage() {
  const queryClient = useQueryClient();
  const { isCommander, hasPermission } = useAuth();
  const canRecordPayment = isCommander || hasPermission('finance', 'vendor_payments', 'record_payment');
  const canReconcileStatement = isCommander || hasPermission('finance', 'vendor_payments', 'reconcile_statement');
  const csvInputRef = useRef<HTMLInputElement>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [reconcileResult, setReconcileResult] = useState<ReconcileResponse | null>(null);

  // Simple form state
  const [invoiceId, setInvoiceId] = useState('');
  const [amount, setAmount] = useState('');
  const [paymentMethod] = useState('BANK_TRANSFER');
  const [refId, setRefId] = useState('');

  const { data: payments, isLoading } = useQuery({
    queryKey: ['payments'],
    queryFn: () => fetchAllPages<any>('/api/v1/payments', 200, 100)
  });

  const { data: invoices } = useQuery({
    queryKey: ['invoices'],
    queryFn: () => fetchAllPages<any>('/api/v1/invoices', 200, 100)
  });

  const allocatableInvoices = invoices?.filter(i => ['FINALIZED', 'PARTIALLY_PAID', 'OVERDUE'].includes(i.status) && Number(i.amount_due || 0) > 0) || [];

  const createMutation = useMutation({
    mutationFn: () => apiClient('/api/v1/payments', {
      method: 'POST',
      body: JSON.stringify({
        customer_id: allocatableInvoices.find((i) => i.id === invoiceId)?.customer_id ?? null,
        provider: "BANK",
        provider_transaction_id: refId,
        payment_method: paymentMethod,
        amount: parseFloat(amount),
        currency: "INR",
        payment_date: new Date().toISOString().split('T')[0],
        notes: "",
        allocations: invoiceId ? [{ invoice_id: invoiceId, amount_allocated: parseFloat(amount) }] : []
      })
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['payments'] });
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['receivables-ageing'] });
      queryClient.invalidateQueries({ queryKey: ['pl-summary'] });
      setModalOpen(false);
      setAmount('');
      setRefId('');
      setInvoiceId('');
      toast.success('Payment recorded successfully.');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const reconcileMutation = useMutation({
    mutationFn: (file: File) => {
      const formData = new FormData();
      formData.append('file', file);
      return apiClient<ReconcileResponse>('/api/v1/payments/reconcile-statement', {
        method: 'POST',
        body: formData,
      });
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['payments'] });
      setReconcileResult(res);
      toast.success(`Reconciled ${res.matched_payments} payment(s)`);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const handleReconcileFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    reconcileMutation.mutate(file);
    e.target.value = '';
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">Customer Payments</h1>
          <p className="text-sm text-slate-400">Record payments received, allocate to invoices, and reconcile bank CSV statements.</p>
        </div>
        <div className="flex gap-3">
          {canReconcileStatement && <input
            ref={csvInputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={handleReconcileFileChange}
            className="hidden"
          />}
          {canRecordPayment && <button
            onClick={() => setModalOpen(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-600 transition"
          >
            <Plus className="h-4 w-4" />
            Record Payment
          </button>}
          {canReconcileStatement && <button
            onClick={() => csvInputRef.current?.click()}
            disabled={reconcileMutation.isPending}
            title="Upload CSV with columns: date, amount, reference_number"
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 transition disabled:opacity-50"
          >
            <Upload className="h-4 w-4" />
            {reconcileMutation.isPending ? 'Reconciling...' : 'Reconcile CSV'}
          </button>}
        </div>
      </div>

      {reconcileResult && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 text-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-white">
              Bank Statement Reconciliation: {reconcileResult.matched_payments} matched, {reconcileResult.unmatched_rows} unmatched
            </span>
            <button onClick={() => setReconcileResult(null)} className="text-xs text-slate-400 hover:text-white">Dismiss</button>
          </div>
          {reconcileResult.errors.length > 0 && (
            <ul className="list-disc pl-5 text-xs text-amber-300 space-y-0.5">
              {reconcileResult.errors.map((err, i) => <li key={i}>{err}</li>)}
            </ul>
          )}
        </div>
      )}

      {isLoading ? (
        <div className="flex justify-center p-12">
          <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-t-2 border-navy-500"></div>
        </div>
      ) : payments?.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-12 text-center">
          <div className="rounded-2xl bg-navy-800/40 p-4 text-silver-400 mb-4">
            <CreditCard className="h-8 w-8" />
          </div>
          <h3 className="text-base font-semibold text-white">No payments recorded</h3>
          <p className="mt-1 text-sm text-slate-400">Record customer payments to see them here.</p>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/50 overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr>
                <th className="p-4 font-medium">Ref ID</th>
                <th className="p-4 font-medium">Date</th>
                <th className="p-4 font-medium">Method</th>
                <th className="p-4 font-medium text-right">Amount</th>
                <th className="p-4 font-medium text-right">Unallocated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {payments?.map(pay => (
                <tr key={pay.id} className="hover:bg-slate-800/30 transition">
                  <td className="p-4 text-white font-mono">{pay.provider_transaction_id || pay.id.substring(0,8)}</td>
                  <td className="p-4 text-slate-300">{pay.payment_date}</td>
                  <td className="p-4 text-slate-300">{pay.payment_method}</td>
                  <td className="p-4 text-white font-semibold text-right">
                    <IndianRupee className="inline h-3 w-3 text-slate-500"/> {pay.amount}
                  </td>
                  <td className="p-4 text-silver-500 font-semibold text-right">
                    <IndianRupee className="inline h-3 w-3 text-slate-500"/> {pay.unallocated_amount}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <FormModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        size="compact"
        title="Record Payment"
        subtitle="Log an incoming customer receipt and optionally allocate it to an invoice."
        onSubmit={(e) => {
          e.preventDefault();
          createMutation.mutate();
        }}
        footer={
          <>
            <button type="button" onClick={() => setModalOpen(false)} className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition">Cancel</button>
            <button type="submit" disabled={createMutation.isPending || !amount} className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition">Save</button>
          </>
        }
      >
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Amount</label>
          <input type="number" required min="0.01" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none" />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Reference / UTR</label>
          <input type="text" value={refId} onChange={e => setRefId(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none" />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Allocate to Invoice (Optional)</label>
          <SearchableSelect value={invoiceId} onChange={e => setInvoiceId(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none">
            <option value="">-- No Allocation --</option>
            {allocatableInvoices.map(inv => (
              <option key={inv.id} value={inv.id}>{inv.invoice_number} (Due: {inv.amount_due})</option>
            ))}
          </SearchableSelect>
        </div>
      </FormModal>
      <CsvImportProgressOverlay
        active={reconcileMutation.isPending}
        title="Reconciling Bank Statement CSV"
        subtitle="Matching transactions against open invoices"
        stages={[
          'Uploading bank statement CSV...',
          'Matching UTR and reference numbers...',
          'Updating payment allocations...',
        ]}
      />
    </div>
  );
}
