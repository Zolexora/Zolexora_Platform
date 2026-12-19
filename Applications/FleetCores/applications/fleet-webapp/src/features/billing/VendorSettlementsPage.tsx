import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, IndianRupee, Plus, Download } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, fetchAllPages } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { PayablesPage } from './PayablesPage';
import type { Vendor } from '../../types';
import { SearchableSelect } from '../../components/SearchableSelect';
import { useAuth } from '../auth/useAuth';

interface SettlementStatementRow {
  id: string;
  statement_number: string;
  statement_date: string;
  gross_payable: string | number;
  total_deductions: string | number;
  total_advances: string | number;
  net_payable: string | number;
  currency: string;
  vendor_name?: string | null;
  period_start?: string | null;
  period_end?: string | null;
}

export function VendorSettlementsPage() {
  const queryClient = useQueryClient();
  const { isCommander, hasPermission } = useAuth();
  const canGenerateStatement = isCommander || hasPermission('finance', 'vendor_payments', 'generate_statement');
  const [modalOpen, setModalOpen] = useState(false);
  const [payeeId, setPayeeId] = useState('');
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');

  const { data: statements = [], isLoading } = useQuery({
    queryKey: ['settlement-statements'],
    queryFn: () => fetchAllPages<SettlementStatementRow>('/api/v1/payables/statements', 200, 100),
  });

  const { data: vendors = [] } = useQuery({
    queryKey: ['vendors'],
    queryFn: () => fetchAllPages<Vendor>('/api/v1/vendors', 200, 100),
    enabled: modalOpen,
  });

  const pdfMutation = useMutation({
    mutationFn: (statementId: string) =>
      apiClient<{ pdf_url: string }>(`/api/v1/payables/statements/${statementId}/pdf`, { method: 'POST' }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['settlement-statements'] });
      window.open(res.pdf_url, '_blank');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiClient<SettlementStatementRow>('/api/v1/payables/statements', {
        method: 'POST',
        body: JSON.stringify({
          vendor_id: payeeId,
          period_start: periodStart,
          period_end: periodEnd,
          statement_date: new Date().toISOString().split('T')[0],
        }),
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['settlement-statements'] });
      setModalOpen(false);
      setPayeeId('');
      toast.success(`Generated settlement statement ${res.statement_number}`);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-white">Vendor Settlement Statements</h1>
            <p className="text-sm text-slate-400">Consolidate approved and settled vendor payables into periodic statements.</p>
          </div>
          {canGenerateStatement && <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-500 transition self-start"
          >
            <Plus className="h-4 w-4" />
            Generate Statement
          </button>}
        </div>

        {isLoading ? (
          <div className="text-xs text-slate-400">Loading settlement statements...</div>
        ) : statements.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-8 text-center text-sm text-slate-400">
            <FileText className="mx-auto mb-2 h-7 w-7 text-slate-600" />
            No consolidated settlement statements generated yet.
          </div>
        ) : (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/50 overflow-hidden">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
                <tr>
                  <th className="p-4 font-medium">Statement #</th>
                  <th className="p-4 font-medium">Payee</th>
                  <th className="p-4 font-medium">Date</th>
                  <th className="p-4 font-medium text-right">Gross</th>
                  <th className="p-4 font-medium text-right">Deductions</th>
                  <th className="p-4 font-medium text-right">Net Payable</th>
                  <th className="p-4 font-medium text-right">PDF</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {statements.map((st) => (
                  <tr key={st.id} className="hover:bg-slate-800/30 transition">
                    <td className="p-4 font-mono text-white">{st.statement_number}</td>
                    <td className="p-4 text-slate-200">{st.vendor_name || '-'}</td>
                    <td className="p-4 text-slate-300">{new Date(st.statement_date).toLocaleDateString('en-IN')}</td>
                    <td className="p-4 text-right text-slate-300"><IndianRupee className="inline h-3 w-3 text-slate-500" /> {st.gross_payable}</td>
                    <td className="p-4 text-right text-rose-400"><IndianRupee className="inline h-3 w-3 text-slate-500" /> {st.total_deductions}</td>
                    <td className="p-4 text-right font-semibold text-white"><IndianRupee className="inline h-3 w-3 text-slate-500" /> {st.net_payable}</td>
                    <td className="p-4 text-right">
                      <button
                        type="button"
                        disabled={pdfMutation.isPending}
                        onClick={() => pdfMutation.mutate(st.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-cyan-500/40 hover:text-cyan-200 disabled:opacity-50"
                      >
                        <Download className="h-3.5 w-3.5" /> PDF
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <PayablesPage />

      <FormModal
        isOpen={canGenerateStatement && modalOpen}
        onClose={() => setModalOpen(false)}
        size="compact"
        title="Generate Settlement Statement"
        subtitle="Consolidate approved and settled payables for one vendor."
        onSubmit={(e) => {
          e.preventDefault();
          createMutation.mutate();
        }}
        footer={
          <>
            <button type="button" onClick={() => setModalOpen(false)} className="rounded-xl border border-slate-800 px-4 py-2 text-sm text-slate-400 hover:bg-slate-800">Cancel</button>
            <button type="submit" disabled={!payeeId || !periodStart || !periodEnd || createMutation.isPending} className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50">
              {createMutation.isPending ? 'Generating...' : 'Generate'}
            </button>
          </>
        }
      >
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-400">Select Vendor *</label>
          <SearchableSelect
            required
            value={payeeId}
            onChange={(e) => setPayeeId(e.target.value)}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white"
          >
            <option value="">Choose vendor...</option>
            {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </SearchableSelect>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Period From *</label>
            <input type="date" required value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Period To *</label>
            <input type="date" required value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white" />
          </div>
        </div>
      </FormModal>
    </div>
  );
}
