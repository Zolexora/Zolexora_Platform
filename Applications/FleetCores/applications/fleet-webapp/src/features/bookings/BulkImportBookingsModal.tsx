import type { ChangeEvent, Dispatch, RefObject, SetStateAction } from 'react';
import type { UseMutationResult } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Download, Loader2 } from 'lucide-react';
import { FormModal } from '../../components/FormModal';
import { SearchableSelect } from '../../components/SearchableSelect';
import type { ServiceConfig } from '../../lib/serviceConfig';
import {
  downloadDynamicBookingTemplate,
  getDynamicBulkRowMissing,
  type BulkCsvFieldSpec,
} from './bulkBookingCsv';
import type { BookingRateCardOption } from './bookingHelpers';
import type {
  BookingBulkCreateResponse,
  BookingBulkItemError,
  BookingBulkRow,
  Customer,
  OrganisationService,
} from '../../types';

export interface BulkImportBookingsModalProps {
  isBulkOpen: boolean;
  closeBulk: () => void;
  bulkMutation: UseMutationResult<BookingBulkCreateResponse, Error, BookingBulkRow[]>;
  bulkResult: BookingBulkCreateResponse | null;
  setBulkResult: Dispatch<SetStateAction<BookingBulkCreateResponse | null>>;
  bulkRows: BookingBulkRow[];
  setBulkRows: Dispatch<SetStateAction<BookingBulkRow[]>>;
  validBulkRows: BookingBulkRow[];
  bulkRejectionMessages: string[];
  bulkParseError: string;
  setBulkParseError: Dispatch<SetStateAction<string>>;
  bulkProgress: number;
  bulkCustomerId: string;
  setBulkCustomerId: Dispatch<SetStateAction<string>>;
  bulkServiceCode: string;
  setBulkServiceCode: Dispatch<SetStateAction<string>>;
  bulkRateCardVersionId: string;
  setBulkRateCardVersionId: Dispatch<SetStateAction<string>>;
  bulkOrgServices: OrganisationService[];
  selectedBulkService?: OrganisationService;
  selectableBulkRateCardVersions: BookingRateCardOption[];
  bulkRequiredSpecs: BulkCsvFieldSpec[];
  isBulkSchemaLoading: boolean;
  isRateCardsLoading: boolean;
  customers?: Customer[];
  serviceConfig: ServiceConfig;
  fileRef: RefObject<HTMLInputElement | null>;
  handleBulkFileChange: (e: ChangeEvent<HTMLInputElement>) => void;
}

