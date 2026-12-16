import { useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CreditCard, IndianRupee, Link2, Plus, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, fetchAllPages } from '../../lib/api';
import { CsvImportProgressOverlay } from '../../components/CsvImportProgressOverlay';
import { FormModal } from '../../components/FormModal';
import { SearchableSelect } from '../../components/SearchableSelect';
import { useAuth } from '../auth/useAuth';
import type { Customer } from '../../types';

interface ReconcileResponse {
  status: string;
  message: string;
  matched_payments: number;
  unmatched_rows: number;
  errors: string[];
}

interface AllocationDraftRow {
  invoice_id: string;
  amount_allocated: string;
}

export function PaymentsPage() {
  const queryClient = useQueryClient();
  const { isCommander, hasPermission } = useAuth();
  const canRecordPayment = isCommander || hasPermission('finance', 'vendor_payments', 'record_payment');
  const canReconcileStatement = isCommander || hasPermission('finance', 'vendor_payments', 'reconcile_statement');
  const csvInputRef = useRef<HTMLInputElement>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [allocateTarget, setAllocateTarget] = useState<any | null>(null);
  const [reconcileResult, setReconcileResult] = useState<ReconcileResponse | null>(null);
  const [filterCustomerId, setFilterCustomerId] = useState('');

  // Form state
  const [customerId, setCustomerId] = useState('');
  const [amount, setAmount] = useState('');
  const [paymentMethod] = useState('BANK_TRANSFER');
  const [refId, setRefId] = useState('');
  const [allocRows, setAllocRows] = useState<AllocationDraftRow[]>([]);
  const [laterAllocRows, setLaterAllocRows] = useState<AllocationDraftRow[]>([{ invoice_id: '', amount_allocated: '' }]);

  const { data: payments, isLoading } = useQuery({
    queryKey: ['payments'],
    queryFn: () => fetchAllPages<any>('/api/v1/payments', 200, 100)
  });

  const { data: invoices } = useQuery({
    queryKey: ['invoices'],
    queryFn: () => fetchAllPages<any>('/api/v1/invoices', 200, 100)
  });

  const { data: customers = [] } = useQuery({
    queryKey: ['customers', 'payments'],
    queryFn: () => fetchAllPages<Customer>('/api/v1/crm/clients', 500),
  });

  const customerNameById = Object.fromEntries(customers.map((c) => [c.id, c.name]));

  const allocatableInvoices = invoices?.filter(i => ['FINALIZED', 'PARTIALLY_PAID', 'OVERDUE'].includes(i.status) && Number(i.amount_due || 0) > 0) || [];

  const targetCustomerId =
    customerId ||
    allocatableInvoices.find((i) => i.id === allocRows.find((r) => r.invoice_id)?.invoice_id)?.customer_id ||
    null;

  const createAllocatableInvoices = targetCustomerId
    ? allocatableInvoices.filter((i) => i.customer_id === targetCustomerId)
    : allocatableInvoices;

  const laterAllocatableInvoices = allocateTarget?.customer_id
    ? allocatableInvoices.filter((i) => i.customer_id === allocateTarget.customer_id)
    : allocatableInvoices;

  const cleanAllocations = (rows: AllocationDraftRow[]) =>
    rows
      .filter((r) => r.invoice_id && Number(r.amount_allocated) > 0)
      .map((r) => ({ invoice_id: r.invoice_id, amount_allocated: parseFloat(r.amount_allocated) }));

  const createMutation = useMutation({
    mutationFn: () => apiClient('/api/v1/payments', {
      method: 'POST',
      body: JSON.stringify({
        customer_id: targetCustomerId,
        provider: "BANK",
        provider_transaction_id: refId || null,
        payment_method: paymentMethod,
        amount: parseFloat(amount),
        currency: "INR",
        payment_date: new Date().toISOString().split('T')[0],
        notes: "",
        allocations: cleanAllocations(allocRows),
      })
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['payments'] });
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['receivables-ageing'] });
      queryClient.invalidateQueries({ queryKey: ['pl-summary'] });
      setModalOpen(false);
      setCustomerId('');
      setAmount('');
      setRefId('');
      setAllocRows([]);
      toast.success('Payment recorded successfully.');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const allocateMutation = useMutation({
    mutationFn: () =>
      apiClient(`/api/v1/payments/${allocateTarget.id}/allocate`, {
        method: 'POST',
        body: JSON.stringify({
          allocations: cleanAllocations(laterAllocRows),
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['payments'] });
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['receivables-ageing'] });
      queryClient.invalidateQueries({ queryKey: ['pl-summary'] });
      setAllocateTarget(null);
      setLaterAllocRows([{ invoice_id: '', amount_allocated: '' }]);
      toast.success('Unallocated payment balance applied to invoice(s).');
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

  const visiblePayments = (payments || []).filter((p) => !filterCustomerId || p.customer_id === filterCustomerId);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Customer Payments</h1>
          <p className="text-sm text-slate-400">Record payments received, split-allocate across invoices, and reconcile bank CSV statements.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Filter by customer"
            value={filterCustomerId}
            onChange={(e) => setFilterCustomerId(e.target.value)}
            className="h-10 rounded-xl border border-slate-700 bg-slate-900 px-3 text-xs text-slate-200 focus:border-navy-500 focus:outline-none"
          >
            <option value="">All customers</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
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
      ) : visiblePayments.length === 0 ? (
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
                <th className="p-4 font-medium">Customer</th>
                <th className="p-4 font-medium">Date</th>
                <th className="p-4 font-medium">Method</th>
                <th className="p-4 font-medium">Reconciled</th>
                <th className="p-4 font-medium text-right">Amount</th>
                <th className="p-4 font-medium text-right">Unallocated</th>
                <th className="p-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {visiblePayments.map(pay => (
                <tr key={pay.id} className="hover:bg-slate-800/30 transition">
                  <td className="p-4 text-white font-mono">{pay.provider_transaction_id || pay.id.substring(0, 8)}</td>
                  <td className="p-4 text-slate-200">{pay.customer_id ? customerNameById[pay.customer_id] || pay.customer_id.slice(0, 8) : '—'}</td>
                  <td className="p-4 text-slate-300">{new Date(pay.payment_date).toLocaleDateString('en-IN')}</td>
                  <td className="p-4 text-slate-300">{pay.payment_method || pay.provider}</td>
                  <td className="p-4">
                    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                      pay.reconciled_at ? 'bg-emerald-500/10 text-emerald-300' : 'bg-amber-500/10 text-amber-300'
                    }`}>
                      {pay.reconciled_at ? new Date(pay.reconciled_at).toLocaleDateString('en-IN') : 'Unreconciled'}
                    </span>
                  </td>
                  <td className="p-4 text-white font-semibold text-right">
                    <IndianRupee className="inline h-3 w-3 text-slate-500"/> {pay.amount}
                  </td>
                  <td className="p-4 text-silver-500 font-semibold text-right">
                    <IndianRupee className="inline h-3 w-3 text-slate-500"/> {pay.unallocated_amount}
                  </td>
                  <td className="p-4 text-right">
                    {canRecordPayment && Number(pay.unallocated_amount || 0) > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setAllocateTarget(pay);
                          setLaterAllocRows([{ invoice_id: '', amount_allocated: String(pay.unallocated_amount) }]);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
                      >
                        <Link2 className="h-3.5 w-3.5" /> Allocate
                      </button>
                    )}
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
        subtitle="Log an incoming customer receipt and optionally split-allocate across invoices."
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
          <label className="mb-1 block text-xs font-medium text-slate-400">Customer (Recommended for Advance Receipts)</label>
          <SearchableSelect value={customerId} onChange={e => { setCustomerId(e.target.value); setAllocRows([]); }} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none">
            <option value="">-- Auto-detect from invoice or select customer --</option>
            {customers.map(c => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </SearchableSelect>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Amount</label>
            <input type="number" required min="0.01" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Reference / UTR</label>
            <input type="text" value={refId} onChange={e => setRefId(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none" />
          </div>
        </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-slate-400">Invoice Allocations (Optional Split)</label>
            <button
              type="button"
              onClick={() => setAllocRows((prev) => [...prev, { invoice_id: '', amount_allocated: '' }])}
              className="text-xs font-medium text-cyan-300 hover:text-cyan-200"
            >
              + Add Invoice
            </button>
          </div>
          {allocRows.map((row, idx) => (
            <div key={idx} className="grid grid-cols-[1fr_105px_28px] gap-2 items-center">
              <SearchableSelect
                value={row.invoice_id}
                onChange={(e) => {
                  const inv = createAllocatableInvoices.find((i) => i.id === e.target.value);
                  setAllocRows((prev) => prev.map((r, i) => i === idx ? {
                    invoice_id: e.target.value,
                    amount_allocated: r.amount_allocated || (inv ? String(inv.amount_due) : ''),
                  } : r));
                }}
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-2.5 py-2 text-xs text-white focus:border-navy-500 focus:outline-none"
              >
                <option value="">Select invoice...</option>
                {createAllocatableInvoices.map(inv => (
                  <option key={inv.id} value={inv.id}>{inv.invoice_number} (Due: {inv.amount_due})</option>
                ))}
              </SearchableSelect>
              <input
                type="number"
                min="0.01"
                step="0.01"
                placeholder="Amt"
                value={row.amount_allocated}
                onChange={(e) => setAllocRows((prev) => prev.map((r, i) => i === idx ? { ...r, amount_allocated: e.target.value } : r))}
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-2.5 py-2 text-xs text-white focus:border-navy-500 focus:outline-none"
              />
              <button
                type="button"
                aria-label="Remove allocation row"
                onClick={() => setAllocRows((prev) => prev.filter((_, i) => i !== idx))}
                className="text-slate-400 hover:text-rose-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      </FormModal>

      <FormModal
        isOpen={Boolean(allocateTarget)}
        onClose={() => setAllocateTarget(null)}
        size="compact"
        title={`Allocate Unallocated Balance · ${allocateTarget?.provider_transaction_id || allocateTarget?.id?.slice(0, 8) || ''}`}
        subtitle={allocateTarget ? `Remaining unallocated balance: ₹${allocateTarget.unallocated_amount}` : undefined}
        onSubmit={(e) => {
          e.preventDefault();
          allocateMutation.mutate();
        }}
        footer={
          <>
            <button type="button" onClick={() => setAllocateTarget(null)} className="rounded-xl border border-slate-800 px-4 py-2 text-sm text-slate-400 hover:bg-slate-800">Cancel</button>
            <button
              type="submit"
              disabled={allocateMutation.isPending || cleanAllocations(laterAllocRows).length === 0}
              className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50"
            >
              {allocateMutation.isPending ? 'Allocating...' : 'Apply Allocations'}
            </button>
          </>
        }
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-slate-400">Invoices</label>
            <button
              type="button"
              onClick={() => setLaterAllocRows((prev) => [...prev, { invoice_id: '', amount_allocated: '' }])}
              className="text-xs font-medium text-cyan-300 hover:text-cyan-200"
            >
              + Split Another Invoice
            </button>
          </div>
          {laterAllocRows.map((row, idx) => (
            <div key={idx} className="grid grid-cols-[1fr_110px_28px] gap-2 items-center">
              <SearchableSelect
                value={row.invoice_id}
                onChange={(e) => {
                  const inv = laterAllocatableInvoices.find((i) => i.id === e.target.value);
                  setLaterAllocRows((prev) => prev.map((r, i) => i === idx ? {
                    invoice_id: e.target.value,
                    amount_allocated: r.amount_allocated || (inv ? String(Math.min(Number(inv.amount_due), Number(allocateTarget?.unallocated_amount || 0))) : ''),
                  } : r));
                }}
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-2.5 py-2 text-xs text-white"
              >
                <option value="">Select invoice...</option>
                {laterAllocatableInvoices.map(inv => (
                  <option key={inv.id} value={inv.id}>{inv.invoice_number} (Due: {inv.amount_due})</option>
                ))}
              </SearchableSelect>
              <input
                type="number"
                min="0.01"
                step="0.01"
                placeholder="Amount"
                value={row.amount_allocated}
                onChange={(e) => setLaterAllocRows((prev) => prev.map((r, i) => i === idx ? { ...r, amount_allocated: e.target.value } : r))}
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-2.5 py-2 text-xs text-white"
              />
              {laterAllocRows.length > 1 && (
                <button
                  type="button"
                  aria-label="Remove row"
                  onClick={() => setLaterAllocRows((prev) => prev.filter((_, i) => i !== idx))}
                  className="text-slate-400 hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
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
