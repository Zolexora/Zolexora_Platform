import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Pencil, Plus, Trash2 } from 'lucide-react';
import { apiClient } from '../../lib/api';
import { useAuth } from '../auth/useAuth';
import { FormModal } from '../../components/FormModal';
import { getMasterSheet, type MasterSheetColumn, type MasterSheetResponse } from '../booking-field-schemas/api';
import type { BookingExportTemplate, OrganisationService } from '../../types';
import { buildOperatingUnitMap, formatOperatingUnitLabel, getRootOperatingUnitId, type OperatingUnitOption } from '../../lib/operatingUnitHierarchy';

type ExportColumnOption = { path: string; label: string; defaultIncluded: boolean };

function getExportColumnOptions(sheet: MasterSheetResponse | undefined, service: OrganisationService | undefined): ExportColumnOption[] {
  if (!sheet || !service) return [];
  const columns = sheet.columns.flatMap((column: MasterSheetColumn) => {
    if (column.source === 'CUSTOM') {
      const field = service.custom_fields.find((item) => item.key === column.key);
      if (!field) return [];
      return [{ path: `custom_fields.${column.key}`, label: column.label, defaultIncluded: column.use_in_export }];
    }
    if (column.service_field_key && service.standard_fields[column.service_field_key] === 'HIDDEN') return [];
    if (column.json_fields?.length) return column.json_fields
      .filter((field) => service.standard_fields[field.path] !== 'HIDDEN' && service.standard_fields[field.path.split('.')[0]] !== 'HIDDEN')
      .map((field) => ({ path: field.path, label: `${column.label} · ${field.label}`, defaultIncluded: field.use_in_export }));
    if (['booking_number', 'duty_numbers', 'duty_number'].includes(column.key)) return [];
    return [{ path: column.key, label: column.label, defaultIncluded: column.use_in_export }];
  });
  const eligiblePaths = new Set(columns.map((column) => column.path));
  const merged = (sheet.merged_columns ?? [])
    .filter((column) => eligiblePaths.has(column.first_path) && eligiblePaths.has(column.second_path) && service.standard_fields[column.first_path] !== 'HIDDEN' && service.standard_fields[column.second_path] !== 'HIDDEN')
    .map((column) => ({ path: `merged:${column.first_path}|${column.separator}|${column.second_path}`, label: column.label, defaultIncluded: column.use_in_export }));
  return [...columns, ...merged];
}

