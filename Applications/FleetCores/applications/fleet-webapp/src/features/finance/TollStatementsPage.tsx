import { useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, ExternalLink, FileText, Clock3, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../../lib/api';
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

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function TollStatementsPage() {
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const { isCommander, hasPermission } = useAuth();
  const canUpload = isCommander || hasPermission('finance', 'toll_statements', 'upload');

  const { data: statements = [], isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['toll-statements'],
    queryFn: () => apiClient<TollStatement[]>('/api/v1/finance/toll-statements'),
  });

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

  const pendingCount = statements.filter((statement) => statement.reconciliation_status === 'PENDING').length;

  return (
    <main className="space-y-6 p-4 md:p-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-400">Finance · Documents</p>
          <h1 className="mt-1 text-2xl font-bold text-white">Toll Statements</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-400">
            Store toll statements here. They remain unlinked until the toll reconciliation engine is added.
          </p>
        </div>
        <button
          type="button"
          onClick={() => refetch()}
          disabled={isFetching}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-300 hover:border-slate-500 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </header>

      <section className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <p className="text-xs uppercase tracking-wide text-slate-500">Statements stored</p>
          <p className="mt-2 text-2xl font-bold text-white">{statements.length}</p>
        </div>
        <div className="rounded-xl border border-amber-500/20 bg-amber-500/[0.06] p-4">
          <p className="text-xs uppercase tracking-wide text-amber-300/70">Awaiting reconciliation</p>
          <p className="mt-2 text-2xl font-bold text-amber-200">{pendingCount}</p>
        </div>
      </section>

      {canUpload && (
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-dashed border-cyan-500/30 bg-cyan-500/[0.04] p-5">
          <div>
            <h2 className="text-sm font-semibold text-white">Add a statement</h2>
            <p className="mt-1 text-xs text-slate-400">PDF, CSV, PNG, or JPEG · up to 10 MB</p>
          </div>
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
            className="inline-flex items-center gap-2 rounded-lg bg-cyan-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-cyan-600 disabled:opacity-50"
          >
            <FileUp className="h-4 w-4" /> {uploadMutation.isPending ? 'Uploading…' : 'Upload statement'}
          </button>
        </section>
      )}

      <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/50">
        <div className="border-b border-slate-800 px-4 py-3">
          <h2 className="text-sm font-semibold text-white">Statement library</h2>
        </div>
        {isLoading ? (
          <p className="p-6 text-sm text-slate-400">Loading statements…</p>
        ) : isError ? (
          <p className="p-6 text-sm text-rose-300">Could not load statements. Check your permission or refresh.</p>
        ) : statements.length === 0 ? (
          <div className="flex flex-col items-center py-12 text-center">
            <FileText className="h-8 w-8 text-slate-600" />
            <p className="mt-3 text-sm font-medium text-slate-300">No toll statements uploaded</p>
            <p className="mt-1 text-xs text-slate-500">Uploaded documents will appear here for later reconciliation.</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80">
            {statements.map((statement) => (
              <article key={statement.id} className="flex flex-wrap items-center justify-between gap-4 px-4 py-4">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="rounded-lg border border-slate-700 bg-slate-800 p-2.5 text-cyan-300"><FileText className="h-5 w-5" /></div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-white">{statement.file_name}</p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                      <span>{formatBytes(statement.file_size_bytes)}</span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1"><Clock3 className="h-3 w-3" />{new Date(statement.uploaded_at).toLocaleString()}</span>
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <span className="rounded-full border border-amber-500/20 bg-amber-500/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-amber-300">
                    {statement.reconciliation_status.replace(/_/g, ' ')}
                  </span>
                  <a href={statement.file_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200">
                    Open <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
