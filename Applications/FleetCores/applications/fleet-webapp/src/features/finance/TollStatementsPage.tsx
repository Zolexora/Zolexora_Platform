import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, ExternalLink, FileText, RefreshCw, Download, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { CsvImportProgressOverlay } from '../../components/CsvImportProgressOverlay';
import { apiClient, fetchAllPages } from '../../lib/api';
import { useAuth } from '../auth/useAuth';

interface TollStatement {
  id: string;
  file_name: string;
  content_type: string;
  file_url: string;
  file_size_bytes: number;
  reconciliation_status: 'PENDING' | 'LINKED' | 'REVIEW_REQUIRED';
  uploaded_at: string;
}

interface TollReconcileResult {
  statement_id: string;
  reconciliation_status: string;
  total_rows: number;
  matched_rows: number;
  synced_rows: number;
  unmatched_rows: number;
  duplicate_rows: number;
  errors: string[];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function downloadTollStatementTemplate() {
  const csv = [
    'transaction_id,transaction_date,transaction_time,toll_plaza,vehicle_registration,tag_id,direction,amount,currency',
    'TXN-0001,2026-12-14,08:30:00,Example Toll Plaza,AB12CD3456,TAG-0001,Northbound,125.50,INR',
  ].join('\r\n');
  const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'toll_statement_template.csv';
  anchor.click();
  URL.revokeObjectURL(url);
}

export function TollStatementsPage() {
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const { isCommander, hasPermission } = useAuth();
  const canUpload = isCommander || hasPermission('finance', 'toll_statements', 'upload');
  const [reconcileSummary, setReconcileSummary] = useState<TollReconcileResult | null>(null);

  const { data: statements = [], isLoading, isError, error: loadError, refetch, isFetching } = useQuery({
    queryKey: ['toll-statements'],
    queryFn: () => fetchAllPages<TollStatement>('/api/v1/finance/toll-statements', 200, 100),
  });
  const missingPermission = typeof loadError === 'object' && loadError !== null && 'missingPermission' in loadError
    ? String(loadError.missingPermission || '')
    : '';

  const uploadMutation = useMutation({
    mutationFn: (file: File) => {
      const formData = new FormData();
      formData.append('file', file);
      return apiClient<TollStatement>('/api/v1/finance/toll-statements', {
        method: 'POST',
        body: formData,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['toll-statements'] });
      toast.success('Toll statement uploaded');
    },
    onError: (error: Error) => toast.error(`Upload failed: ${error.message}`),
  });

  const reconcileMutation = useMutation({
    mutationFn: (statementId: string) =>
      apiClient<TollReconcileResult>(`/api/v1/finance/toll-statements/${statementId}/reconcile`, {
        method: 'POST',
      }),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['toll-statements'] });
      setReconcileSummary(res);
      toast.success(`Reconciled: ${res.matched_rows}/${res.total_rows} matched (${res.reconciliation_status})`);
    },
    onError: (error: Error) => toast.error(`Reconciliation failed: ${error.message}`),
  });

  return (
    <>
    <main className="w-full space-y-5 p-4 md:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">Toll statements</h1>
          <p className="mt-1 text-sm text-slate-400">Statements stay unlinked until reconciliation is available.</p>
        </div>
      </header>

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/50 p-3">
        <p className="text-xs text-slate-400">PDF, CSV, PNG, or JPEG · up to 10 MB</p>
        <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={downloadTollStatementTemplate}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/40 hover:text-cyan-200"
        >
          <Download className="h-4 w-4" /> CSV template
        </button>
        {canUpload && (
          <>
          <input
            ref={fileInput}
            type="file"
            accept=".pdf,.csv,.png,.jpg,.jpeg,application/pdf,text/csv,image/png,image/jpeg"
            className="hidden"
            disabled={uploadMutation.isPending}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) uploadMutation.mutate(file);
              event.currentTarget.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            disabled={uploadMutation.isPending}
            className="inline-flex items-center gap-2 rounded-lg bg-cyan-700 px-3 py-2 text-xs font-semibold text-white hover:bg-cyan-600 disabled:opacity-50"
          >
            <FileUp className="h-4 w-4" /> {uploadMutation.isPending ? 'Uploading…' : 'Upload statement'}
          </button>
          </>
        )}
        <button
          type="button"
          onClick={() => refetch()}
          disabled={isFetching}
          aria-label="Refresh statements"
          className="rounded-lg border border-slate-700 p-2 text-slate-300 hover:border-slate-500 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
        </button>
        </div>
      </section>

      {reconcileSummary && (
        <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 text-xs space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-white">
              Reconciliation ({reconcileSummary.reconciliation_status}): {reconcileSummary.matched_rows}/{reconcileSummary.total_rows} matched · {reconcileSummary.synced_rows} newly synced · {reconcileSummary.duplicate_rows} duplicates · {reconcileSummary.unmatched_rows} unmatched
            </span>
            <button type="button" onClick={() => setReconcileSummary(null)} className="text-slate-400 hover:text-white">Dismiss</button>
          </div>
          {reconcileSummary.errors.length > 0 && (
            <ul className="list-disc pl-5 text-amber-300 space-y-0.5">
              {reconcileSummary.errors.map((err, i) => <li key={i}>{err}</li>)}
            </ul>
          )}
        </section>
      )}

      <section className="w-full overflow-hidden rounded-lg border border-slate-800 bg-slate-900/50">
        {isLoading ? (
          <p className="p-4 text-sm text-slate-400">Loading statements…</p>
        ) : isError ? (
          <div className="p-4">
            <p className="text-sm font-medium text-rose-300">Could not load toll statements</p>
            <p className="mt-1 break-words text-xs text-rose-200/80">
              {loadError instanceof Error ? loadError.message : 'Unknown request error'}
              {typeof loadError === 'object' && loadError !== null && 'status' in loadError
                ? ` (HTTP ${String(loadError.status)})`
                : ''}
            </p>
            {missingPermission && <p className="mt-1 text-xs text-slate-500">Required permission: {missingPermission}</p>}
          </div>
        ) : (
          <div className="w-full overflow-x-auto">
            <table className="w-full min-w-[680px] text-left">
              <thead className="border-b border-slate-800 bg-slate-900/70">
                <tr className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-3">Statement</th>
                  <th className="px-4 py-3">Uploaded</th>
                  <th className="px-4 py-3">Size</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">File</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {statements.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-12 text-center text-sm text-slate-500">No toll statements uploaded.</td>
                  </tr>
                ) : statements.map((statement) => (
                  <tr key={statement.id} className="text-sm text-slate-300">
                    <td className="px-4 py-3">
                      <span className="flex min-w-0 items-center gap-2">
                        <FileText className="h-4 w-4 shrink-0 text-cyan-300" />
                        <span className="truncate font-medium text-white">{statement.file_name}</span>
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-400">{new Date(statement.uploaded_at).toLocaleDateString()}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-400">{formatBytes(statement.file_size_bytes)}</td>
                    <td className="px-4 py-3">
                      <span className="rounded-full bg-amber-500/10 px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-amber-300">
                        {statement.reconciliation_status.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        {canUpload && statement.file_name.toLowerCase().endsWith('.csv') && (
                          <button
                            type="button"
                            disabled={reconcileMutation.isPending}
                            onClick={() => reconcileMutation.mutate(statement.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-emerald-300 hover:border-emerald-500/40 disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" /> Reconcile
                          </button>
                        )}
                        <a href={statement.file_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200">
                          Open <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
    <CsvImportProgressOverlay
      active={uploadMutation.isPending}
      title="Uploading toll statement"
      subtitle={uploadMutation.variables?.name}
      stages={[
        'Uploading statement file to secure storage...',
        'Saving statement details...',
        'Refreshing the statement list...',
      ]}
    />
    </>
  );
}