export function ExportSettingsPage() {
  const queryClient = useQueryClient();
  const auth = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const [editing, setEditing] = useState<BookingExportTemplate | null>(null);
  const [serviceId, setServiceId] = useState('');
  const [templateName, setTemplateName] = useState('');
  const [includedColumns, setIncludedColumns] = useState<string[]>([]);
  const [defaultsLoadedFor, setDefaultsLoadedFor] = useState('');
  const [error, setError] = useState('');
  const canEdit = auth.isCommander || auth.hasPermission('operations', 'services', 'edit');

  const { data: services = [], isLoading: servicesLoading } = useQuery({ queryKey: ['organisation-services'], queryFn: () => apiClient<OrganisationService[]>('/api/v1/services') });
  const { data: templates = [], isLoading: templatesLoading, error: templatesError } = useQuery({ queryKey: ['booking-export-templates'], queryFn: () => apiClient<BookingExportTemplate[]>('/api/v1/booking-export-templates') });
  const { data: operatingUnits = [] } = useQuery({ queryKey: ['operating-units'], queryFn: () => apiClient<OperatingUnitOption[]>('/api/v1/operations/operating-units') });
  const { data: clients = [] } = useQuery({ queryKey: ['service-clients'], queryFn: () => apiClient<{ id: string; name: string }[]>('/api/v1/crm/clients') });
  const selectedService = services.find((item) => item.id === serviceId);
  const category = selectedService?.service_category === 'CARGO' ? 'CARGO' : 'PASSENGER';
  const { data: masterSheet, isLoading: sheetLoading } = useQuery({ queryKey: ['master-sheet', 'export-settings', category], queryFn: () => getMasterSheet(category), enabled: Boolean(selectedService) });
  const options = getExportColumnOptions(masterSheet, selectedService);
  const optionMap = new Map(options.map((option) => [option.path, option]));
  const operatingUnitMap = buildOperatingUnitMap(operatingUnits);
  const operatingUnitId = selectedService?.operating_unit_id ?? '';
  const rootOperatingUnitId = getRootOperatingUnitId(operatingUnitMap, operatingUnitId);
  const rootOperatingUnitLabel = rootOperatingUnitId ? formatOperatingUnitLabel(operatingUnitMap, rootOperatingUnitId) : '—';
  const selectedOperatingUnitLabel = operatingUnitId ? formatOperatingUnitLabel(operatingUnitMap, operatingUnitId) : '—';
  const subOperatingUnitLabel = operatingUnitId && operatingUnitId !== rootOperatingUnitId ? selectedOperatingUnitLabel : 'None';
  const selectedClient = clients.find((client) => client.id === selectedService?.client_id);

  useEffect(() => {
    if (!isOpen || !selectedService || !masterSheet || masterSheet.service_category !== selectedService.service_category || defaultsLoadedFor === selectedService.id) return;
    setIncludedColumns(options.filter((option) => option.defaultIncluded).map((option) => option.path));
    setDefaultsLoadedFor(selectedService.id);
  }, [isOpen, selectedService, masterSheet, defaultsLoadedFor, options]);

  const saveMutation = useMutation({
    mutationFn: (payload: { id?: string; name: string; service_id: string; included_columns: string[] }) => apiClient<BookingExportTemplate>(payload.id ? `/api/v1/booking-export-templates/${payload.id}` : '/api/v1/booking-export-templates', {
      method: payload.id ? 'PATCH' : 'POST', body: JSON.stringify(payload),
    }),
    onSuccess: async () => { setError(''); setIsOpen(false); await queryClient.invalidateQueries({ queryKey: ['booking-export-templates'] }); },
    onError: (err: Error) => setError(err.message),
  });
  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiClient<void>(`/api/v1/booking-export-templates/${id}`, { method: 'DELETE' }),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['booking-export-templates'] }); },
  });

  const openNew = () => { setEditing(null); setServiceId(''); setTemplateName(''); setIncludedColumns([]); setDefaultsLoadedFor(''); setError(''); setIsOpen(true); };
  const openEdit = (template: BookingExportTemplate) => { setEditing(template); setServiceId(template.service_id); setTemplateName(template.name); setIncludedColumns(template.included_columns); setDefaultsLoadedFor(template.service_id); setError(''); setIsOpen(true); };
  const chooseService = (id: string) => { setServiceId(id); setDefaultsLoadedFor(''); setIncludedColumns([]); };
  const toggleColumn = (path: string) => setIncludedColumns((current) => current.includes(path) ? current.filter((item) => item !== path) : [...current, path]);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedService) { setError('Choose a service for this export template.'); return; }
    if (!templateName.trim()) { setError('Enter an export template name.'); return; }
    saveMutation.mutate({ id: editing?.id, name: templateName.trim(), service_id: selectedService.id, included_columns: includedColumns });
  };

  const rows = (masterSheet?.columns ?? []).flatMap((column) => {
    if (column.source === 'CUSTOM') return [{ key: `custom_fields.${column.key}`, main: column.label, sub: 'Custom field', path: `custom_fields.${column.key}`, dbType: `CUSTOM (${column.field_type.toUpperCase()})`, source: column.use_in_export ? 'Yes' : 'No' }];
    if (['booking_number', 'duty_numbers', 'duty_number'].includes(column.key)) return [];
    if (column.json_fields?.length) return column.json_fields.map((field) => ({ key: field.path, main: column.label, sub: field.label, path: field.path, dbType: field.data_type, source: field.use_in_export ? 'Yes' : 'No' }));
    return [{ key: column.key, main: column.label, sub: '—', path: column.key, dbType: column.db_type, source: column.use_in_export ? 'Yes' : 'No' }];
  });
  for (const merged of masterSheet?.merged_columns ?? []) rows.push({ key: `merged:${merged.first_path}|${merged.separator}|${merged.second_path}`, main: merged.label, sub: 'Combined fields', path: `merged:${merged.first_path}|${merged.separator}|${merged.second_path}`, dbType: 'MERGED', source: merged.use_in_export ? 'Yes' : 'No' });
  const templateRows = [
    { key: 'fixed-booking-number', main: 'Booking #', sub: 'Always included', path: 'booking_number', dbType: 'VARCHAR(64)', source: 'Fixed' },
    { key: 'fixed-duty-numbers', main: 'Duty Numbers', sub: 'Always included', path: 'duty_numbers', dbType: 'Generated from duties', source: 'Fixed' },
    ...rows,
  ];

  return <div className="space-y-5">
    <section className="rounded-2xl border border-slate-800 bg-slate-900/40 p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3"><div className="rounded-xl border border-cyan-700/40 bg-cyan-950/40 p-2 text-cyan-300"><Download className="h-4 w-4" /></div><div><h3 className="text-sm font-semibold text-white">Export Settings</h3><p className="mt-1 text-xs text-slate-400">Create named booking export templates and choose the columns each one includes.</p></div></div>
        <button type="button" disabled={!canEdit} onClick={openNew} className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"><Plus className="h-3.5 w-3.5" /> Add Export Template</button>
      </div>
      {templatesError ? <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-300">Could not load export templates: {(templatesError as Error).message}</p> : <div className="overflow-x-auto rounded-xl border border-slate-800">
        <table className="w-full min-w-[680px] text-left text-sm text-slate-300"><thead className="bg-slate-950/80 text-[11px] uppercase tracking-wider text-slate-400"><tr><th className="px-4 py-3">Export Name</th><th className="px-4 py-3">Service</th><th className="px-4 py-3">Service Category</th><th className="px-4 py-3">Included Columns</th><th className="px-4 py-3 text-right">Actions</th></tr></thead>
          <tbody className="divide-y divide-slate-800/70">{templatesLoading || servicesLoading ? <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">Loading export templates…</td></tr> : templates.length === 0 ? <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No export templates yet. Add one to choose columns for a service.</td></tr> : templates.map((template) => <tr key={template.id} className="hover:bg-slate-800/30"><td className="px-4 py-3 font-medium text-white">{template.name}</td><td className="px-4 py-3">{template.service_name}</td><td className="px-4 py-3 text-xs">{template.service_category}</td><td className="px-4 py-3 text-xs">{template.included_columns.length}</td><td className="px-4 py-3 text-right"><div className="inline-flex gap-2"><button type="button" disabled={!canEdit} onClick={() => openEdit(template)} className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs hover:bg-slate-800 disabled:opacity-50"><Pencil className="h-3 w-3" /> Edit</button><button type="button" disabled={!canEdit || deleteMutation.isPending} onClick={() => { if (window.confirm(`Remove export template “${template.name}”?`)) deleteMutation.mutate(template.id); }} className="inline-flex items-center gap-1 rounded-lg border border-rose-900/70 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-950/50 disabled:opacity-50"><Trash2 className="h-3 w-3" /> Remove</button></div></td></tr>)}</tbody>
        </table>
      </div>}
      {!canEdit && <p className="mt-3 text-xs text-slate-500">You can view these templates, but need service edit permission to change them.</p>}
    </section>

    {isOpen && <FormModal isOpen onClose={() => { setIsOpen(false); setError(''); }} size="wide" title={editing ? 'Edit Export Template' : 'Add Export Template'} subtitle="Name the template, choose a service, then include or exclude its export columns." error={error} onSubmit={submit} footer={<><button type="button" onClick={() => setIsOpen(false)} className="rounded-xl border border-slate-800 px-4 py-2 text-sm text-slate-400 hover:bg-slate-800 hover:text-white">Cancel</button><button type="submit" disabled={saveMutation.isPending || !canEdit} className="rounded-xl bg-cyan-600 px-5 py-2 text-sm font-semibold text-white hover:bg-cyan-500 disabled:opacity-50">{saveMutation.isPending ? 'Saving…' : editing ? 'Save Template' : 'Add Template'}</button></>}>
      <div className="space-y-5">
        <div className="grid gap-3 md:grid-cols-2"><label className="block text-xs font-medium text-slate-400">Export Name *<input required maxLength={120} value={templateName} onChange={(event) => setTemplateName(event.target.value)} placeholder="e.g. Air India monthly export" className="mt-1 w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white" /></label><label className="block text-xs font-medium text-slate-400">Service *<select required value={serviceId} disabled={Boolean(editing)} onChange={(event) => chooseService(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white"><option value="">Choose a service…</option>{services.map((service) => <option key={service.id} value={service.id}>{service.name}</option>)}</select></label></div>
        {selectedService && <>
          <div className="grid gap-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4 text-sm md:grid-cols-3"><div><span className="block text-[11px] text-slate-500">Service</span><span className="text-slate-200">{selectedService.name}</span></div><div><span className="block text-[11px] text-slate-500">Operating Unit</span><span className="text-slate-200">{rootOperatingUnitLabel}{subOperatingUnitLabel !== 'None' ? ` · ${subOperatingUnitLabel}` : ''}</span></div><div><span className="block text-[11px] text-slate-500">Client</span><span className="text-slate-200">{selectedClient?.name ?? '—'}</span></div><div><span className="block text-[11px] text-slate-500">Category</span><span className="text-slate-200">{selectedService.service_category}</span></div><div className="md:col-span-2"><span className="block text-[11px] text-slate-500">Description</span><span className="text-slate-200">{selectedService.description || '—'}</span></div></div>
          <section className="space-y-3"><div><h3 className="text-sm font-semibold text-white">Available Service Columns</h3><p className="mt-1 text-xs text-slate-400">Choose which service columns to export. Booking # and Duty Numbers are always included. Other system-managed or calculated values can be selected like any other service column.</p></div><div className="overflow-x-auto rounded-xl border border-slate-800"><table className="w-full min-w-[980px] text-left text-xs text-slate-300"><thead className="bg-slate-950/80 text-[10px] uppercase tracking-wider text-slate-400"><tr><th className="px-3 py-2.5">Main Column Header</th><th className="px-3 py-2.5">Sub Column Header</th><th className="px-3 py-2.5">Key / Path</th><th className="px-3 py-2.5">DB Type</th><th className="px-3 py-2.5">Master Sheet Default</th><th className="px-3 py-2.5 text-right">Action</th></tr></thead><tbody className="divide-y divide-slate-800/60">{templateRows.map((row) => { const option = optionMap.get(row.path); const fixed = row.source === 'Fixed'; const included = fixed || includedColumns.includes(row.path); return <tr key={row.key}><td className="px-3 py-2">{row.main}</td><td className="px-3 py-2">{row.sub}</td><td className="px-3 py-2 font-mono text-[10px] text-slate-400">{row.path}</td><td className="px-3 py-2">{row.dbType}</td><td className="px-3 py-2">{row.source}</td><td className="px-3 py-2 text-right">{fixed ? <span className="rounded-md border border-cyan-900/70 bg-cyan-950/40 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-300">Always included</span> : option ? <button type="button" disabled={!canEdit} onClick={() => toggleColumn(row.path)} className={`min-w-20 rounded-md px-2.5 py-1.5 text-[11px] font-semibold disabled:opacity-50 ${included ? 'border border-rose-900/70 bg-rose-950/40 text-rose-300' : 'border border-emerald-900/70 bg-emerald-950/40 text-emerald-300'}`}>{included ? 'Exclude' : 'Include'}</button> : <span className="text-slate-600">Unavailable</span>}</td></tr>; })}{sheetLoading && <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-500">Loading Master Sheet columns…</td></tr>}{!sheetLoading && rows.length === 0 && <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-500">No columns are configured for this service.</td></tr>}</tbody></table></div><p className="text-xs text-slate-500">{includedColumns.length} optional columns selected, plus the two fixed number columns.</p></section>
        </>}
      </div>
    </FormModal>}
  </div>;
}
