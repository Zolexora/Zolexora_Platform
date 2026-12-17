import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Download, GripVertical, Pencil, Plus, Trash2 } from 'lucide-react';
import { apiClient, fetchAllPages } from '../../lib/api';
import { useAuth } from '../auth/useAuth';
import { FormModal } from '../../components/FormModal';
import { getMasterSheet, type MasterSheetColumn, type MasterSheetResponse } from '../booking-field-schemas/api';
import type { BookingExportTemplate, OrganisationService } from '../../types';
import { buildOperatingUnitMap, formatOperatingUnitLabel, getRootOperatingUnitId, type OperatingUnitOption } from '../../lib/operatingUnitHierarchy';

type ExportColumnOption = { path: string; label: string; defaultIncluded: boolean; arrayPrefix?: string; arrayLabel?: string };
type ExportTemplateKind = 'MIS' | 'EDIT';
const EDIT_DIRECT_FIELDS = new Set(['operating_unit_id', 'duty_start_time', 'duty_end_time', 'operational_instructions', 'eway_bill_number', 'eway_bill_valid_until', 'escort_required', 'escort_guard_name', 'boarding_pin']);
const EDIT_JSON_ROOTS = new Set(['route_info', 'vehicle_requirements', 'driver_requirements', 'stops', 'custom_fields']);

function getArrayPrefix(path: string): string | undefined {
  const marker = path.indexOf('[].');
  if (marker >= 0) return path.slice(0, marker);
  if (path.endsWith('[]')) return path.slice(0, -2);
  return undefined;
}

function getArrayLabel(prefix: string): string {
  if (prefix === 'route_info.passengers') return 'Passengers';
  if (prefix === 'route_info.cargo_items') return 'Cargo Items';
  if (prefix === 'stops') return 'Intermediate Stops';
  if (prefix === 'audit_timestamps') return 'Audit History';
  if (prefix === 'weekdays') return 'Scheduled Weekdays';
  return prefix.split('.').at(-1)?.replaceAll('_', ' ') ?? prefix;
}

