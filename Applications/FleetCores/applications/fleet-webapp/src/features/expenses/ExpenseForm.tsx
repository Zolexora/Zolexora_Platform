import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { SearchableSelect } from '../../components/SearchableSelect';

export function ExpenseForm({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  
  const [category, setCategory] = useState('FUEL');
  const [amount, setAmount] = useState(0);
  const [description, setDescription] = useState('');
  const [dutyId, setDutyId] = useState('');

  const mutation = useMutation({
    mutationFn: (data: any) => apiClient('/api/v1/expenses', { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['expenses'] });
      onClose();
    },
    onError: (err: any) => setError(err.message || 'Failed to log expense')
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    mutation.mutate({ 
      category, 
      amount, 
      description, 
      duty_id: dutyId || null,
      incurred_date: new Date().toISOString()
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

      <div>
        <label className="block text-xs font-medium text-slate-400 mb-1">Amount (₹)</label>
        <input type="number" required min="0.01" step="0.01" value={amount} onChange={e => setAmount(parseFloat(e.target.value))} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none" />
      </div>

      <div>
        <label className="block text-xs font-medium text-slate-400 mb-1">Description</label>
        <input type="text" required value={description} onChange={e => setDescription(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none" />
      </div>

      <div>
        <label className="block text-xs font-medium text-slate-400 mb-1">Duty ID (Optional)</label>
        <input type="text" placeholder="UUID of related duty" value={dutyId} onChange={e => setDutyId(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-sm text-white placeholder-slate-600 focus:border-navy-500 focus:outline-none" />
      </div>
    </FormModal>
  );
}
