import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { SearchableSelect } from '../../components/SearchableSelect';

export function ExpenseForm({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  
  const [category, setCategory] = useState('FUEL');
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [expenseDate, setExpenseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dutyId, setDutyId] = useState('');

  const mutation = useMutation({
    mutationFn: (data: any) => apiClient('/api/v1/expenses', { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['expenses'] });
      queryClient.invalidateQueries({ queryKey: ['pl-summary'] });
      onClose();
    },
    onError: (err: any) => setError(err.message || 'Failed to log expense')
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError('Enter an expense amount greater than 0.');
      return;
    }
    mutation.mutate({
      category,
      amount: amount.trim(),
      notes: notes.trim() || null,
      duty_id: dutyId.trim() || null,
      expense_date: expenseDate,
    });
  };

  return (
    <FormModal
      onClose={onClose}
      size="compact"
      zIndexClass="z-[60]"
      title="Log Expense"
      subtitle="Record an operational expense against fleet or duty activity."
      error={error}
      onSubmit={handleSubmit}
      footer={
        <>
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition">Cancel</button>
          <button type="submit" disabled={mutation.isPending} className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition">
            {mutation.isPending ? 'Saving...' : 'Save Expense'}
          </button>
        </>
      }
    >
      <div>
        <label className="block text-xs font-medium text-slate-400 mb-1">Category</label>
        <SearchableSelect value={category} onChange={e => setCategory(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none">
          <option value="FUEL">Fuel</option>
          <option value="TOLL">Toll</option>
          <option value="PARKING">Parking</option>
          <option value="MAINTENANCE">Maintenance</option>
          <option value="DRIVER_ALLOWANCE">Driver Allowance (Batta)</option>
          <option value="OTHER">Other</option>
        </SearchableSelect>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">Amount (₹)</label>
          <input type="number" required min="0.01" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none" />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">Expense Date</label>
          <input type="date" required value={expenseDate} onChange={e => setExpenseDate(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none" />
        </div>
      </div>

      <div>
        <label className="block text-xs font-medium text-slate-400 mb-1">Description / Notes</label>
        <input type="text" required value={notes} onChange={e => setNotes(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none" />
      </div>

      <div>
        <label className="block text-xs font-medium text-slate-400 mb-1">Duty ID (Optional)</label>
        <input type="text" placeholder="UUID of related duty" value={dutyId} onChange={e => setDutyId(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none" />
      </div>
    </FormModal>
  );
}
