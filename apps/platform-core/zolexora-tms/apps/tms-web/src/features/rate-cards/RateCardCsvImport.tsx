import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileUp, X } from 'lucide-react';
import { apiClient } from '../../lib/api';
import { resolveBookingFieldSchema } from '../booking-field-schemas/api';

interface Party { id: string; name: string }
interface Service { id: string; name: string; service_category: string }

const BASE_CSV_HEADERS = ['rate_card_name', 'client_id', 'service_id', 'currency', 'calculated_value_column', 'base_amount'];

function csvCell(value: string | number) {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function RateCardCsvImport({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [clientFile, setClientFile] = useState<File | null>(null);
  const [vendorFile, setVendorFile] = useState<File | null>(null);
  const [clientId, setClientId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [templateColumnKeys, setTemplateColumnKeys] = useState<string[]>([]);
  const [templateColumnValues, setTemplateColumnValues] = useState<Record<string, string>>({});
  const [clientOutputFieldKey, setClientOutputFieldKey] = useState('');
  const [vendorOutputFieldKey, setVendorOutputFieldKey] = useState('');
  const [error, setError] = useState('');

  const { data: clients = [] } = useQuery({
    queryKey: ['rate-card-clients'],
    queryFn: () => apiClient<Party[]>('/api/v1/crm/clients'),
  });
  const { data: services = [] } = useQuery({
    queryKey: ['rate-card-services', clientId],
    queryFn: () => apiClient<Service[]>(`/api/v1/services?active_only=true&client_id=${encodeURIComponent(clientId)}`),
    enabled: Boolean(clientId),
  });
  const { data: vendors = [], isLoading: isVendorsLoading, error: vendorsError } = useQuery({
    queryKey: ['rate-card-vendors'],
    queryFn: () => apiClient<Party[]>('/api/v1/vendors?limit=200'),
  });
  const { data: pricingSchema } = useQuery({
    queryKey: ['rate-card-pricing-fields', clientId, serviceId],
    queryFn: () => resolveBookingFieldSchema(clientId, serviceId),
    enabled: Boolean(clientId && serviceId),
  });
  const upload = useMutation({
    mutationFn: () => {
      if (!clientFile || !vendorFile) throw new Error('Choose both client and vendor CSV files.');
      const form = new FormData();
      form.append('client_file', clientFile);
      form.append('vendor_file', vendorFile);
      return apiClient<{ rule_count: number }>('/api/v1/rate-cards/import-csv', { method: 'POST', body: form });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rate-cards'] });
      onClose();
    },
    onError: (cause: Error) => setError(cause.message),
  });

  const selectedVendor = vendors.find((vendor) => vendor.id === vendorId);
  const pricingFields = pricingSchema?.custom_fields ?? [];
  const bookingFields = pricingFields.filter((field) => field.field_mode !== 'CALCULATED');
  const selectedPricingFields = bookingFields.filter((field) => templateColumnKeys.includes(field.key));
  const outputFields = pricingFields.filter((field) => field.field_mode === 'CALCULATED' && field.type === 'number');
  const downloadTemplates = () => {
    if (!clientId || !serviceId || !vendorId || !clientOutputFieldKey || !vendorOutputFieldKey) {
      setError('Select a client, service, vendor, and separate calculated-value columns before downloading the templates.');
      return;
    }
    if (clientOutputFieldKey === vendorOutputFieldKey) {
      setError('Client sell and vendor cost schedules must use different calculated-value columns.');
      return;
    }
    const pricingHeaders = selectedPricingFields.map((field) => field.key);
    const pricingExampleValues = selectedPricingFields.map((field) => templateColumnValues[field.key] ?? field.allowed[0] ?? '');
    const clientHeaders = [...BASE_CSV_HEADERS, ...pricingHeaders];
    const vendorHeaders = [...BASE_CSV_HEADERS, 'vendor_name', ...pricingHeaders];
    const files = [
      { name: 'rate_card_client_rates.csv', rows: [
        ['Example paired rate card', clientId, serviceId, 'INR', clientOutputFieldKey, '1200', ...pricingExampleValues],
      ] },
      { name: 'rate_card_vendor_rates.csv', rows: [
        ['Example paired rate card', clientId, serviceId, 'INR', vendorOutputFieldKey, '900', selectedVendor?.name || '', ...pricingExampleValues],
      ] },
    ];
    for (const file of files) {
      const headers = file.name.includes('client') ? clientHeaders : vendorHeaders;
      const csv = [headers, ...file.rows].map((row) => row.map(csvCell).join(',')).join('\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.name;
      anchor.click();
      URL.revokeObjectURL(url);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-sm">
      <div className="my-8 w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-950 p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h2 className="text-xl font-bold text-white">Import paired rate card</h2>
            <p className="mt-1 text-sm text-slate-400">Upload client and vendor rate files separately. They are validated and combined into one paired rate card.</p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-500 hover:text-white"><X className="h-5 w-5" /></button>
        </div>
        <div className="mt-5 space-y-4">
          {error && <div className="rounded-lg border border-rose-500/20 bg-rose-500/10 p-3 text-sm text-rose-300">{error}</div>}
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-xs text-slate-400">Client
              <select value={clientId} onChange={(event) => { setClientId(event.target.value); setServiceId(''); setTemplateColumnKeys([]); setTemplateColumnValues({}); setClientOutputFieldKey(''); setVendorOutputFieldKey(''); }} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white">
                <option value="">Select client</option>{clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
              </select>
            </label>
            <label className="text-xs text-slate-400">Service
              <select value={serviceId} disabled={!clientId} onChange={(event) => { setServiceId(event.target.value); setTemplateColumnKeys([]); setTemplateColumnValues({}); setClientOutputFieldKey(''); setVendorOutputFieldKey(''); }} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-50">
                <option value="">Select service</option>{services.map((service) => <option key={service.id} value={service.id}>{service.name}</option>)}
              </select>
            </label>
            <label className="text-xs text-slate-400">Select vendors
              <select value={vendorId} disabled={isVendorsLoading || Boolean(vendorsError)} onChange={(event) => setVendorId(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-50">
                <option value="">{isVendorsLoading ? 'Loading vendors…' : vendorsError ? 'Unable to load vendors' : vendors.length ? 'Select vendor' : 'No vendors found'}</option>{vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
              </select>
            </label>
          </div>
          {vendorsError && <p className="text-xs text-rose-300">{vendorsError.message}</p>}
          {serviceId && (
            <div className="rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3 text-xs text-slate-300">
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="block text-slate-200">Client sell amount column
                  <select value={clientOutputFieldKey} onChange={(event) => {
                    setClientOutputFieldKey(event.target.value);
                    setTemplateColumnKeys((current) => current.filter((key) => key !== event.target.value));
                  }} className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white">
                    <option value="">{outputFields.length ? 'Select a number column' : 'No number columns available'}</option>
                    {outputFields.map((field) => <option key={field.key} value={field.key}>{field.label} ({field.key})</option>)}
                  </select>
                </label>
                <label className="block text-slate-200">Vendor cost amount column
                  <select value={vendorOutputFieldKey} onChange={(event) => {
                    setVendorOutputFieldKey(event.target.value);
                    setTemplateColumnKeys((current) => current.filter((key) => key !== event.target.value));
                  }} className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white">
                    <option value="">{outputFields.length ? 'Select a different number column' : 'No number columns available'}</option>
                    {outputFields.filter((field) => field.key !== clientOutputFieldKey).map((field) => <option key={field.key} value={field.key}>{field.label} ({field.key})</option>)}
                  </select>
                </label>
              </div>
              <p className="font-medium text-cyan-200">Choose rate-deciding booking columns and their template values</p>
              {pricingFields.length ? (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {bookingFields.map((field) => (
                    <label key={field.key} className="text-slate-400">
                      <span className="flex items-center gap-2 text-slate-200">
                        <input
                          type="checkbox"
                          checked={templateColumnKeys.includes(field.key)}
                          disabled={field.key === clientOutputFieldKey || field.key === vendorOutputFieldKey}
                          onChange={(event) => setTemplateColumnKeys((current) => event.target.checked
                            ? [...current, field.key]
                            : current.filter((key) => key !== field.key))}
                        />
                        {field.label} ({field.key})
                      </span>
                      {templateColumnKeys.includes(field.key) && field.allowed.length ? (
                        <select
                          value={templateColumnValues[field.key] ?? field.allowed[0] ?? ''}
                          onChange={(event) => setTemplateColumnValues((current) => ({ ...current, [field.key]: event.target.value }))}
                          className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white"
                        >
                          {field.allowed.map((value) => <option key={value} value={value}>{value}</option>)}
                        </select>
                      ) : templateColumnKeys.includes(field.key) ? <span className="block text-slate-500">Enter this column’s booking value in the CSV.</span> : null}
                    </label>
                  ))}
                </div>
              ) : <p className="mt-1 text-slate-400">This service has no rate-deciding booking columns.</p>}
            </div>
          )}
          <button type="button" onClick={downloadTemplates} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800"><Download className="h-4 w-4" /> Download both templates</button>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="rounded-xl border border-dashed border-slate-700 bg-slate-900/40 p-5 text-sm font-medium text-white">Client sell-rate CSV
              <input type="file" accept=".csv,text/csv" onChange={(event) => { setClientFile(event.target.files?.[0] ?? null); setError(''); }} className="mt-2 block w-full text-sm text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-navy-600 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-white" />
              <span className="mt-2 block text-xs font-normal text-slate-500">A calculated-value column, basic rate fields, and selected rate-deciding booking columns.</span>
            </label>
            <label className="rounded-xl border border-dashed border-slate-700 bg-slate-900/40 p-5 text-sm font-medium text-white">Vendor cost-rate CSV
              <input type="file" accept=".csv,text/csv" onChange={(event) => { setVendorFile(event.target.files?.[0] ?? null); setError(''); }} className="mt-2 block w-full text-sm text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-navy-600 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-white" />
              <span className="mt-2 block text-xs font-normal text-slate-500">Same fields, vendor_name from the database, and rate-deciding booking columns.</span>
            </label>
          </div>
        </div>
        <div className="mt-6 flex justify-end gap-3 border-t border-slate-800 pt-4">
          <button type="button" onClick={onClose} className="rounded-lg px-4 py-2 text-sm text-slate-400 hover:text-white">Cancel</button>
          <button type="button" disabled={!clientFile || !vendorFile || upload.isPending} onClick={() => upload.mutate()} className="inline-flex items-center gap-2 rounded-lg bg-navy-600 px-5 py-2 text-sm font-bold text-white disabled:opacity-50"><FileUp className="h-4 w-4" /> {upload.isPending ? 'Combining…' : 'Combine and import'}</button>
        </div>
      </div>
    </div>
  );
}
