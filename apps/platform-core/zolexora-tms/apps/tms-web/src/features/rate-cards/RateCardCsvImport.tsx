import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileUp, Link2 } from 'lucide-react';
import { apiClient } from '../../lib/api';
import { FormModal } from '../../components/FormModal';
import { resolveBookingFieldSchema } from '../booking-field-schemas/api';
import { outputFieldKeys, type RateRuleDraft } from './RateRulesEditor';

interface Party { id: string; name: string }
interface Service { id: string; name: string; service_category: string }
interface LinkedRateCard {
  id: string;
  name: string;
  customer_id: string;
  customer_name?: string | null;
  service_id?: string | null;
  service_name: string;
  currency: string;
  customer_rules: RateRuleDraft[];
  vendor_schedules: { vendor_id: string; vendor_name?: string | null; rules: RateRuleDraft[] }[];
}

const BASE_CSV_HEADERS = ['rate_card_name', 'client_id', 'service_id', 'currency', 'calculated_value_column', 'base_amount'];

function csvCell(value: string | number) {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function RateCardCsvImport({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<'CLIENT' | 'VENDOR'>('CLIENT');
  const [clientFile, setClientFile] = useState<File | null>(null);
  const [vendorFile, setVendorFile] = useState<File | null>(null);
  const [linkedRateCardId, setLinkedRateCardId] = useState('');
  const [clientId, setClientId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [templateColumnKeys, setTemplateColumnKeys] = useState<string[]>([]);
  const [templateColumnValues, setTemplateColumnValues] = useState<Record<string, string>>({});
  const [outputFieldKey, setOutputFieldKey] = useState('');
  const [error, setError] = useState('');

  const { data: rateCards = [] } = useQuery({
    queryKey: ['rate-cards'],
    queryFn: () => apiClient<LinkedRateCard[]>('/api/v1/rate-cards'),
  });
  const { data: clients = [] } = useQuery({
    queryKey: ['rate-card-clients'],
    queryFn: () => apiClient<Party[]>('/api/v1/crm/clients'),
  });
  const { data: services = [] } = useQuery({
    queryKey: ['rate-card-services', clientId],
    queryFn: () => apiClient<Service[]>(`/api/v1/services?active_only=true&client_id=${encodeURIComponent(clientId)}`),
    enabled: mode === 'CLIENT' && Boolean(clientId),
  });
  const { data: vendors = [], isLoading: isVendorsLoading, error: vendorsError } = useQuery({
    queryKey: ['rate-card-vendors'],
    queryFn: () => apiClient<Party[]>('/api/v1/vendors?limit=200'),
  });

  const selectedCard = rateCards.find((card) => card.id === linkedRateCardId);
  const activeClientId = mode === 'VENDOR' ? (selectedCard?.customer_id ?? '') : clientId;
  const activeServiceId = mode === 'VENDOR' ? (selectedCard?.service_id ?? '') : serviceId;

  const { data: pricingSchema } = useQuery({
    queryKey: ['rate-card-pricing-fields', activeClientId, activeServiceId],
    queryFn: () => resolveBookingFieldSchema(activeClientId, activeServiceId),
    enabled: Boolean(activeClientId && activeServiceId),
  });

  const upload = useMutation({
    mutationFn: () => {
      const form = new FormData();
      if (mode === 'CLIENT') {
        if (!clientFile) throw new Error('Choose the client sell-rate CSV file.');
        form.append('client_file', clientFile);
      } else {
        if (!linkedRateCardId) throw new Error('Choose the client rate card to link this vendor CSV to.');
        if (!vendorFile) throw new Error('Choose the vendor cost-rate CSV file.');
        form.append('rate_card_id', linkedRateCardId);
        form.append('vendor_file', vendorFile);
      }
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
  const reservedOutputKeys = mode === 'VENDOR' && selectedCard
    ? new Set([
        ...outputFieldKeys(selectedCard.customer_rules ?? []),
        ...selectedCard.vendor_schedules.flatMap((schedule) => outputFieldKeys(schedule.rules)),
      ])
    : new Set<string>();
  const outputFields = pricingFields.filter(
    (field) => field.field_mode === 'CALCULATED' && field.type === 'number' && !reservedOutputKeys.has(field.key),
  );

  const downloadTemplate = () => {
    setError('');
    if (mode === 'CLIENT') {
      if (!clientId || !serviceId || !outputFieldKey) {
        setError('Select a client, service, and calculated-value column before downloading the client template.');
        return;
      }
    } else {
      if (!selectedCard || !selectedCard.service_id || !vendorId || !outputFieldKey) {
        setError('Select a linked client rate card, vendor, and calculated-value column before downloading the vendor template.');
        return;
      }
    }

    const pricingHeaders = selectedPricingFields.map((field) => field.key);
    const pricingExampleValues = selectedPricingFields.map((field) => templateColumnValues[field.key] ?? field.allowed[0] ?? '');
    const headers = mode === 'CLIENT'
      ? [...BASE_CSV_HEADERS, ...pricingHeaders]
      : [...BASE_CSV_HEADERS, 'vendor_name', ...pricingHeaders];
    const row = mode === 'CLIENT'
      ? ['Client rate card', clientId, serviceId, 'INR', outputFieldKey, '1200', ...pricingExampleValues]
      : [selectedCard!.name, selectedCard!.customer_id, selectedCard!.service_id!, selectedCard!.currency || 'INR', outputFieldKey, '900', selectedVendor?.name || '', ...pricingExampleValues];
    const csv = [headers, row].map((r) => r.map(csvCell).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = mode === 'CLIENT' ? 'rate_card_client_rates.csv' : 'rate_card_vendor_rates.csv';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const switchMode = (nextMode: 'CLIENT' | 'VENDOR') => {
    setMode(nextMode);
    setError('');
    setTemplateColumnKeys([]);
    setTemplateColumnValues({});
    setOutputFieldKey('');
  };

  return (
    <FormModal
      onClose={onClose}
      size="compact"
      zIndexClass="z-[60]"
      title={mode === 'CLIENT' ? 'Import client rate card CSV' : 'Import vendor rate card CSV'}
      subtitle="Upload client and vendor rate CSVs separately. Vendor CSV imports link to an existing Rate Card ID."
      error={error}
      footer={
        <>
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white transition">Cancel</button>
          <button
            type="button"
            disabled={(mode === 'CLIENT' ? !clientFile : !vendorFile || !linkedRateCardId) || upload.isPending}
            onClick={() => upload.mutate()}
            className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-5 py-2 text-sm font-bold text-white disabled:opacity-50 transition"
          >
            <FileUp className="h-4 w-4" /> {upload.isPending ? 'Importing…' : mode === 'CLIENT' ? 'Import client rate card' : 'Import & link vendor rate card'}
          </button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800 bg-slate-900/60 p-1">
        <button
          type="button"
          onClick={() => switchMode('CLIENT')}
          className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${mode === 'CLIENT' ? 'bg-navy-600 text-white' : 'text-slate-400 hover:text-white'}`}
        >
          1. Client Rate Card CSV
        </button>
        <button
          type="button"
          onClick={() => switchMode('VENDOR')}
          className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${mode === 'VENDOR' ? 'bg-navy-600 text-white' : 'text-slate-400 hover:text-white'}`}
        >
          2. Vendor Rate Card CSV (Link ID)
        </button>
      </div>

      {mode === 'CLIENT' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-slate-400">Client
            <select value={clientId} onChange={(event) => { setClientId(event.target.value); setServiceId(''); setTemplateColumnKeys([]); setTemplateColumnValues({}); setOutputFieldKey(''); }} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white">
              <option value="">Select client</option>{clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
            </select>
          </label>
          <label className="text-xs text-slate-400">Service
            <select value={serviceId} disabled={!clientId} onChange={(event) => { setServiceId(event.target.value); setTemplateColumnKeys([]); setTemplateColumnValues({}); setOutputFieldKey(''); }} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-50">
              <option value="">Select service</option>{services.map((service) => <option key={service.id} value={service.id}>{service.name}</option>)}
            </select>
          </label>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-slate-400">Linked Client Rate Card (Rate Card ID)
            <select value={linkedRateCardId} onChange={(event) => { setLinkedRateCardId(event.target.value); setTemplateColumnKeys([]); setTemplateColumnValues({}); setOutputFieldKey(''); }} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white">
              <option value="">{rateCards.length ? 'Select client rate card' : 'Create a client rate card first'}</option>
              {rateCards.map((card) => <option key={card.id} value={card.id}>{card.name} ({card.id})</option>)}
            </select>
          </label>
          <label className="text-xs text-slate-400">Vendor
            <select value={vendorId} disabled={isVendorsLoading || Boolean(vendorsError)} onChange={(event) => setVendorId(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-50">
              <option value="">{isVendorsLoading ? 'Loading vendors…' : vendorsError ? 'Unable to load vendors' : vendors.length ? 'Select vendor' : 'No vendors found'}</option>{vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
            </select>
          </label>
        </div>
      )}

      {mode === 'VENDOR' && selectedCard && (
        <div className="flex items-center gap-2 rounded-lg border border-cyan-500/20 bg-cyan-500/5 px-3 py-2 text-xs text-cyan-200">
          <Link2 className="h-3.5 w-3.5 shrink-0" />
          <span>Linking to Rate Card ID: <code className="font-mono">{selectedCard.id}</code> · {selectedCard.customer_name || 'Client'} · {selectedCard.service_name}</span>
        </div>
      )}
      {vendorsError && <p className="text-xs text-rose-300">{vendorsError.message}</p>}

      {activeServiceId && (
        <div className="rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3 text-xs text-slate-300 space-y-2">
          <label className="block text-slate-200">
            {mode === 'CLIENT' ? 'Client sell amount column' : 'Vendor cost amount column'}
            <select
              value={outputFieldKey}
              onChange={(event) => {
                setOutputFieldKey(event.target.value);
                setTemplateColumnKeys((current) => current.filter((key) => key !== event.target.value));
              }}
              className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white"
            >
              <option value="">{outputFields.length ? 'Select a number column' : 'No unused calculated number columns available'}</option>
              {outputFields.map((field) => <option key={field.key} value={field.key}>{field.label} ({field.key})</option>)}
            </select>
          </label>
          <p className="font-medium text-cyan-200">Choose rate-deciding booking columns and their template values</p>
          {pricingFields.length ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {bookingFields.map((field) => (
                <label key={field.key} className="text-slate-400">
                  <span className="flex items-center gap-2 text-slate-200">
                    <input
                      type="checkbox"
                      checked={templateColumnKeys.includes(field.key)}
                      disabled={field.key === outputFieldKey}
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
          ) : <p className="text-slate-400">This service has no rate-deciding booking columns.</p>}
        </div>
      )}

      <button type="button" onClick={downloadTemplate} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800">
        <Download className="h-4 w-4" /> {mode === 'CLIENT' ? 'Download client template' : 'Download vendor template'}
      </button>

      {mode === 'CLIENT' ? (
        <label className="block rounded-xl border border-dashed border-slate-700 bg-slate-900/40 p-5 text-sm font-medium text-white">Client sell-rate CSV
          <input type="file" accept=".csv,text/csv" onChange={(event) => { setClientFile(event.target.files?.[0] ?? null); setError(''); }} className="mt-2 block w-full text-sm text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-navy-600 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-white" />
          <span className="mt-2 block text-xs font-normal text-slate-500">Creates a new client rate card and generates its Rate Card ID.</span>
        </label>
      ) : (
        <label className="block rounded-xl border border-dashed border-slate-700 bg-slate-900/40 p-5 text-sm font-medium text-white">Vendor cost-rate CSV
          <input type="file" accept=".csv,text/csv" onChange={(event) => { setVendorFile(event.target.files?.[0] ?? null); setError(''); }} className="mt-2 block w-full text-sm text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-navy-600 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-white" />
          <span className="mt-2 block text-xs font-normal text-slate-500">Uses vendor_name from the database and links directly to the selected Rate Card ID.</span>
        </label>
      )}
    </FormModal>
  );
}
