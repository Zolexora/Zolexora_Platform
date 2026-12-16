import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Receipt, IndianRupee, Download, CheckCircle, CreditCard, History, Plus, ListChecks, XCircle, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, fetchAllPages } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { RowActionsMenu } from '../../components/RowActionsMenu';
import { SearchableSelect } from '../../components/SearchableSelect';
import { useAuth } from '../auth/useAuth';
import type { Driver, Duty, Vendor } from '../../types';

interface PayableLineRow {
  id: string;
  description: string;
  amount: string | number;
  is_deduction: boolean;
}

interface PayableRow {
  id: string;
  vendor_id?: string | null;
  vendor_name?: string | null;
  driver_id?: string | null;
  driver_name?: string | null;
  duty_id?: string | null;
  duty_number?: string | null;
  reference_number: string;
  subtotal: string | number;
  deductions: string | number;
  grand_total: string | number;
  settled_amount?: string | number;
  currency: string;
  status: string;
  notes?: string | null;
  lines?: PayableLineRow[];
}

interface SettlementRow {
  id: string;
  payable_id: string;
  amount: string | number;
  settlement_date: string;
  payment_reference?: string | null;
  notes?: string | null;
}

export function PayablesPage() {
  const queryClient = useQueryClient();
  const { isCommander, hasPermission } = useAuth();
  const canCreatePayable = isCommander || hasPermission('finance', 'vendor_payments', 'create_payable');
  const canApprovePayable = isCommander || hasPermission('finance', 'vendor_payments', 'approve_payable');
  const canSettlePayable = isCommander || hasPermission('finance', 'vendor_payments', 'settle_payable');
  const [settleModalOpen, setSettleModalOpen] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [linesPayable, setLinesPayable] = useState<PayableRow | null>(null);
  const [cancelTarget, setCancelTarget] = useState<PayableRow | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [historyPayable, setHistoryPayable] = useState<PayableRow | null>(null);
  const [selectedPayableId, setSelectedPayableId] = useState<string | null>(null);
  const [maxSettleAmount, setMaxSettleAmount] = useState<number>(0);
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');

  // Create payable form state
  const [payeeType, setPayeeType] = useState<'vendor' | 'driver'>('vendor');
  const [payeeId, setPayeeId] = useState('');
  const [dutyId, setDutyId] = useState('');
  const [refNumber, setRefNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [lineDrafts, setLineDrafts] = useState<Array<{ description: string; amount: string; is_deduction: boolean }>>([
    { description: '', amount: '', is_deduction: false },
  ]);

  const { data: payables, isLoading } = useQuery({
    queryKey: ['payables'],
    queryFn: () => fetchAllPages<PayableRow>('/api/v1/payables', 200, 100),
  });

  const { data: vendors = [] } = useQuery({
    queryKey: ['vendors', 'payables-create'],
    queryFn: () => fetchAllPages<Vendor>('/api/v1/vendors', 200, 100),
    enabled: createModalOpen && payeeType === 'vendor',
  });
  const { data: drivers = [] } = useQuery({
    queryKey: ['drivers', 'payables-create'],
    queryFn: () => fetchAllPages<Driver>('/api/v1/drivers', 200, 100),
    enabled: createModalOpen && payeeType === 'driver',
  });
  const { data: duties = [] } = useQuery({
    queryKey: ['duties', 'payables-create'],
    queryFn: () => fetchAllPages<Duty>('/api/v1/duties', 200, 100),
    enabled: createModalOpen,
  });

  const { data: payableSettlements = [], isLoading: isHistoryLoading } = useQuery({
    queryKey: ['payable-settlements', historyPayable?.id],
    queryFn: () => apiClient<SettlementRow[]>(`/api/v1/payables/${historyPayable!.id}/settlements`),
    enabled: Boolean(historyPayable),
  });

  const createPayableMutation = useMutation({
    mutationFn: () =>
      apiClient('/api/v1/payables', {
        method: 'POST',
        body: JSON.stringify({
          ...(payeeType === 'vendor' ? { vendor_id: payeeId } : { driver_id: payeeId }),
          duty_id: dutyId || null,
          reference_number: refNumber.trim(),
          currency: 'INR',
          notes: notes.trim() || null,
          lines: lineDrafts.map((l) => ({
            description: l.description.trim(),
            amount: parseFloat(l.amount),
            is_deduction: l.is_deduction,
          })),
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['payables'] });
      queryClient.invalidateQueries({ queryKey: ['pl-summary'] });
      setCreateModalOpen(false);
      setPayeeId('');
      setDutyId('');
      setRefNumber('');
      setNotes('');
      setLineDrafts([{ description: '', amount: '', is_deduction: false }]);
      toast.success('Payable created.');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const approveMutation = useMutation({
    mutationFn: (id: string) => apiClient(`/api/v1/payables/${id}/approve`, { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['payables'] });
      queryClient.invalidateQueries({ queryKey: ['pl-summary'] });
      toast.success('Payable approved.');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const cancelMutation = useMutation({
    mutationFn: () =>
      apiClient(`/api/v1/payables/${cancelTarget!.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: cancelReason.trim() || null }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['payables'] });
      queryClient.invalidateQueries({ queryKey: ['pl-summary'] });
      setCancelTarget(null);
      setCancelReason('');
      toast.success('Payable cancelled.');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const pdfMutation = useMutation({
    mutationFn: (id: string) => apiClient<{ pdf_url: string }>(`/api/v1/payables/${id}/pdf`, { method: 'POST' }),
    onSuccess: (data) => {
      window.open(data.pdf_url, '_blank');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const settleMutation = useMutation({
    mutationFn: () => apiClient(`/api/v1/payables/${selectedPayableId}/settlements`, {
      method: 'POST',
      body: JSON.stringify({
        amount: parseFloat(amount),
        settlement_date: new Date().toISOString().split('T')[0],
        payment_reference: reference,
        notes: '',
      }),
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['payables'] });
      queryClient.invalidateQueries({ queryKey: ['payable-settlements'] });
      queryClient.invalidateQueries({ queryKey: ['settlement-history'] });
      queryClient.invalidateQueries({ queryKey: ['pl-summary'] });
      setSettleModalOpen(false);
      setAmount('');
      setReference('');
      toast.success('Settlement recorded successfully.');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const openSettleModal = (payable: PayableRow) => {
    const remaining = Math.max(0, Number(payable.grand_total || 0) - Number(payable.settled_amount || 0));
    setSelectedPayableId(payable.id);
    setMaxSettleAmount(Number(remaining.toFixed(2)));
    setAmount(remaining > 0 ? remaining.toFixed(2) : String(payable.grand_total || ''));
    setReference('');
    setSettleModalOpen(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">Vendor Payables & Settlements</h1>
          <p className="text-sm text-slate-400">Manage outgoing payments to DCOs and Fleet Vendors.</p>
        </div>
        {canCreatePayable && (
          <button
            type="button"
            onClick={() => setCreateModalOpen(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-500 transition"
          >
            <Plus className="h-4 w-4" />
            Create Payable
          </button>
        )}
      </div>

      {isLoading ? (
        <div className="flex justify-center p-12">
          <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-t-2 border-navy-500"></div>
        </div>
      ) : payables?.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-12 text-center">
          <div className="rounded-2xl bg-navy-800/40 p-4 text-silver-400 mb-4">
            <Receipt className="h-8 w-8" />
          </div>
          <h3 className="text-base font-semibold text-white">No payables found</h3>
          <p className="mt-1 text-sm text-slate-400">Vendor payables will appear here when generated.</p>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/50 overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr>
                <th className="p-4 font-medium">Ref #</th>
                <th className="p-4 font-medium">Payee</th>
                <th className="p-4 font-medium">Duty</th>
                <th className="p-4 font-medium">Status</th>
                <th className="p-4 font-medium text-right">Subtotal</th>
                <th className="p-4 font-medium text-right">Deductions</th>
                <th className="p-4 font-medium text-right">Net Payable</th>
                <th className="p-4 font-medium text-right">Settled</th>
                <th className="p-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {payables?.map(payable => (
                <tr key={payable.id} className="hover:bg-slate-800/30 transition">
                  <td className="p-4 text-white font-mono">{payable.reference_number || '-'}</td>
                  <td className="p-4 text-slate-200">{payable.vendor_name || payable.driver_name || '-'}</td>
                  <td className="p-4 text-slate-300 font-mono text-xs">{payable.duty_number || payable.duty_id?.split('-')[0] || '-'}</td>
                  <td className="p-4">
                    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                      payable.status === 'APPROVED' ? 'bg-blue-500/10 text-blue-400' :
                      payable.status === 'DRAFT' ? 'bg-slate-500/10 text-slate-400' :
                      payable.status === 'SETTLED' ? 'bg-emerald-500/10 text-emerald-300' :
                      payable.status === 'CANCELLED' ? 'bg-rose-500/10 text-rose-400' :
                      'bg-slate-500/10 text-slate-400'
                    }`}>
                      {payable.status}
                    </span>
                  </td>
                  <td className="p-4 text-slate-300 text-right"><IndianRupee className="inline h-3 w-3 text-slate-500"/> {payable.subtotal || 0}</td>
                  <td className="p-4 text-red-400 text-right"><IndianRupee className="inline h-3 w-3 text-slate-500"/> {payable.deductions || 0}</td>
                  <td className="p-4 text-white font-semibold text-right"><IndianRupee className="inline h-3 w-3 text-slate-500"/> {payable.grand_total || 0}</td>
                  <td className="p-4 text-slate-300 text-right"><IndianRupee className="inline h-3 w-3 text-slate-500"/> {payable.settled_amount ?? 0}</td>
                  <td className="p-4 text-right">
                    <RowActionsMenu
                      items={[
                        {
                          key: 'lines',
                          label: 'View Line Items',
                          icon: <ListChecks className="h-3.5 w-3.5" />,
                          onClick: () => setLinesPayable(payable),
                        },
                        {
                          key: 'approve',
                          label: 'Approve Payable',
                          icon: <CheckCircle className="h-3.5 w-3.5" />,
                          tone: 'emerald',
                          hidden: !canApprovePayable || payable.status !== 'DRAFT',
                          disabled: approveMutation.isPending,
                          onClick: () => approveMutation.mutate(payable.id),
                        },
                        {
                          key: 'settle',
                          label: 'Record Settlement Payment',
                          icon: <CreditCard className="h-3.5 w-3.5" />,
                          tone: 'cyan',
                          hidden: !canSettlePayable || payable.status !== 'APPROVED',
                          onClick: () => openSettleModal(payable),
                        },
                        {
                          key: 'history',
                          label: 'Settlement History',
                          icon: <History className="h-3.5 w-3.5" />,
                          onClick: () => setHistoryPayable(payable),
                        },
                        {
                          key: 'pdf',
                          label: 'Generate PDF',
                          icon: <Download className="h-3.5 w-3.5" />,
                          disabled: pdfMutation.isPending,
                          onClick: () => pdfMutation.mutate(payable.id),
                        },
                        {
                          key: 'cancel',
                          label: 'Cancel Payable',
                          icon: <XCircle className="h-3.5 w-3.5" />,
                          tone: 'rose',
                          hidden:
                            !canApprovePayable ||
                            (payable.status !== 'DRAFT' && payable.status !== 'APPROVED') ||
                            Number(payable.settled_amount || 0) > 0,
                          onClick: () => {
                            setCancelTarget(payable);
                            setCancelReason('');
                          },
                        },
                      ]}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <FormModal
        isOpen={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        size="compact"
        title="Create Manual Payable"
        subtitle="Create a DRAFT vendor or driver payable with earning/deduction lines."
        onSubmit={(e) => {
          e.preventDefault();
          createPayableMutation.mutate();
        }}
        footer={
          <>
            <button type="button" onClick={() => setCreateModalOpen(false)} className="rounded-xl border border-slate-800 px-4 py-2 text-sm text-slate-400 hover:bg-slate-800">Cancel</button>
            <button
              type="submit"
              disabled={!payeeId || !refNumber.trim() || lineDrafts.some((l) => !l.description.trim() || !(Number(l.amount) > 0)) || createPayableMutation.isPending}
              className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50"
            >
              {createPayableMutation.isPending ? 'Creating...' : 'Create Payable'}
            </button>
          </>
        }
      >
        <div className="flex gap-2">
          {(['vendor', 'driver'] as const).map((type) => (
            <button
              key={type}
              type="button"
              onClick={() => { setPayeeType(type); setPayeeId(''); }}
              className={`flex-1 rounded-xl border px-3 py-2 text-xs font-semibold capitalize ${
                payeeType === type ? 'border-navy-500 bg-navy-600/20 text-white' : 'border-slate-800 text-slate-400'
              }`}
            >
              {type}
            </button>
          ))}
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">{payeeType === 'vendor' ? 'Vendor' : 'Driver'} *</label>
          <SearchableSelect required value={payeeId} onChange={(e) => setPayeeId(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white">
            <option value="">Choose {payeeType}...</option>
            {payeeType === 'vendor'
              ? vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)
              : drivers.map((d) => <option key={d.id} value={d.id}>{d.full_name}</option>)}
          </SearchableSelect>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Reference # *</label>
            <input type="text" required value={refNumber} onChange={(e) => setRefNumber(e.target.value)} placeholder="PAY-MANUAL-001" className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Duty (Optional)</label>
            <SearchableSelect value={dutyId} onChange={(e) => setDutyId(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white">
              <option value="">-- Unlinked --</option>
              {duties.map((d) => <option key={d.id} value={d.id}>{d.duty_number}</option>)}
            </SearchableSelect>
          </div>
        </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-slate-400">Line Items *</label>
            <button
              type="button"
              onClick={() => setLineDrafts((prev) => [...prev, { description: '', amount: '', is_deduction: false }])}
              className="text-xs text-cyan-300 hover:text-cyan-200"
            >
              + Add Line
            </button>
          </div>
          {lineDrafts.map((line, idx) => (
            <div key={idx} className="grid grid-cols-[1fr_90px_auto_24px] gap-2 items-center">
              <input
                type="text"
                required
                placeholder="Description"
                value={line.description}
                onChange={(e) => setLineDrafts((prev) => prev.map((l, i) => i === idx ? { ...l, description: e.target.value } : l))}
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-2.5 py-2 text-xs text-white"
              />
              <input
                type="number"
                required
                min="0.01"
                step="0.01"
                placeholder="Amt"
                value={line.amount}
                onChange={(e) => setLineDrafts((prev) => prev.map((l, i) => i === idx ? { ...l, amount: e.target.value } : l))}
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-2.5 py-2 text-xs text-white"
              />
              <label className="inline-flex items-center gap-1 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={line.is_deduction}
                  onChange={(e) => setLineDrafts((prev) => prev.map((l, i) => i === idx ? { ...l, is_deduction: e.target.checked } : l))}
                />
                Deduct
              </label>
              {lineDrafts.length > 1 && (
                <button type="button" onClick={() => setLineDrafts((prev) => prev.filter((_, i) => i !== idx))} className="text-slate-400 hover:text-rose-400">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Notes</label>
          <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white" />
        </div>
      </FormModal>

      <FormModal
        isOpen={settleModalOpen}
        onClose={() => setSettleModalOpen(false)}
        size="compact"
        title="Record Settlement"
        subtitle="Record payout amount and bank settlement reference."
        onSubmit={(e) => {
          e.preventDefault();
          settleMutation.mutate();
        }}
        footer={
          <>
            <button type="button" onClick={() => setSettleModalOpen(false)} className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition">Cancel</button>
            <button type="submit" disabled={settleMutation.isPending || !amount} className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition">Save</button>
          </>
        }
      >
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Amount Paid</label>
          <input type="number" min="0.01" max={maxSettleAmount > 0 ? maxSettleAmount : undefined} step="0.01" required value={amount} onChange={e => setAmount(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none" />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Bank Reference</label>
          <input type="text" value={reference} onChange={e => setReference(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none" />
        </div>
      </FormModal>

      <FormModal
        isOpen={Boolean(linesPayable)}
        onClose={() => setLinesPayable(null)}
        size="compact"
        title={`Payable Line Items · ${linesPayable?.reference_number || ''}`}
        subtitle={linesPayable?.vendor_name || linesPayable?.driver_name || undefined}
        footer={
          <button type="button" onClick={() => setLinesPayable(null)} className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500">Close</button>
        }
      >
        {!linesPayable?.lines?.length ? (
          <p className="text-xs text-slate-400">No line items recorded on this payable.</p>
        ) : (
          <div className="space-y-2 text-xs">
            {linesPayable.lines.map((line) => (
              <div key={line.id} className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2">
                <span className="text-slate-200">{line.description}</span>
                <span className={line.is_deduction ? 'font-semibold text-rose-400' : 'font-semibold text-emerald-300'}>
                  {line.is_deduction ? '-' : ''}{linesPayable.currency} {line.amount}
                </span>
              </div>
            ))}
            <div className="border-t border-slate-800 pt-2 flex justify-between font-semibold text-white">
              <span>Net Payable</span>
              <span>{linesPayable.currency} {linesPayable.grand_total}</span>
            </div>
          </div>
        )}
      </FormModal>

      <FormModal
        isOpen={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        size="compact"
        title={`Cancel Payable · ${cancelTarget?.reference_number || ''}`}
        subtitle="Only unsettled DRAFT or APPROVED payables can be cancelled."
        onSubmit={(e) => {
          e.preventDefault();
          cancelMutation.mutate();
        }}
        footer={
          <>
            <button type="button" onClick={() => setCancelTarget(null)} className="rounded-xl border border-slate-800 px-4 py-2 text-sm text-slate-400 hover:bg-slate-800">Keep</button>
            <button type="submit" disabled={cancelMutation.isPending} className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500 disabled:opacity-50">
              {cancelMutation.isPending ? 'Cancelling...' : 'Cancel Payable'}
            </button>
          </>
        }
      >
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Cancellation Reason (Optional)</label>
          <textarea rows={2} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white" />
        </div>
      </FormModal>

      <FormModal
        isOpen={Boolean(historyPayable)}
        onClose={() => setHistoryPayable(null)}
        size="compact"
        title={`Settlements · ${historyPayable?.reference_number || ''}`}
        subtitle={historyPayable?.vendor_name || historyPayable?.driver_name || undefined}
        footer={
          <button type="button" onClick={() => setHistoryPayable(null)} className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500">Close</button>
        }
      >
        {isHistoryLoading ? (
          <p className="text-xs text-slate-400">Loading settlements...</p>
        ) : payableSettlements.length === 0 ? (
          <p className="text-xs text-slate-400">No settlement payouts recorded yet for this payable.</p>
        ) : (
          <div className="space-y-2">
            {payableSettlements.map((s) => (
              <div key={s.id} className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs">
                <div>
                  <div className="font-mono text-white">{s.payment_reference || s.id.slice(0, 8)}</div>
                  <div className="text-slate-400">{new Date(s.settlement_date).toLocaleDateString('en-IN')}</div>
                </div>
                <div className="font-semibold text-emerald-300">Rs {s.amount}</div>
              </div>
            ))}
          </div>
        )}
      </FormModal>
    </div>
  );
}
