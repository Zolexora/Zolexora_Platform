import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient, fetchAllPages } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { SearchableSelect } from '../../components/SearchableSelect';
import type { Driver, Duty, Vehicle } from '../../types';

export function ExpenseForm({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState('');

  const [category, setCategory] = useState('FUEL');
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [expenseDate, setExpenseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dutyId, setDutyId] = useState('');
  const [vehicleId, setVehicleId] = useState('');
  const [driverId, setDriverId] = useState('');
  const [attachmentUrl, setAttachmentUrl] = useState('');

  const { data: duties = [] } = useQuery({
    queryKey: ['duties', 'expense-form'],
    queryFn: () => fetchAllPages<Duty>('/api/v1/duties', 200, 100),
  });
  const { data: vehicles = [] } = useQuery({
    queryKey: ['vehicles', 'expense-form'],
    queryFn: () => apiClient<Vehicle[]>('/api/v1/vehicles?limit=500'),
  });
  const { data: drivers = [] } = useQuery({
    queryKey: ['drivers', 'expense-form'],
    queryFn: () => fetchAllPages<Driver>('/api/v1/drivers', 200, 100),
  });

  const receiptUploadMutation = useMutation({
    mutationFn: (file: File) => {
      const formData = new FormData();
      formData.append('file', file);
      return apiClient<{ url: string }>('/api/v1/expenses/receipts/upload', {
        method: 'POST',
        body: formData,
      });
    },
    onSuccess: (res) => setAttachmentUrl(res.url),
    onError: (err: Error) => setError(err.message || 'Failed to upload receipt'),
  });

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
      duty_id: dutyId || null,
      vehicle_id: vehicleId || null,
      driver_id: driverId || null,
      attachment_url: attachmentUrl || null,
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
          <button type="submit" disabled={mutation.isPending || receiptUploadMutation.isPending} className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-500 disabled:opacity-50 transition">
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
        <label className="block text-xs font-medium text-slate-400 mb-1">Duty (Optional)</label>
        <SearchableSelect value={dutyId} onChange={e => setDutyId(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none">
          <option value="">-- Unlinked / Select Duty --</option>
          {duties.map(d => (
            <option key={d.id} value={d.id}>{d.duty_number} · {d.status}</option>
          ))}
        </SearchableSelect>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">Vehicle (Optional)</label>
          <SearchableSelect value={vehicleId} onChange={e => setVehicleId(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none">
            <option value="">-- Any Vehicle --</option>
            {vehicles.map(v => (
              <option key={v.id} value={v.id}>{v.registration_number}</option>
            ))}
          </SearchableSelect>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-400 mb-1">Driver (Optional)</label>
          <SearchableSelect value={driverId} onChange={e => setDriverId(e.target.value)} className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none">
            <option value="">-- Any Driver --</option>
            {drivers.map(d => (
              <option key={d.id} value={d.id}>{d.full_name}</option>
            ))}
          </SearchableSelect>
        </div>
      </div>

      <div>
        <label className="block text-xs font-medium text-slate-400 mb-1">Receipt Upload (Optional PDF/PNG/JPG)</label>
        <input
          type="file"
          accept=".pdf,.png,.jpg,.jpeg,.webp"
          disabled={receiptUploadMutation.isPending}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) receiptUploadMutation.mutate(file);
          }}
          className="block w-full text-xs text-slate-400 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-800 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white hover:file:bg-slate-700"
        />
        {receiptUploadMutation.isPending && <p className="mt-1 text-[11px] text-cyan-300">Uploading receipt...</p>}
        {attachmentUrl && <p className="mt-1 text-[11px] text-emerald-300">Receipt attached</p>}
      </div>
    </FormModal>
  );
}