function getExportColumnOptions(sheet: MasterSheetResponse | undefined, service: OrganisationService | undefined, kind: ExportTemplateKind): ExportColumnOption[] {
  if (!sheet || !service) return [];
  const columns = sheet.columns.flatMap((column: MasterSheetColumn) => {
    // Custom fields are exposed both through the custom_fields JSONB container and as
    // first-class CUSTOM columns. Use the first-class rows only to avoid duplicates.
    if (column.key === 'custom_fields') return [];
    if (column.source === 'CUSTOM') {
      const field = service.custom_fields.find((item) => item.key === column.key);
      if (!field) return [];
      if (kind === 'EDIT' && (column.system_managed || column.field_mode === 'CALCULATED' || column.rate_card_role === 'VALUE_STORING' || column.rate_card_role === 'CALCULATE_VALUE')) return [];
      return [{ path: `custom_fields.${column.key}`, label: column.label, defaultIncluded: column.use_in_export }];
    }
    if (column.service_field_key && service.standard_fields[column.service_field_key] === 'HIDDEN') return [];
    if (column.json_fields?.length) return column.json_fields
      .filter((field) => {
        const root = field.path.split('.')[0].split('[')[0];
        if (kind === 'EDIT' && (!EDIT_JSON_ROOTS.has(root) || field.system_managed || field.rate_card_role === 'VALUE_STORING' || field.rate_card_role === 'CALCULATE_VALUE')) return false;
        return service.standard_fields[field.path] !== 'HIDDEN' && service.standard_fields[root] !== 'HIDDEN';
      })
      .map((field) => {
        const arrayPrefix = field.is_array_item ? getArrayPrefix(field.path) : undefined;
        return { path: field.path, label: `${column.label} · ${field.label}`, defaultIncluded: field.use_in_export, arrayPrefix, arrayLabel: arrayPrefix ? getArrayLabel(arrayPrefix) : undefined };
      });
    if (['booking_number', 'duty_numbers', 'duty_number'].includes(column.key)) return [];
    if (kind === 'EDIT' && (column.system_managed || column.field_mode === 'CALCULATED' || column.rate_card_role === 'VALUE_STORING' || column.rate_card_role === 'CALCULATE_VALUE' || !EDIT_DIRECT_FIELDS.has(column.key))) return [];
    return [{ path: column.key, label: column.label, defaultIncluded: column.use_in_export }];
  });
  if (kind === 'EDIT') return columns;
  const eligiblePaths = new Set(columns.map((column) => column.path));
  const merged = (sheet.merged_columns ?? [])
    .filter((column) => eligiblePaths.has(column.first_path) && eligiblePaths.has(column.second_path) && service.standard_fields[column.first_path] !== 'HIDDEN' && service.standard_fields[column.second_path] !== 'HIDDEN')
    .map((column) => {
      const prefixA = getArrayPrefix(column.first_path);
      const prefixB = getArrayPrefix(column.second_path);
      const sharedPrefix = prefixA && prefixA === prefixB ? prefixA : undefined;
      return {
        path: `merged:${column.first_path}|${column.separator}|${column.second_path}`,
        label: column.label,
        defaultIncluded: column.use_in_export,
        arrayPrefix: sharedPrefix,
        arrayLabel: sharedPrefix ? getArrayLabel(sharedPrefix) : undefined,
      };
    });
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
  const [arrayRowModes, setArrayRowModes] = useState<Record<string, 'MERGED' | 'SEPARATE_ROWS'>>({});
  const [columnHeaders, setColumnHeaders] = useState<Record<string, string>>({});
  const [draggingColumn, setDraggingColumn] = useState('');
  const [defaultsLoadedFor, setDefaultsLoadedFor] = useState('');
  const [error, setError] = useState('');
  const [activeType, setActiveType] = useState<ExportTemplateKind>('MIS');
  const canEdit = auth.isCommander || auth.hasPermission('operations', 'services', 'edit');

  const { data: services = [], isLoading: servicesLoading } = useQuery({ queryKey: ['organisation-services'], queryFn: () => apiClient<OrganisationService[]>('/api/v1/services') });
  const { data: templates = [], isLoading: templatesLoading, error: templatesError } = useQuery({ queryKey: ['booking-export-templates'], queryFn: () => apiClient<BookingExportTemplate[]>('/api/v1/booking-export-templates') });
  const { data: operatingUnits = [] } = useQuery({ queryKey: ['operating-units'], queryFn: () => apiClient<OperatingUnitOption[]>('/api/v1/operations/operating-units') });
  const { data: clients = [] } = useQuery({ queryKey: ['service-clients'], queryFn: () => fetchAllPages<{ id: string; name: string }>('/api/v1/crm/clients', 500) });
  const selectedService = services.find((item) => item.id === serviceId);
  const category = selectedService?.service_category === 'CARGO' ? 'CARGO' : 'PASSENGER';
  const { data: masterSheet, isLoading: sheetLoading } = useQuery({ queryKey: ['master-sheet', 'export-settings', category], queryFn: () => getMasterSheet(category), enabled: Boolean(selectedService) });
  const formTemplateType = editing?.template_type ?? activeType;
  const options = getExportColumnOptions(masterSheet, selectedService, formTemplateType);
  const optionMap = new Map(options.map((option) => [option.path, option]));
  const arrayGroupMap = new Map(options.filter((option) => option.arrayPrefix).map((option) => [option.arrayPrefix!, { prefix: option.arrayPrefix!, label: option.arrayLabel ?? getArrayLabel(option.arrayPrefix!) }]));
  if (formTemplateType === 'MIS' && selectedService?.service_category === 'PASSENGER') {
    arrayGroupMap.set('route_info.passengers', { prefix: 'route_info.passengers', label: 'Passengers' });
  }
  const arrayGroups = Array.from(arrayGroupMap.values());
  const visibleTemplates = templates.filter((template) => template.template_type === activeType);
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
    setArrayRowModes(selectedService.service_category === 'PASSENGER' ? { 'route_info.passengers': selectedService.passenger_export_mode ?? 'MERGED' } : {});
    setDefaultsLoadedFor(selectedService.id);
  }, [isOpen, selectedService, masterSheet, defaultsLoadedFor, options, formTemplateType]);

  const saveMutation = useMutation({
    mutationFn: (payload: { id?: string; name: string; service_id: string; template_type: ExportTemplateKind; array_row_modes: Record<string, 'MERGED' | 'SEPARATE_ROWS'>; column_headers: Record<string, string>; included_columns: string[] }) => apiClient<BookingExportTemplate>(payload.id ? `/api/v1/booking-export-templates/${payload.id}` : '/api/v1/booking-export-templates', {
      method: payload.id ? 'PATCH' : 'POST', body: JSON.stringify(payload),
    }),
    onSuccess: async () => { setError(''); setIsOpen(false); await queryClient.invalidateQueries({ queryKey: ['booking-export-templates'] }); },
    onError: (err: Error) => setError(err.message),
  });
  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiClient<void>(`/api/v1/booking-export-templates/${id}`, { method: 'DELETE' }),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['booking-export-templates'] }); },
  });

  const openNew = () => { setEditing(null); setServiceId(''); setTemplateName(''); setIncludedColumns([]); setArrayRowModes({}); setColumnHeaders({}); setDefaultsLoadedFor(''); setError(''); setIsOpen(true); };
  const openEdit = (template: BookingExportTemplate) => {
    const templateService = services.find((service) => service.id === template.service_id);
    setEditing(template); setActiveType(template.template_type); setServiceId(template.service_id); setTemplateName(template.name); setIncludedColumns(template.included_columns);
    setArrayRowModes(template.array_row_modes && Object.keys(template.array_row_modes).length ? template.array_row_modes : templateService?.service_category === 'PASSENGER' ? { 'route_info.passengers': templateService.passenger_export_mode ?? 'MERGED' } : {});
    setColumnHeaders(template.column_headers ?? {});
    setDefaultsLoadedFor(template.service_id); setError(''); setIsOpen(true);
  };
  const chooseService = (id: string) => {
    const service = services.find((item) => item.id === id);
    setServiceId(id); setDefaultsLoadedFor(''); setIncludedColumns([]);
    setArrayRowModes(service?.service_category === 'PASSENGER' ? { 'route_info.passengers': service.passenger_export_mode ?? 'MERGED' } : {});
    setColumnHeaders({});
  };
  const toggleColumn = (path: string) => setIncludedColumns((current) => current.includes(path) ? current.filter((item) => item !== path) : [...current, path]);
  const moveColumn = (path: string, direction: -1 | 1) => setIncludedColumns((current) => {
    const index = current.indexOf(path);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= current.length) return current;
    const reordered = [...current];
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    return reordered;
  });
  const moveColumnBefore = (path: string, targetPath: string) => setIncludedColumns((current) => {
    const from = current.indexOf(path);
    const to = current.indexOf(targetPath);
    if (from < 0 || to < 0 || from === to) return current;
    const reordered = [...current];
    reordered.splice(from, 1);
    reordered.splice(to, 0, path);
    return reordered;
  });
  const getDefaultHeader = (row: { path: string; main: string; sub: string; source: string }) => {
    if (row.source === 'Fixed') {
      if (row.path === 'booking_id') return 'Booking ID';
      if (row.path === 'booking_number') return 'Booking #';
      if (row.path === 'status') return 'Booking Status';
      if (row.path === 'duty_numbers') return 'Duty Numbers';
      return row.main;
    }
    return row.sub && row.sub !== '—' && row.sub !== 'Combined fields' ? row.sub : row.main;
  };

  const rows = (masterSheet?.columns ?? []).flatMap((column) => {
    if (column.key === 'custom_fields') return [];
    if (column.source === 'CUSTOM') return [{ key: `custom_fields.${column.key}`, main: column.label, sub: 'Custom field', path: `custom_fields.${column.key}`, dbType: `CUSTOM (${column.field_type.toUpperCase()})`, source: column.use_in_export ? 'Yes' : 'No' }];
    if (['booking_number', 'duty_numbers', 'duty_number'].includes(column.key)) return [];
    if (column.json_fields?.length) return column.json_fields.map((field) => ({ key: field.path, main: column.label, sub: field.label, path: field.path, dbType: field.data_type, source: field.use_in_export ? 'Yes' : 'No' }));
    return [{ key: column.key, main: column.label, sub: '—', path: column.key, dbType: column.db_type, source: column.use_in_export ? 'Yes' : 'No' }];
  });
  for (const merged of masterSheet?.merged_columns ?? []) rows.push({ key: `merged:${merged.first_path}|${merged.separator}|${merged.second_path}`, main: merged.label, sub: 'Combined fields', path: `merged:${merged.first_path}|${merged.separator}|${merged.second_path}`, dbType: 'MERGED', source: merged.use_in_export ? 'Yes' : 'No' });
  const fixedColumns = formTemplateType === 'MIS'
    ? [
      { key: 'fixed-booking-number', main: 'Booking #', sub: 'Always included', path: 'booking_number', dbType: 'VARCHAR(64)', source: 'Fixed' },
      { key: 'fixed-duty-numbers', main: 'Duty Numbers', sub: 'Always included', path: 'duty_numbers', dbType: 'Generated from duties', source: 'Fixed' },
    ]
    : [
      { key: 'fixed-booking-id', main: 'Booking ID', sub: 'Required for import matching', path: 'booking_id', dbType: 'UUID', source: 'Fixed' },
      { key: 'fixed-booking-number', main: 'Booking #', sub: 'Read only', path: 'booking_number', dbType: 'VARCHAR(64)', source: 'Fixed' },
      { key: 'fixed-status', main: 'Booking Status', sub: 'Read only', path: 'status', dbType: 'ENUM', source: 'Fixed' },
    ];
  const templateRows = [
    ...fixedColumns,
    ...rows.filter((row) => optionMap.has(row.path)),
  ];
  const fixedTemplateRows = templateRows.slice(0, fixedColumns.length);
  const optionalRows = templateRows.slice(fixedColumns.length);
  const optionalRowsByPath = new Map(optionalRows.map((row) => [row.path, row]));
  const orderedIncludedRows = includedColumns.flatMap((path) => {
    const row = optionalRowsByPath.get(path);
    return row ? [row] : [];
  });
  const includedRowPaths = new Set(orderedIncludedRows.map((row) => row.path));
  const representedArrayGroups = new Set(options.flatMap((option) => option.arrayPrefix ? [option.arrayPrefix] : []));
  const layoutOnlyRows = formTemplateType === 'MIS'
    ? arrayGroups
      .filter((group) => !representedArrayGroups.has(group.prefix))
      .map((group) => ({
        key: `layout:${group.prefix}`,
        main: group.label,
        sub: 'No visible detail fields for this service',
        path: group.prefix,
        dbType: 'Repeated group',
        source: 'Layout',
        arrayPrefix: group.prefix,
      }))
    : [];
  const displayTemplateRows = [
    ...fixedTemplateRows,
    ...orderedIncludedRows,
    ...optionalRows.filter((row) => !includedRowPaths.has(row.path)),
    ...layoutOnlyRows,
  ];
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedService) { setError('Choose a service for this export template.'); return; }
    if (!templateName.trim()) { setError('Enter an export template name.'); return; }
    const cleanedColumns = includedColumns.filter((path) => optionMap.has(path));
    const activeRows = [...fixedTemplateRows, ...orderedIncludedRows];
    const seenHeaders = new Set<string>(formTemplateType === 'EDIT' ? ['__array_row_index', '__array_row_count'] : []);
    const cleanedHeaders: Record<string, string> = {};
    for (const row of activeRows) {
      const defaultHeader = getDefaultHeader(row);
      const custom = columnHeaders[row.path]?.trim() ?? '';
      const effective = custom || (formTemplateType === 'EDIT' ? row.path : defaultHeader);
      const normalized = effective.toLowerCase();
      if (seenHeaders.has(normalized)) {
        setError(`Export header "${effective}" is already used by another column. Use unique headers.`);
        return;
      }
      seenHeaders.add(normalized);
      if (custom && custom !== defaultHeader) cleanedHeaders[row.path] = custom;
    }
    saveMutation.mutate({ id: editing?.id, name: templateName.trim(), service_id: selectedService.id, template_type: formTemplateType, array_row_modes: arrayRowModes, column_headers: cleanedHeaders, included_columns: cleanedColumns });
  };

  return <div className="space-y-5">
    <section className="rounded-2xl border border-slate-800 bg-slate-900/40 p-5">
      <div className="mb-4 flex items-center gap-2 border-b border-slate-800 pb-3">
        {(['MIS', 'EDIT'] as const).map((kind) => <button key={kind} type="button" onClick={() => { setActiveType(kind); setIsOpen(false); setError(''); }} className={`rounded-lg px-3 py-2 text-sm font-semibold ${activeType === kind ? 'bg-cyan-600 text-white' : 'border border-slate-700 text-slate-300 hover:bg-slate-800'}`}>{kind === 'MIS' ? 'MIS Export' : 'Edit Export'}</button>)}
      </div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3"><div className="rounded-xl border border-cyan-700/40 bg-cyan-950/40 p-2 text-cyan-300"><Download className="h-4 w-4" /></div><div><h3 className="text-sm font-semibold text-white">{activeType === 'MIS' ? 'MIS Export Settings' : 'Edit Export Settings'}</h3><p className="mt-1 text-xs text-slate-400">{activeType === 'MIS' ? 'Create named templates for regular booking reports.' : 'Create named templates for editable booking CSVs.'}</p></div></div>
        <button type="button" disabled={!canEdit} onClick={openNew} className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"><Plus className="h-3.5 w-3.5" /> Add {activeType === 'MIS' ? 'MIS' : 'Edit'} Export Template</button>
      </div>
      {templatesError ? <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-300">Could not load export templates: {(templatesError as Error).message}</p> : <div className="overflow-x-auto rounded-xl border border-slate-800">
        <table className="w-full min-w-[680px] text-left text-sm text-slate-300"><thead className="bg-slate-950/80 text-[11px] uppercase tracking-wider text-slate-400"><tr><th className="px-4 py-3">Export Name</th><th className="px-4 py-3">Service</th><th className="px-4 py-3">Service Category</th><th className="px-4 py-3">Included Columns</th><th className="px-4 py-3 text-right">Actions</th></tr></thead>
          <tbody className="divide-y divide-slate-800/70">{templatesLoading || servicesLoading ? <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">Loading export templates…</td></tr> : visibleTemplates.length === 0 ? <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No {activeType === 'MIS' ? 'MIS' : 'Edit'} export templates yet. Add one to configure columns for a service.</td></tr> : visibleTemplates.map((template) => <tr key={template.id} className="hover:bg-slate-800/30"><td className="px-4 py-3 font-medium text-white">{template.name}</td><td className="px-4 py-3">{template.service_name}</td><td className="px-4 py-3 text-xs">{template.service_category}</td><td className="px-4 py-3 text-xs">{template.included_columns.length}</td><td className="px-4 py-3 text-right"><div className="inline-flex gap-2"><button type="button" disabled={!canEdit} onClick={() => openEdit(template)} className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs hover:bg-slate-800 disabled:opacity-50"><Pencil className="h-3 w-3" /> Edit</button><button type="button" disabled={!canEdit || deleteMutation.isPending} onClick={() => { if (window.confirm(`Remove export template “${template.name}”?`)) deleteMutation.mutate(template.id); }} className="inline-flex items-center gap-1 rounded-lg border border-rose-900/70 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-950/50 disabled:opacity-50"><Trash2 className="h-3 w-3" /> Remove</button></div></td></tr>)}</tbody>
        </table>
      </div>}
      {!canEdit && <p className="mt-3 text-xs text-slate-500">You can view these templates, but need service edit permission to change them.</p>}
    </section>

    {isOpen && <FormModal isOpen onClose={() => { setIsOpen(false); setError(''); }} size="wide" title={`${editing ? 'Edit' : 'Add'} ${formTemplateType === 'MIS' ? 'MIS' : 'Edit'} Export Template`} subtitle={`Name the template, choose a service, then configure the ${formTemplateType === 'MIS' ? 'regular export' : 'editable booking CSV'} columns.`} error={error} onSubmit={submit} footer={<><button type="button" onClick={() => setIsOpen(false)} className="rounded-xl border border-slate-800 px-4 py-2 text-sm text-slate-400 hover:bg-slate-800 hover:text-white">Cancel</button><button type="submit" disabled={saveMutation.isPending || !canEdit} className="rounded-xl bg-cyan-600 px-5 py-2 text-sm font-semibold text-white hover:bg-cyan-500">{saveMutation.isPending ? 'Saving…' : editing ? 'Save Template' : 'Add Template'}</button></>}>
      <div className="space-y-5">
        <div className="grid gap-3 md:grid-cols-2"><label className="block text-xs font-medium text-slate-400">Export Name *<input required maxLength={120} value={templateName} onChange={(event) => setTemplateName(event.target.value)} placeholder="e.g. Air India monthly export" className="mt-1 w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white" /></label><label className="block text-xs font-medium text-slate-400">Service *<select required value={serviceId} disabled={Boolean(editing)} onChange={(event) => chooseService(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white"><option value="">Choose a service…</option>{services.map((service) => <option key={service.id} value={service.id}>{service.name}</option>)}</select></label></div>
        {selectedService && <>
          <div className="grid gap-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4 text-sm md:grid-cols-3"><div><span className="block text-[11px] text-slate-500">Service</span><span className="text-slate-200">{selectedService.name}</span></div><div><span className="block text-[11px] text-slate-500">Operating Unit</span><span className="text-slate-200">{rootOperatingUnitLabel}{subOperatingUnitLabel !== 'None' ? ` · ${subOperatingUnitLabel}` : ''}</span></div><div><span className="block text-[11px] text-slate-500">Client</span><span className="text-slate-200">{selectedClient?.name ?? '—'}</span></div><div><span className="block text-[11px] text-slate-500">Category</span><span className="text-slate-200">{selectedService.service_category}</span></div><div className="md:col-span-2"><span className="block text-[11px] text-slate-500">Description</span><span className="text-slate-200">{selectedService.description || '—'}</span></div></div>
          <section className="space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-white">Available Service Columns</h3>
              <p className="mt-1 text-xs text-slate-400">Only columns available to this service are listed. {formTemplateType === 'MIS' ? 'Booking # and Duty Numbers are always included.' : 'Booking ID, Booking #, and Booking Status are fixed in edit CSVs.'} Drag the grip or use the arrows to arrange selected columns in the export.</p>
            </div>
            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full min-w-[1580px] text-left text-xs text-slate-300">
                <thead className="bg-slate-950/80 text-[10px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5">Main Column Header</th>
                    <th className="px-3 py-2.5">Sub Column Header</th>
                    <th className="px-3 py-2.5">Key / Path</th>
                    <th className="px-3 py-2.5">Export Header</th>
                    <th className="px-3 py-2.5">DB Type</th>
                    <th className="px-3 py-2.5">Array Row Layout</th>
                    <th className="px-3 py-2.5">Master Sheet Default</th>
                    <th className="px-3 py-2.5">Export Order</th>
                    <th className="px-3 py-2.5">Reorder</th>
                    <th className="px-3 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {displayTemplateRows.map((row) => {
                    const option = optionMap.get(row.path);
                    const fixed = row.source === 'Fixed';
                    const included = fixed || includedColumns.includes(row.path);
                    const order = includedColumns.indexOf(row.path);
                    const arrayPrefix: string | undefined = option?.arrayPrefix ?? ('arrayPrefix' in row && typeof row.arrayPrefix === 'string' ? row.arrayPrefix : undefined);
                    const defaultHeader = getDefaultHeader(row);
                    return <tr
                      key={row.key}
                      onDragOver={(event) => { if (draggingColumn && included && !fixed) event.preventDefault(); }}
                      onDrop={(event) => {
                        event.preventDefault();
                        if (draggingColumn && included && !fixed) moveColumnBefore(draggingColumn, row.path);
                        setDraggingColumn('');
                      }}
                      className={draggingColumn === row.path ? 'bg-cyan-950/30' : undefined}
                    >
                      <td className="px-3 py-2">{row.main}</td>
                      <td className="px-3 py-2">{row.sub}</td>
                      <td className="px-3 py-2 font-mono text-[10px] text-slate-400">{row.path}</td>
                      <td className="px-3 py-2"><input aria-label={`Export header for ${defaultHeader}`} placeholder={defaultHeader} value={columnHeaders[row.path] ?? defaultHeader} disabled={!canEdit} maxLength={120} onChange={(event) => setColumnHeaders((current) => ({ ...current, [row.path]: event.target.value }))} className="min-w-44 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-[11px] text-slate-200 disabled:opacity-50" /></td>
                      <td className="px-3 py-2">{row.dbType}</td>
                      <td className="px-3 py-2">
                        {arrayPrefix ? (
                          <select
                            aria-label={`${row.main}${row.sub && row.sub !== '—' ? ` · ${row.sub}` : ''} row layout`}
                            value={arrayRowModes[option?.arrayPrefix ? option.path : arrayPrefix] ?? (option?.arrayPrefix ? arrayRowModes[arrayPrefix] : undefined) ?? (arrayPrefix === 'route_info.passengers' ? selectedService?.passenger_export_mode ?? 'MERGED' : 'MERGED')}
                            disabled={!canEdit}
                            onChange={(event) => setArrayRowModes((current) => ({ ...current, [option?.arrayPrefix ? option.path : arrayPrefix]: event.target.value as 'MERGED' | 'SEPARATE_ROWS' }))}
                            className="min-w-56 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-[11px] text-slate-200 disabled:opacity-50"
                          >
                            <option value="MERGED">Keep items in one booking row</option>
                            <option value="SEPARATE_ROWS">Separate row for each item</option>
                          </select>
                        ) : '—'}
                      </td>
                      <td className="px-3 py-2">{row.source}</td>
                      <td className="px-3 py-2">{fixed ? 'Fixed' : order >= 0 ? order + 1 : '—'}</td>
                      <td className="px-3 py-2">
                        {fixed ? '—' : option && included ? <div className="inline-flex items-center gap-1">
                          <button type="button" aria-label={`Drag ${row.main} to reorder`} title="Drag to reorder" draggable={canEdit}
                            onDragStart={(event) => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', row.path); setDraggingColumn(row.path); }}
                            onDragEnd={() => setDraggingColumn('')} disabled={!canEdit}
                            className="cursor-grab rounded border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800 active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-30">
                            <GripVertical className="h-3.5 w-3.5" />
                          </button>
                          <button type="button" aria-label={`Move ${row.main} up`} title="Move up in export" disabled={!canEdit || order <= 0}
                            onClick={() => moveColumn(row.path, -1)} className="rounded border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-30"><ArrowUp className="h-3.5 w-3.5" /></button>
                          <button type="button" aria-label={`Move ${row.main} down`} title="Move down in export" disabled={!canEdit || order >= includedColumns.length - 1}
                            onClick={() => moveColumn(row.path, 1)} className="rounded border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-30"><ArrowDown className="h-3.5 w-3.5" /></button>
                        </div> : '—'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {fixed ? <span className="rounded-md border border-cyan-900/70 bg-cyan-950/40 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-300">Always included</span> : option ? <button type="button" disabled={!canEdit} onClick={() => toggleColumn(row.path)} className={`min-w-20 rounded-md px-2.5 py-1.5 text-[11px] font-semibold disabled:opacity-50 ${included ? 'border border-rose-900/70 bg-rose-950/40 text-rose-300' : 'border border-emerald-900/70 bg-emerald-950/40 text-emerald-300'}`}>{included ? 'Exclude' : 'Include'}</button> : null}
                      </td>
                    </tr>;
                  })}
                  {sheetLoading && <tr><td colSpan={10} className="px-3 py-6 text-center text-slate-500">Loading Master Sheet columns…</td></tr>}
                  {!sheetLoading && templateRows.length === fixedColumns.length && layoutOnlyRows.length === 0 && <tr><td colSpan={10} className="px-3 py-6 text-center text-slate-500">No optional or required service columns are available.</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-slate-500">{includedColumns.length} optional columns selected, plus {fixedColumns.length} fixed columns.</p>
          </section>
        </>}
      </div>
    </FormModal>}
  </div>;
}
