import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { FileText, IndianRupee, Download, XCircle, PlusCircle, MinusCircle, History, Clock } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, fetchAllPages } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { RowActionsMenu } from '../../components/RowActionsMenu';
import { useAuth } from '../auth/useAuth';

export function InvoicesPage() {
  const queryClient = useQueryClient();
  const { isCommander, hasPermission } = useAuth();
  const canFinalize = isCommander || hasPermission('finance', 'billing', 'finalize');
  const canCancel = isCommander || hasPermission('finance', 'billing', 'cancel');
  const canAdjust = isCommander || hasPermission('finance', 'billing', 'adjust');
  const [selectedInvoice, setSelectedInvoice] = useState<any | null>(null);
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  
  const [adjModalOpen, setAdjModalOpen] = useState(false);
  const [adjType, setAdjType] = useState<'CREDIT' | 'DEBIT'>('CREDIT');
  const [adjAmount, setAdjAmount] = useState('');
  const [adjReason, setAdjReason] = useState('');
  const [adjHistoryInvoice, setAdjHistoryInvoice] = useState<any | null>(null);

  const { data: invoices, isLoading } = useQuery({
    queryKey: ['invoices'],
    queryFn: () => fetchAllPages<any>('/api/v1/invoices', 200, 100)
  });

  const { data: adjustmentHistory = [], isLoading: isAdjHistoryLoading } = useQuery({
    queryKey: ['invoice-adjustments', adjHistoryInvoice?.id],
    queryFn: () => fetchAllPages<any>(`/api/v1/adjustments?invoice_id=${adjHistoryInvoice.id}`, 100, 100),
    enabled: Boolean(adjHistoryInvoice),
  });

  const markOverdueMutation = useMutation({
    mutationFn: () => apiClient<{ marked_overdue_count: number }>('/api/v1/invoices/mark-overdue', { method: 'POST' }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['receivables-ageing'] });
      queryClient.invalidateQueries({ queryKey: ['pl-summary'] });
      toast.success(
        res.marked_overdue_count > 0
          ? `Marked ${res.marked_overdue_count} invoice(s) as OVERDUE.`
          : 'No past-due open invoices found.'
      );
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const issueMutation = useMutation({
    mutationFn: (id: string) => apiClient(`/api/v1/invoices/${id}/finalize`, { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['billing'] });
      queryClient.invalidateQueries({ queryKey: ['receivables-ageing'] });
      queryClient.invalidateQueries({ queryKey: ['pl-summary'] });
      toast.success('Invoice finalized successfully.');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const pdfMutation = useMutation({
    mutationFn: (id: string) => apiClient<{pdf_url: string}>(`/api/v1/invoices/${id}/pdf`, { method: 'POST' }),
    onSuccess: (data) => {
      window.open(data.pdf_url, '_blank');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const cancelMutation = useMutation({
    mutationFn: () => apiClient(`/api/v1/invoices/${selectedInvoice?.id}/cancel?reason=${encodeURIComponent(cancelReason)}`, { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['billing'] });
      queryClient.invalidateQueries({ queryKey: ['receivables-ageing'] });
      queryClient.invalidateQueries({ queryKey: ['pl-summary'] });
      setCancelModalOpen(false);
      setCancelReason('');
      setSelectedInvoice(null);
      toast.success('Invoice cancelled successfully.');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const adjMutation = useMutation({
    mutationFn: () => apiClient('/api/v1/adjustments', {
      method: 'POST',
      body: JSON.stringify({
        customer_id: selectedInvoice?.customer_id,
        invoice_id: selectedInvoice?.id,
        note_type: adjType,
        note_date: new Date().toISOString().split('T')[0],
        reason: adjReason,
        lines: [{ description: adjReason, amount: parseFloat(adjAmount) }],
        tax_lines: [],
      })
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['invoice-adjustments'] });
      queryClient.invalidateQueries({ queryKey: ['receivables-ageing'] });
      queryClient.invalidateQueries({ queryKey: ['pl-summary'] });
      setAdjModalOpen(false);
      setAdjAmount('');
      setAdjReason('');
      setSelectedInvoice(null);
      toast.success('Adjustment note created and invoice balance updated.');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const openCancel = (invoice: any) => {
    setSelectedInvoice(invoice);
    setCancelReason('');
    setCancelModalOpen(true);
  };

  const openAdj = (invoice: any, type: 'CREDIT' | 'DEBIT') => {
    setSelectedInvoice(invoice);
    setAdjType(type);
    setAdjAmount('');
    setAdjReason('');
    setAdjModalOpen(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">Invoices</h1>
          <p className="text-sm text-slate-400">Manage customer billing and track outstanding revenue.</p>
        </div>
        {canFinalize && (
          <button
            type="button"
            disabled={markOverdueMutation.isPending}
            onClick={() => markOverdueMutation.mutate()}
            className="inline-flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/20 disabled:opacity-50 transition"
          >
            <Clock className="h-3.5 w-3.5" />
            {markOverdueMutation.isPending ? 'Checking...' : 'Mark Overdue'}
          </button>
        )}
      </div>

      {isLoading ? (
        <div className="flex justify-center p-12">
          <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-t-2 border-navy-500"></div>
        </div>
      ) : invoices?.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-12 text-center">
          <div className="rounded-2xl bg-navy-800/40 p-4 text-silver-400 mb-4">
            <FileText className="h-8 w-8" />
          </div>
          <h3 className="text-base font-semibold text-white">No invoices issued</h3>
          <p className="mt-1 text-sm text-slate-400 max-w-sm">
            Generate invoices from the Billing tab to see them here.
          </p>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/50 overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr>
                <th className="p-4 font-medium">Invoice #</th>
                <th className="p-4 font-medium">Date</th>
                <th className="p-4 font-medium">Due Date</th>
                <th className="p-4 font-medium">Status</th>
                <th className="p-4 font-medium text-right">Amount Due</th>
                <th className="p-4 font-medium text-right">Total</th>
                <th className="p-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {invoices?.map(invoice => (
                <tr key={invoice.id} className="hover:bg-slate-800/30 transition">
                  <td className="p-4 text-white font-mono font-medium">{invoice.invoice_number || 'DRAFT'}</td>
                  <td className="p-4 text-slate-300 font-medium">{invoice.invoice_date}</td>
                  <td className="p-4 text-slate-300 font-medium">{invoice.due_date}</td>
                  <td className="p-4">
                    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                      invoice.status === 'FINALIZED' ? 'bg-blue-500/10 text-blue-400' :
                      invoice.status === 'DRAFT' ? 'bg-slate-500/10 text-slate-400' :
                      invoice.status === 'OVERDUE' ? 'bg-amber-500/15 text-amber-300' :
                      invoice.status === 'PARTIALLY_PAID' ? 'bg-silver-900/30 text-silver-500' :
                      invoice.status === 'PAID' ? 'bg-silver-900/60 text-silver-300' :
                      'bg-red-500/10 text-red-400'
                    }`}>
                      {invoice.status}
                    </span>
                  </td>
                  <td className="p-4 text-silver-500 font-semibold text-right">
                    <IndianRupee className="inline h-3 w-3 text-slate-500"/> {invoice.amount_due || 0}
                  </td>
                  <td className="p-4 text-white font-semibold text-right">
                    <IndianRupee className="inline h-3 w-3 text-slate-500"/> {invoice.grand_total || 0}
                  </td>
                  <td className="p-4 text-right">
                    <RowActionsMenu
                      items={[
                        {
                          key: 'finalize',
                          label: 'Finalize Invoice',
                          icon: <FileText className="h-3.5 w-3.5" />,
                          tone: 'emerald',
                          hidden: !canFinalize || invoice.status !== 'DRAFT',
                          disabled: issueMutation.isPending,
                          onClick: () => issueMutation.mutate(invoice.id),
                        },
                        {
                          key: 'pdf',
                          label: 'Generate / View PDF',
                          icon: <Download className="h-3.5 w-3.5" />,
                          tone: 'cyan',
                          hidden: !['FINALIZED', 'PARTIALLY_PAID', 'PAID', 'OVERDUE'].includes(invoice.status),
                          disabled: pdfMutation.isPending,
                          onClick: () => pdfMutation.mutate(invoice.id),
                        },
                        {
                          key: 'credit',
                          label: 'Credit Note',
                          icon: <MinusCircle className="h-3.5 w-3.5" />,
                          hidden: !canAdjust || !['FINALIZED', 'PARTIALLY_PAID', 'PAID', 'OVERDUE'].includes(invoice.status),
                          onClick: () => openAdj(invoice, 'CREDIT'),
                        },
                        {
                          key: 'debit',
                          label: 'Debit Note',
                          icon: <PlusCircle className="h-3.5 w-3.5" />,
                          hidden: !canAdjust || !['FINALIZED', 'PARTIALLY_PAID', 'PAID', 'OVERDUE'].includes(invoice.status),
                          onClick: () => openAdj(invoice, 'DEBIT'),
                        },
                        {
                          key: 'adjustments',
                          label: 'Adjustment History',
                          icon: <History className="h-3.5 w-3.5" />,
                          hidden: ['DRAFT', 'CANCELLED', 'VOID'].includes(invoice.status),
                          onClick: () => setAdjHistoryInvoice(invoice),
                        },
                        {
                          key: 'cancel',
                          label: 'Cancel Invoice',
                          icon: <XCircle className="h-3.5 w-3.5" />,
                          tone: 'rose',
                          hidden:
                            !canCancel ||
                            !['DRAFT', 'FINALIZED', 'OVERDUE'].includes(invoice.status) ||
                            Number(invoice.amount_paid || 0) > 0,
                          onClick: () => openCancel(invoice),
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

      {/* Modals */}
      <FormModal
        isOpen={cancelModalOpen}
        onClose={() => setCancelModalOpen(false)}
        size="compact"
        title="Cancel Invoice"
        subtitle="Warning: This action changes the invoice lifecycle and creates an audit record. The snapshot will be unlocked."
        onSubmit={(e) => {
          e.preventDefault();
          cancelMutation.mutate();
        }}
        footer={
          <>
            <button
              type="button"
              onClick={() => setCancelModalOpen(false)}
              className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
            >
              Keep Invoice
            </button>
            <button
              type="submit"
              disabled={!cancelReason || cancelMutation.isPending}
              className="rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-50 transition"
            >
              {cancelMutation.isPending ? 'Cancelling...' : 'Cancel Invoice'}
            </button>
          </>
        }
      >
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Reason</label>
          <textarea
            value={cancelReason}
            onChange={e => setCancelReason(e.target.value)}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
            rows={3}
            required
          />
        </div>
      </FormModal>

      <FormModal
        isOpen={adjModalOpen}
        onClose={() => setAdjModalOpen(false)}
        size="compact"
        title={`Create ${adjType === 'CREDIT' ? 'Credit' : 'Debit'} Note`}
        onSubmit={(e) => {
          e.preventDefault();
          adjMutation.mutate();
        }}
        footer={
          <>
            <button
              type="button"
              onClick={() => setAdjModalOpen(false)}
              className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!adjAmount || !adjReason || adjMutation.isPending}
              className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition"
            >
              {adjMutation.isPending ? 'Saving...' : 'Create Note'}
            </button>
          </>
        }
      >
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Amount</label>
          <input
            type="number"
            min="0.01"
            step="0.01"
            value={adjAmount}
            onChange={e => setAdjAmount(e.target.value)}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
            required
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Reason / Notes</label>
          <textarea
            value={adjReason}
            onChange={e => setAdjReason(e.target.value)}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
            rows={2}
            required
          />
        </div>
      </FormModal>

      <FormModal
        isOpen={Boolean(adjHistoryInvoice)}
        onClose={() => setAdjHistoryInvoice(null)}
        size="compact"
        title={`Adjustment Notes · ${adjHistoryInvoice?.invoice_number || ''}`}
        subtitle="Credit and debit notes issued against this invoice."
        footer={
          <button type="button" onClick={() => setAdjHistoryInvoice(null)} className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500">Close</button>
        }
      >
        {isAdjHistoryLoading ? (
          <p className="text-xs text-slate-400">Loading adjustment notes...</p>
        ) : adjustmentHistory.length === 0 ? (
          <p className="text-xs text-slate-400">No credit or debit notes issued for this invoice.</p>
        ) : (
          <div className="space-y-2">
            {adjustmentHistory.map((note: any) => (
              <div key={note.id} className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-white">{note.note_number} · {note.note_type}</span>
                  <span className={note.note_type === 'CREDIT' ? 'font-semibold text-emerald-300' : 'font-semibold text-amber-300'}>
                    {note.note_type === 'CREDIT' ? '-' : '+'}{note.currency} {note.grand_total}
                  </span>
                </div>
                <div className="text-slate-400">{note.note_date} · {note.reason}</div>
              </div>
            ))}
          </div>
        )}
      </FormModal>
    </div>
  );
}