export function BulkImportBookingsModal({
  isBulkOpen,
  closeBulk,
  bulkMutation,
  bulkResult,
  setBulkResult,
  bulkRows,
  setBulkRows,
  validBulkRows,
  bulkRejectionMessages,
  bulkParseError,
  setBulkParseError,
  bulkProgress,
  bulkCustomerId,
  setBulkCustomerId,
  bulkServiceCode,
  setBulkServiceCode,
  bulkRateCardVersionId,
  setBulkRateCardVersionId,
  bulkOrgServices,
  selectedBulkService,
  selectableBulkRateCardVersions,
  bulkRequiredSpecs,
  isBulkSchemaLoading,
  isRateCardsLoading,
  customers,
  serviceConfig,
  fileRef,
  handleBulkFileChange,
}: BulkImportBookingsModalProps) {
  return (
      <FormModal
        isOpen={isBulkOpen}
        onClose={bulkMutation.isPending ? () => {} : closeBulk}
        locked={bulkMutation.isPending}
        size="wide"
        title="Bulk Import Bookings"
        subtitle="Select Customer, Service, and Rate-Card Version to download the dynamic CSV template of required fields and upload up to 50,000 bookings."
        footer={
          <>
            <button
              type="button"
              disabled={bulkMutation.isPending}
              onClick={closeBulk}
              className="rounded-xl border border-slate-800 px-4 py-2 text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-40 transition"
            >
              {bulkResult ? 'Close' : 'Cancel'}
            </button>
            {!bulkResult && (
              <button
                type="button"
                disabled={
                  bulkRows.length === 0 ||
                  bulkRejectionMessages.length > 0 ||
                  !bulkCustomerId ||
                  !bulkServiceCode ||
                  bulkMutation.isPending
                }
                onClick={() => {
                  setBulkParseError('');
                  bulkMutation.mutate(bulkRows);
                }}
                className="inline-flex items-center gap-2 rounded-xl bg-navy-600 px-5 py-2 text-sm font-semibold text-white hover:bg-navy-600 disabled:opacity-50 transition"
              >
                {bulkMutation.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Importing ({Math.round(bulkProgress)}%)...
                  </>
                ) : bulkRejectionMessages.length > 0 ? (
                  `Fix ${bulkRejectionMessages.length} Error${bulkRejectionMessages.length === 1 ? '' : 's'} to Import`
                ) : (
                  `Import ${bulkRows.length} Bookings`
                )}
              </button>
            )}
          </>
        }
      >
            <fieldset disabled={bulkMutation.isPending} className="space-y-4 disabled:opacity-60">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">Customer / Client *</label>
                <SearchableSelect
                  required
                  value={bulkCustomerId}
                  onChange={(e) => {
                    setBulkCustomerId(e.target.value);
                    setBulkServiceCode('');
                    setBulkRateCardVersionId('');
                    setBulkRows([]);
                    setBulkParseError('');
                    setBulkResult(null);
                    if (fileRef.current) fileRef.current.value = '';
                  }}
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none"
                >
                  <option value="">Select a customer...</option>
                  {customers?.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.zolexora_id || c.client_code || c.id} — {c.name}
                    </option>
                  ))}
                </SearchableSelect>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-medium text-slate-400">Booking Type (Our Services) *</label>
                  {selectedBulkService && (
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-silver-300">
                      {selectedBulkService.service_category}
                    </span>
                  )}
                </div>
                <SearchableSelect
                  required
                  value={bulkServiceCode}
                  disabled={!bulkCustomerId}
                  onChange={(e) => {
                    setBulkServiceCode(e.target.value);
                    setBulkRateCardVersionId('');
                    setBulkRows([]);
                    setBulkParseError('');
                    setBulkResult(null);
                    if (fileRef.current) fileRef.current.value = '';
                  }}
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <option value="">{bulkOrgServices.length === 0 && bulkCustomerId ? 'No active services' : 'Select a service...'}</option>
                  {bulkOrgServices
                    .filter(
                      (s) =>
                        (serviceConfig.passenger && s.service_category === 'PASSENGER') ||
                        (serviceConfig.cargo && s.service_category === 'CARGO'),
                    )
                    .map((s) => (
                      <option key={s.id} value={s.code}>
                        {s.name}
                      </option>
                    ))}
                </SearchableSelect>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">Rate-card version (optional)</label>
                <SearchableSelect
                  value={bulkRateCardVersionId}
                  disabled={!bulkCustomerId || !bulkServiceCode || isRateCardsLoading}
                  onChange={(e) => {
                    setBulkRateCardVersionId(e.target.value);
                    setBulkRows((prev) => prev.map((row) => ({ ...row, rate_card_version_id: e.target.value || undefined })));
                  }}
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-sm text-white focus:border-navy-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <option value="">
                    {isRateCardsLoading ? 'Loading rate cards...' : 'Auto-select active rate card on confirm (optional)'}
                  </option>
                  {selectableBulkRateCardVersions.map((version) => (
                    <option key={version.id} value={version.id}>
                      {version.cardName} · v{version.version_number} · {version.currency}
                    </option>
                  ))}
                </SearchableSelect>
                {bulkCustomerId && bulkServiceCode && !isRateCardsLoading && selectableBulkRateCardVersions.length === 0 && (
                  <p className="mt-1 text-[11px] text-amber-400">
                    No active paired rate-card version is available for this client and service.
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3 text-xs">
              <div className="space-y-1 text-slate-400">
                <div>
                  Only <strong className="text-slate-200">Required</strong> fields for the selected service are included in the dynamic CSV template (optional fields can be filled later when editing the duty/booking).
                  {selectedBulkService?.service_category === 'PASSENGER' && (
                    <span className="ml-1 text-cyan-300/90">
                      Use the optional <code className="font-mono text-cyan-200">booking_group</code> column (e.g. <code className="font-mono">TRIP-1</code>) on multiple employee rows to combine them into one booking.
                    </span>
                  )}
                </div>
                {bulkCustomerId && selectedBulkService && !isBulkSchemaLoading && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {bulkRequiredSpecs.length === 0 ? (
                      <span className="text-amber-300">No required booking fields configured on this service yet.</span>
                    ) : (
                      bulkRequiredSpecs.map((spec) => (
                        <span
                          key={spec.key}
                          className="rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-medium text-cyan-200"
                        >
                          {spec.header}
                        </span>
                      ))
                    )}
                  </div>
                )}
              </div>
              <button
                type="button"
                disabled={
                  !bulkCustomerId ||
                  !selectedBulkService ||
                  isBulkSchemaLoading ||
                  bulkRequiredSpecs.length === 0
                }
                onClick={() =>
                  downloadDynamicBookingTemplate(
                    bulkRequiredSpecs,
                    selectedBulkService?.code || 'booking',
                    selectedBulkService?.service_category === 'PASSENGER',
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 font-medium text-silver-300 hover:bg-slate-700 hover:text-white disabled:opacity-40 transition shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                Download Dynamic CSV
              </button>
            </div>

            <div>
              <input
                ref={fileRef}
                type="file"
                accept=".csv,text/csv"
                disabled={
                  !bulkCustomerId ||
                  !selectedBulkService ||
                  isBulkSchemaLoading ||
                  bulkRequiredSpecs.length === 0
                }
                onChange={handleBulkFileChange}
                className="block w-full text-xs text-slate-400 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-800 file:px-4 file:py-2 file:text-xs file:font-semibold file:text-white hover:file:bg-slate-700 disabled:opacity-40 cursor-pointer"
              />
              {bulkParseError && (
                <div className="mt-2 flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-400" />
                  <div className="whitespace-pre-line max-h-40 overflow-y-auto">{bulkParseError}</div>
                </div>
              )}
            </div>

            {bulkRows.length > 0 && bulkRejectionMessages.length > 0 && !bulkResult && (
              <div className="space-y-1.5 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-200">
                <div className="flex items-center gap-1.5 font-semibold text-red-300">
                  <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
                  Upload blocked: {bulkRejectionMessages.length} of {bulkRows.length} bookings have missing required fields. Fix all rows in the CSV before importing:
                </div>
                <ul className="max-h-36 list-disc space-y-0.5 overflow-y-auto pl-5 font-mono text-[11px] text-red-200">
                  {bulkRejectionMessages.slice(0, 25).map((msg, idx) => (
                    <li key={idx}>{msg}</li>
                  ))}
                  {bulkRejectionMessages.length > 25 && (
                    <li className="font-sans text-red-300">
                      ...and {bulkRejectionMessages.length - 25} more invalid row(s).
                    </li>
                  )}
                </ul>
              </div>
            )}

            {bulkRows.length > 0 && !bulkResult && (
              <div className="space-y-2">
                <p className="text-xs text-slate-400">
                  Previewing {Math.min(5, bulkRows.length)} of{' '}
                  <span className="font-semibold text-white">{bulkRows.length}</span> booking{bulkRows.length === 1 ? '' : 's'} (
                  <span className="text-silver-300">{validBulkRows.length} valid</span>
                  {bulkRows.some((r) => (r._employeeCount ?? 1) > 1) && (
                    <>
                      {' · '}
                      <span className="text-cyan-300">
                        {bulkRows.reduce((sum, r) => sum + Number(r._employeeCount ?? 1), 0)} employees total
                      </span>
                    </>
                  )}
                  )
                </p>
                <div className="overflow-x-auto rounded-lg border border-slate-800">
                  <table className="w-full text-left text-xs text-slate-300">
                    <thead className="bg-slate-800/80 text-slate-400">
                      <tr>
                        <th className="px-3 py-2">#</th>
                        {bulkRequiredSpecs.map((spec) => (
                          <th key={spec.key} className="px-3 py-2 whitespace-nowrap">
                            {spec.header}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {bulkRows.slice(0, 5).map((r, i) => {
                        const missing = getDynamicBulkRowMissing(r, bulkRequiredSpecs);
                        const preview = (r._preview as Record<string, string> | undefined) ?? {};
                        return (
                          <tr key={i} className={missing.length > 0 ? 'bg-red-500/10' : ''}>
                            <td className="px-3 py-2 font-mono text-slate-400 whitespace-nowrap">
                              {i + 1}
                              {(r._bookingGroup || Number(r._employeeCount ?? 1) > 1) && (
                                <div className="text-[10px] font-sans text-cyan-300">
                                  {r._bookingGroup ? `${String(r._bookingGroup)} · ` : ''}
                                  {Number(r._employeeCount ?? 1)} emp
                                </div>
                              )}
                              {missing.length > 0 && (
                                <div className="text-[10px] font-sans text-red-400">
                                  Missing: {missing.join(', ')}
                                </div>
                              )}
                            </td>
                            {bulkRequiredSpecs.map((spec) => {
                              const cellVal = preview[spec.key];
                              return (
                                <td key={spec.key} className="px-3 py-2 max-w-[200px] truncate font-mono">
                                  {cellVal ? cellVal : <span className="text-red-400 font-sans">(missing)</span>}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {bulkResult && (
              <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-xs">
                <div className="flex items-center gap-4">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-silver-300">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    {bulkResult.created_count} bookings created
                  </span>
                  {bulkResult.failed_count > 0 && (
                    <span className="inline-flex items-center gap-1.5 font-semibold text-red-400">
                      <AlertCircle className="h-4 w-4" />
                      {bulkResult.failed_count} failed
                    </span>
                  )}
                </div>
                {bulkResult.errors.length > 0 && (
                  <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-800">
                    <table className="w-full text-left text-xs text-slate-300">
                      <thead className="bg-slate-800/80 text-slate-400">
                        <tr>
                          <th className="px-3 py-1.5">Row</th>
                          <th className="px-3 py-1.5">Reference</th>
                          <th className="px-3 py-1.5">Error</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {bulkResult.errors.map((err: BookingBulkItemError, i: number) => (
                          <tr key={i}>
                            <td className="px-3 py-1.5 font-mono">{err.row}</td>
                            <td className="px-3 py-1.5">{err.reference || '---'}</td>
                            <td className="px-3 py-1.5 text-red-400">{err.error}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
            </fieldset>
      </FormModal>
  );
}
