import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Calendar, Lock, Unlock, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, fetchAllPages } from '../../lib/api';
import { useAuth } from '../auth/useAuth';
import { FormModal } from '../../components/FormModal';
import { RowActionsMenu } from '../../components/RowActionsMenu';

interface FinancialPeriodRow {
  id: string;
  period_name: string;
  start_date: string;
  end_date: string;
  status: 'OPEN' | 'CLOSED';
  opened_at?: string | null;
  closed_at?: string | null;
  created_at: string;
}

export function FinancialPeriodsPage() {
  const queryClient = useQueryClient();
  const { isCommander, hasPermission } = useAuth();
  const canManagePeriods = isCommander || hasPermission('reports', 'finance', 'export');
  const [modalOpen, setModalOpen] = useState(false);
  const [periodName, setPeriodName] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [formError, setFormError] = useState('');

  const { data: periods, isLoading } = useQuery({
    queryKey: ['financial-periods'],
    queryFn: () => fetchAllPages<FinancialPeriodRow>('/api/v1/pl/periods', 200, 100)
  });

  const createMutation = useMutation({
    mutationFn: () => apiClient<FinancialPeriodRow>('/api/v1/pl/periods', {
      method: 'POST',
      body: JSON.stringify({
        period_name: periodName.trim(),
        start_date: startDate,
        end_date: endDate,
      })
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['financial-periods'] });
      setModalOpen(false);
      setPeriodName('');
      setStartDate('');
      setEndDate('');
      setFormError('');
      toast.success('Financial period opened');
    },
    onError: (err: Error) => {
      setFormError(err.message || 'Failed to open financial period');
    },
  });

  const closeMutation = useMutation({
    mutationFn: (id: string) => apiClient(`/api/v1/pl/periods/${id}/close`, { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['financial-periods'] });
      queryClient.invalidateQueries({ queryKey: ['pl-summary'] });
      toast.success('Period closed. Financial entries within this period are now locked.');
    },
    onError: (err: Error) => {
      toast.error(err.message || 'Failed to close period');
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">Financial Periods</h1>
          <p className="text-sm text-slate-400">Manage financial reporting periods (Open/Close).</p>
        </div>
        {canManagePeriods && (
          <button
            onClick={() => {
              setFormError('');
              setModalOpen(true);
            }}
            className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-500 transition"
          >
            <Plus className="h-4 w-4" />
            Open New Period
          </button>
        )}
      </div>

      {isLoading ? (
        <div className="flex justify-center p-12">
          <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-t-2 border-navy-500"></div>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/50 overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-slate-400">
              <tr>
                <th className="p-4 font-medium">Period</th>
                <th className="p-4 font-medium">Date Range</th>
                <th className="p-4 font-medium">Status</th>
                <th className="p-4 font-medium">Opened At</th>
                <th className="p-4 font-medium">Closed At</th>
                <th className="p-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {periods?.map(p => (
                <tr key={p.id} className="hover:bg-slate-800/30 transition">
                  <td className="p-4 text-white font-medium flex items-center gap-2">
                    <Calendar className="h-4 w-4 text-slate-500" />
                    {p.period_name}
                  </td>
                  <td className="p-4 text-slate-300">
                    {new Date(p.start_date).toLocaleDateString()} – {new Date(p.end_date).toLocaleDateString()}
                  </td>
                  <td className="p-4">
                    {p.status === 'OPEN' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-silver-900/60 px-2 py-0.5 text-xs font-medium text-silver-300">
                        <Unlock className="h-3 w-3" /> OPEN
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-red-500/10 px-2 py-0.5 text-xs font-medium text-red-400">
                        <Lock className="h-3 w-3" /> CLOSED
                      </span>
                    )}
                  </td>
                  <td className="p-4 text-slate-400">{new Date(p.opened_at || p.created_at).toLocaleDateString()}</td>
                  <td className="p-4 text-slate-400">{p.closed_at ? new Date(p.closed_at).toLocaleDateString() : '-'}</td>
                  <td className="p-4 text-right">
                    <RowActionsMenu
                      items={[
                        {
                          key: 'close',
                          label: 'Close Period',
                          icon: <Lock className="h-3.5 w-3.5" />,
                          tone: 'rose',
                          hidden: !canManagePeriods || p.status !== 'OPEN',
                          disabled: closeMutation.isPending,
                          onClick: () => {
                            if (confirm(`Close financial period "${p.period_name}"? Entries dated in this period will be locked.`)) {
                              closeMutation.mutate(p.id);
                            }
                          },
                        },
                      ]}
                      fallback={<span className="text-xs text-slate-500">—</span>}
                    />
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
        title="Open Financial Period"
        subtitle="Specify the period name and inclusive start/end dates."
        error={formError}
        onSubmit={(e) => {
          e.preventDefault();
          setFormError('');
          if (endDate < startDate) {
            setFormError('End date cannot precede start date.');
            return;
          }
          createMutation.mutate();
        }}
        footer={
          <>
            <button type="button" onClick={() => setModalOpen(false)} className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition">Cancel</button>
            <button type="submit" disabled={createMutation.isPending || !periodName.trim() || !startDate || !endDate} className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition">
              {createMutation.isPending ? 'Opening...' : 'Open'}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">Period Name</label>
            <input
              type="text"
              required
              maxLength={64}
              placeholder="e.g. FY26-Dec or 2026-12"
              value={periodName}
              onChange={e => setPeriodName(e.target.value)}
              className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none"
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">Start Date</label>
              <input
                type="date"
                required
                value={startDate}
                onChange={e => setStartDate(e.target.value)}
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">End Date</label>
              <input
                type="date"
                required
                value={endDate}
                onChange={e => setEndDate(e.target.value)}
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
              />
            </div>
          </div>
        </div>
      </FormModal>
    </div>
  );
}
