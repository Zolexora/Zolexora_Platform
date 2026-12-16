import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileUp, Link2 } from 'lucide-react';
import { apiClient, fetchAllPages } from '../../lib/api';
import { CsvImportProgressOverlay } from '../../components/CsvImportProgressOverlay';
import { FormModal } from '../../components/FormModal';
import { resolveBookingFieldSchema, type CustomFieldDefinition } from '../booking-field-schemas/api';
import { outputFieldKeys, type RateRuleDraft } from './RateRulesEditor';
import { SearchableSelect } from '../../components/SearchableSelect';

interface Party { id: string; name: string; zolexora_id?: string }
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
const ALL_CALCULATED_KEY = '__ALL__';

function csvCell(value: string | number) {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function buildFactorCombinations(
  fields: CustomFieldDefinition[],
  maxRows = 250,
): { rows: Record<string, string>[]; totalCount: bigint } {
  if (!fields.length) return { rows: [{}], totalCount: 1n };
  const totalCount = fields.reduce((acc, field) => acc * BigInt(Math.max(1, field.allowed.length)), 1n);
  let combinations: Record<string, string>[] = [{}];
  for (const field of fields) {
    const candidates = field.allowed.length ? field.allowed : [''];
    const next: Record<string, string>[] = [];
    for (const combo of combinations) {
      for (const candidate of candidates) {
        next.push({ ...combo, [field.key]: candidate });
        if (next.length >= maxRows) break;
      }
      if (next.length >= maxRows) break;
    }
    combinations = next;
  }
  return { rows: combinations, totalCount };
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
  const [outputFieldKey, setOutputFieldKey] = useState('');
  const [error, setError] = useState('');

  const { data: rateCards = [] } = useQuery({
    queryKey: ['rate-cards'],
    queryFn: () => fetchAllPages<LinkedRateCard>('/api/v1/rate-cards', 200, 100),
  });
  const { data: clients = [] } = useQuery({
    queryKey: ['rate-card-clients'],
    queryFn: () => fetchAllPages<Party>('/api/v1/crm/clients', 500),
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
  const linkedVendorIds = new Set((selectedCard?.vendor_schedules ?? []).map((schedule) => schedule.vendor_id));
  const availableVendors = vendors.filter((vendor) => !linkedVendorIds.has(vendor.id));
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
        if (clientId) form.append('selected_client_id', clientId);
        if (serviceId) form.append('selected_service_id', serviceId);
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

  const selectedClient = clients.find((client) => client.id === clientId);
  const selectedService = services.find((service) => service.id === serviceId);
  const selectedVendor = availableVendors.find((vendor) => vendor.id === vendorId);
  const pricingFields = pricingSchema?.custom_fields ?? [];
  const bookingFields = pricingSchema?.deciding_factor_fields !== undefined
    ? pricingSchema.deciding_factor_fields.map((f) => ({
        key: f.key,
        label: f.label,
        type: f.type,
        required: false,
        allowed: f.allowed,
        not_allowed: f.not_allowed,
      }))
    : pricingFields.filter(
        (field) =>
          field.field_mode !== 'CALCULATED' &&
          field.rate_card_role !== 'VALUE_STORING' &&
          field.rate_card_role !== 'CALCULATE_VALUE',
      );
  const selectedPricingFields = bookingFields.filter((field) => templateColumnKeys.includes(field.key));
  const reservedOutputKeys = mode === 'VENDOR' && selectedCard
    ? new Set([
        ...outputFieldKeys(selectedCard.customer_rules ?? []),
        ...selectedCard.vendor_schedules.flatMap((schedule) => outputFieldKeys(schedule.rules)),
      ])
    : new Set<string>();
  const outputSource = pricingSchema?.value_storing_fields !== undefined
    ? pricingSchema.value_storing_fields
    : pricingFields.filter((field) => field.field_mode === 'CALCULATED' || field.rate_card_role === 'VALUE_STORING');
  const outputFields = outputSource.filter(
    (field) => field.type === 'number' && !reservedOutputKeys.has(field.key),
  );

  const schemaScopeKey = `${mode}:${activeClientId}:${activeServiceId}:${linkedRateCardId}`;
  useEffect(() => {
    if (!pricingSchema || !activeServiceId) return;
    setTemplateColumnKeys(bookingFields.map((field) => field.key));
    setOutputFieldKey(
      outputFields.length > 1
        ? ALL_CALCULATED_KEY
        : (outputFields[0]?.key ?? ''),
    );
  // Reset template defaults whenever client, service, card, or resolved schema changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schemaScopeKey, pricingSchema]);

  const targetOutputFields = outputFieldKey === ALL_CALCULATED_KEY
    ? outputFields
    : outputFields.filter((field) => field.key === outputFieldKey);
  const previewCombinations = activeServiceId
    ? buildFactorCombinations(
        selectedPricingFields,
        Math.max(1, Math.floor(250 / Math.max(1, targetOutputFields.length))),
      )
    : { rows: [], totalCount: 0n };
  const plannedTemplateRowCount = targetOutputFields.length * previewCombinations.rows.length;
  const totalPlannedCombinations = BigInt(targetOutputFields.length) * previewCombinations.totalCount;

  const downloadTemplate = () => {
    setError('');
    if (mode === 'CLIENT') {
      if (!clientId || !serviceId || !outputFieldKey) {
        setError('Select a client, service, and calculation column before downloading the client template.');
        return;
      }
    } else {
      if (!selectedCard || !selectedCard.service_id || !vendorId || !outputFieldKey) {
        setError('Select a linked client rate card, vendor, and calculation column before downloading the vendor template.');
        return;
      }
    }
    if (!outputFields.length || !targetOutputFields.length) {
      setError('No calculated number columns are available for this service yet.');
      return;
    }

    const pricingHeaders = selectedPricingFields.map((field) => field.key);
    const headers = mode === 'CLIENT'
      ? [...BASE_CSV_HEADERS, ...pricingHeaders]
      : [...BASE_CSV_HEADERS, 'vendor_name', ...pricingHeaders];
    const clientRateCardName = [selectedClient?.name, selectedService?.name, 'Rate Card'].filter(Boolean).join(' - ') || 'Client rate card';
    const maxCombos = Math.max(1, Math.floor(250 / targetOutputFields.length));
    const { rows: combinations } = buildFactorCombinations(selectedPricingFields, maxCombos);
    const rows = targetOutputFields.flatMap((calcField) =>
      combinations.map((combo) => {
        const factorValues = selectedPricingFields.map((field) => combo[field.key] ?? '');
        return mode === 'CLIENT'
          ? [clientRateCardName, clientId, serviceId, 'INR', calcField.key, '', ...factorValues]
          : [selectedCard!.name, selectedCard!.customer_id, selectedCard!.service_id!, selectedCard!.currency || 'INR', calcField.key, '', selectedVendor?.name || '', ...factorValues];
      }),
    );
    const csv = [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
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
    setOutputFieldKey('');
  };

  return (
    <>
    <FormModal
      onClose={onClose}
      locked={upload.isPending}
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
            <SearchableSelect value={clientId} onChange={(event) => { setClientId(event.target.value); setServiceId(''); setTemplateColumnKeys([]); setOutputFieldKey(''); }} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white">
              <option value="">Select client</option>{clients.map((client) => <option key={client.id} value={client.id}>{client.zolexora_id || client.id} — {client.name}</option>)}
            </SearchableSelect>
          </label>
          <label className="text-xs text-slate-400">Service
            <SearchableSelect value={serviceId} disabled={!clientId} onChange={(event) => { setServiceId(event.target.value); setTemplateColumnKeys([]); setOutputFieldKey(''); }} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-50">
              <option value="">Select service</option>{services.map((service) => <option key={service.id} value={service.id}>{service.name}</option>)}
            </SearchableSelect>
          </label>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-slate-400">Linked Client Rate Card (Rate Card ID)
            <SearchableSelect value={linkedRateCardId} onChange={(event) => { setLinkedRateCardId(event.target.value); setVendorId(''); setTemplateColumnKeys([]); setOutputFieldKey(''); }} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white">
              <option value="">{rateCards.length ? 'Select client rate card' : 'Create a client rate card first'}</option>
              {rateCards.map((card) => <option key={card.id} value={card.id}>{card.name} ({card.id})</option>)}
            </SearchableSelect>
          </label>
          <label className="text-xs text-slate-400">Vendor
            <SearchableSelect value={vendorId} disabled={isVendorsLoading || Boolean(vendorsError) || !availableVendors.length} onChange={(event) => setVendorId(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-50">
              <option value="">{isVendorsLoading ? 'Loading vendors…' : vendorsError ? 'Unable to load vendors' : availableVendors.length ? 'Select vendor' : vendors.length ? 'All vendors are already linked to this rate card' : 'No vendors found'}</option>{availableVendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.zolexora_id || vendor.id} — {vendor.name}</option>)}
            </SearchableSelect>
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
        <div className="rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3 text-xs text-slate-300 space-y-3">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-200 font-medium">
                {mode === 'CLIENT' ? 'Client rate calculation column' : 'Vendor cost calculation column'}
              </span>
              {outputFields.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {outputFields.map((field) => (
                    <span key={field.key} className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-medium text-indigo-300">
                      {field.label}
                    </span>
                  ))}
                </div>
              )}
            </div>
            <SearchableSelect
              value={outputFieldKey}
              onChange={(event) => {
                setOutputFieldKey(event.target.value);
                setTemplateColumnKeys((current) => current.filter((key) => key !== event.target.value));
              }}
              className="mt-1.5 block w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
            >
              {!outputFields.length && <option value="">No unused calculated number columns available</option>}
              {outputFields.length > 1 && (
                <option value={ALL_CALCULATED_KEY}>
                  All calculated columns ({outputFields.map((field) => field.label).join(', ')})
                </option>
              )}
              {outputFields.map((field) => (
                <option key={field.key} value={field.key}>
                  {field.label} ({field.key})
                </option>
              ))}
            </SearchableSelect>
          </div>
          <div>
            <p className="font-medium text-cyan-200">Deciding factor columns (CSV columns)</p>
            <p className="mt-0.5 text-[11px] text-slate-400">
              All service deciding factors are selected by default so 2-way combinations download as columns automatically.
            </p>
          </div>
          {bookingFields.length ? (
            <div className="space-y-2">
              <div className="grid gap-2 sm:grid-cols-2">
                {bookingFields.map((field) => (
                  <label key={field.key} className="rounded-lg border border-slate-800/80 bg-slate-950/50 px-2.5 py-2 text-slate-400">
                    <span className="flex items-center gap-2 text-slate-200">
                      <input
                        type="checkbox"
                        checked={templateColumnKeys.includes(field.key)}
                        disabled={field.key === outputFieldKey}
                        onChange={(event) => setTemplateColumnKeys((current) => event.target.checked
                          ? [...current, field.key]
                          : current.filter((key) => key !== field.key))}
                      />
                      <span>{field.label} ({field.key})</span>
                    </span>
                    {field.allowed.length > 0 && (
                      <span className="mt-1 block pl-6 text-[11px] text-cyan-300/80">
                        {field.allowed.join(', ')}
                      </span>
                    )}
                  </label>
                ))}
              </div>
              {totalPlannedCombinations > 250 && (
                <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                  Combinations total {totalPlannedCombinations.toLocaleString()} rows; template downloads the first {plannedTemplateRowCount} rows (CSV upload accepts up to 500 rows per file).
                </p>
              )}
              <p className="text-[11px] text-slate-400">
                Template leaves <code className="font-mono text-cyan-300">base_amount</code> blank so you fill exact prices before uploading.
              </p>
            </div>
          ) : <p className="text-slate-400">This service has no rate-deciding booking columns.</p>}
        </div>
      )}

      <button type="button" onClick={downloadTemplate} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800">
        <Download className="h-4 w-4" />{' '}
        {mode === 'CLIENT'
          ? `Download client template${plannedTemplateRowCount > 0 ? ` (${plannedTemplateRowCount} row${plannedTemplateRowCount === 1 ? '' : 's'})` : ''}`
          : `Download vendor template${plannedTemplateRowCount > 0 ? ` (${plannedTemplateRowCount} row${plannedTemplateRowCount === 1 ? '' : 's'})` : ''}`}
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
    <CsvImportProgressOverlay
      active={upload.isPending}
      title={mode === 'CLIENT' ? 'Importing Client Rate Card CSV' : 'Importing Vendor Rate Card CSV'}
      subtitle={mode === 'CLIENT' ? clientFile?.name : vendorFile?.name}
      stages={[
        'Uploading and validating rate card CSV...',
        'Checking rate rules, tiers, and linked entities...',
        'Publishing rate card rules to database...',
      ]}
    />
    </>
  );
}
