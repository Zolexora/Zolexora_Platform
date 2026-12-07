'use client';

import React, { useRef, useState } from 'react';
import { ArchiveDateColumn, ArchivePreviewResponse, DateArchivePreviewResponse, HotTableMetric, StorageQuotaMetric } from '@/lib/types';
import { fetchArchiveDateColumns, previewArchive, previewArchiveByDate } from '@/lib/api';

interface CapacityGaugeProps {
  databases: StorageQuotaMetric[];
  tables: HotTableMetric[];
  overallThresholdAlert?: boolean;
}

function defaultCutoffDate(): string {
  const cutoff = new Date();
  cutoff.setUTCDate(cutoff.getUTCDate() - 90);
  return cutoff.toISOString().slice(0, 10);
}

export default function CapacityGauge({ databases, tables, overallThresholdAlert = false }: CapacityGaugeProps) {
  const [selectedDbForArchive, setSelectedDbForArchive] = useState<string | null>(null);
  const [archiveResult, setArchiveResult] = useState<ArchivePreviewResponse | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [isCalculating, setIsCalculating] = useState(false);
  const [targetPercent, setTargetPercent] = useState<number>(40);
  const [selectedTableKey, setSelectedTableKey] = useState('');
  const [dateColumns, setDateColumns] = useState<ArchiveDateColumn[]>([]);
  const [selectedDateColumn, setSelectedDateColumn] = useState('');
  const [cutoffDate, setCutoffDate] = useState(defaultCutoffDate);
  const [dateResult, setDateResult] = useState<DateArchivePreviewResponse | null>(null);
  const [dateError, setDateError] = useState<string | null>(null);
  const [isLoadingDateColumns, setIsLoadingDateColumns] = useState(false);
  const [isCalculatingDate, setIsCalculatingDate] = useState(false);
  const dateColumnsRequest = useRef(0);
  const archiveRequest = useRef(0);

  const selectedDatabase = databases.find((db) => db.connection_id === selectedDbForArchive);
  const dateEstimateTables = tables.filter((table) => table.connection_id === selectedDbForArchive);
  const selectedTable = dateEstimateTables.find(
    (table) => JSON.stringify([table.schema_name, table.table_name]) === selectedTableKey,
  );

  const closeArchiveModal = () => {
    archiveRequest.current += 1;
    dateColumnsRequest.current += 1;
    setSelectedDbForArchive(null);
    setArchiveResult(null);
    setArchiveError(null);
    setIsCalculating(false);
    setDateColumns([]);
    setDateResult(null);
    setDateError(null);
    setIsLoadingDateColumns(false);
    setIsCalculatingDate(false);
  };

  const handleOpenArchiveModal = async (dbName: string) => {
    const requestId = ++archiveRequest.current;
    dateColumnsRequest.current += 1;
    setSelectedDbForArchive(dbName);
    setArchiveResult(null);
    setArchiveError(null);
    setSelectedTableKey('');
    setDateColumns([]);
    setSelectedDateColumn('');
    setCutoffDate(defaultCutoffDate());
    setDateResult(null);
    setDateError(null);
    setIsLoadingDateColumns(false);
    setIsCalculatingDate(false);
    setIsCalculating(true);
    try {
      const res = await previewArchive(dbName, targetPercent);
      if (requestId === archiveRequest.current) setArchiveResult(res);
    } catch (e) {
      console.error('Failed to preview archive:', e);
      if (requestId === archiveRequest.current) setArchiveError((e as Error).message || 'Unable to estimate capacity reduction.');
    } finally {
      if (requestId === archiveRequest.current) setIsCalculating(false);
    }
  };

  const handleRecalculate = async () => {
    if (!selectedDbForArchive) return;
    const requestId = ++archiveRequest.current;
    setArchiveError(null);
    setIsCalculating(true);
    try {
      const res = await previewArchive(selectedDbForArchive, targetPercent);
      if (requestId === archiveRequest.current) setArchiveResult(res);
    } catch (e) {
      console.error('Failed to preview archive:', e);
      if (requestId === archiveRequest.current) setArchiveError((e as Error).message || 'Unable to estimate capacity reduction.');
    } finally {
      if (requestId === archiveRequest.current) setIsCalculating(false);
    }
  };

  const handleSelectDateTable = async (tableKey: string) => {
    const requestId = ++dateColumnsRequest.current;
    setSelectedTableKey(tableKey);
    setDateColumns([]);
    setSelectedDateColumn('');
    setDateResult(null);
    setDateError(null);
    setIsLoadingDateColumns(false);
    setIsCalculatingDate(false);
    const table = dateEstimateTables.find(
      (candidate) => JSON.stringify([candidate.schema_name, candidate.table_name]) === tableKey,
    );
    if (!selectedDbForArchive || !table) return;

    setIsLoadingDateColumns(true);
    try {
      const result = await fetchArchiveDateColumns(selectedDbForArchive, table.schema_name, table.table_name);
      if (requestId !== dateColumnsRequest.current) return;
      setDateColumns(result.columns);
      setSelectedDateColumn(result.columns[0]?.name ?? '');
    } catch (e) {
      if (requestId !== dateColumnsRequest.current) return;
      setDateError((e as Error).message || 'Date columns are unavailable.');
    } finally {
      if (requestId === dateColumnsRequest.current) setIsLoadingDateColumns(false);
    }
  };

  const handleDateEstimate = async () => {
    if (!selectedDbForArchive || !selectedTable || !selectedDateColumn || !cutoffDate) return;
    const requestId = ++dateColumnsRequest.current;
    setDateError(null);
    setDateResult(null);
    setIsCalculatingDate(true);
    try {
      const result = await previewArchiveByDate(
        selectedDbForArchive,
        selectedTable.schema_name,
        selectedTable.table_name,
        selectedDateColumn,
        cutoffDate,
      );
      if (requestId === dateColumnsRequest.current) setDateResult(result);
    } catch (e) {
      if (requestId === dateColumnsRequest.current) setDateError((e as Error).message || 'Date-based estimate is unavailable.');
    } finally {
      if (requestId === dateColumnsRequest.current) setIsCalculatingDate(false);
    }
  };

  const getGaugeColor = (percentage: number) => {
    if (percentage < 70) {
      return {
        bar: 'bg-emerald-500',
        text: 'text-emerald-400',
        badge: 'bg-emerald-950 text-emerald-300 border-emerald-800',
        label: 'NORMAL',
      };
    }
    if (percentage < 90) {
      return {
        bar: 'bg-amber-500',
        text: 'text-amber-400',
        badge: 'bg-amber-950 text-amber-300 border-amber-800',
        label: 'WARNING',
      };
    }
    return {
      bar: 'bg-rose-500',
      text: 'text-rose-400',
      badge: 'bg-rose-950 text-rose-300 border-rose-800 animate-pulse',
      label: 'CRITICAL',
    };
  };


  return (
    <div className="space-y-6">
      {databases.length === 0 && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-lg p-4 text-xs text-slate-400">
          No capacity sources are configured. Add a Supabase connection with its Postgres URL or a MongoDB connection under{' '}
          <a href="/accounts" className="text-indigo-300 hover:underline">Accounts → Add connection</a> to see capacity.
        </div>
      )}

      {/* Cluster Storage Quotas Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {databases.map((db) => {
          const isUnreachable = db.threshold_state === 'UNREACHABLE';
          const isUnconfigured = isUnreachable || !db.is_configured || db.threshold_state === 'UNCONFIGURED';
          const styling = isUnreachable
            ? {
                bar: 'bg-slate-700',
                text: 'text-rose-400',
                badge: 'bg-rose-950 text-rose-300 border-rose-800 font-mono',
                label: 'UNREACHABLE',
              }
            : isUnconfigured
            ? {
                bar: 'bg-slate-700',
                text: 'text-slate-400',
                badge: 'bg-slate-800 text-amber-300/90 border-amber-800/60 font-mono',
                label: 'PENDING INFISICAL',
              }
            : getGaugeColor(db.usage_percentage);

          const isCritical = !isUnconfigured && db.usage_percentage >= 90;
          const limitMb = Math.round(db.reference_limit_bytes / (1024 * 1024));

          return (
            <div
              key={db.connection_id}
              className={`bg-slate-900 border rounded-lg p-5 flex flex-col justify-between transition-all ${
                isUnconfigured
                  ? 'border-slate-800/80 bg-slate-900/50'
                  : isCritical
                  ? 'border-rose-700/80 shadow-lg shadow-rose-950/30'
                  : db.usage_percentage >= 70
                  ? 'border-amber-700/60'
                  : 'border-slate-800'
              }`}
            >
              <div>
                {/* Header: Service Name & State Badge */}
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      {db.service === 'supabase_postgresql' ? 'Supabase Postgres' : 'MongoDB Atlas'}
                    </span>
                    <h4 className="text-base font-bold text-white capitalize">
                      {db.project_or_cluster}
                    </h4>
                  </div>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${styling.badge}`}>
                    {styling.label}
                  </span>
                </div>

                {/* Reference Limit Progress or Unconfigured Card State */}
                {isUnconfigured ? (
                  <div className="space-y-3 mt-4">
                    <div className="flex justify-between items-baseline text-xs">
                      <span className="text-slate-400">Capacity Used:</span>
                      <span className="font-mono text-rose-300 font-medium">
                        {db.used_pretty}
                      </span>
                    </div>

                    {/* Muted Inactive Progress Bar */}
                    <div className="w-full bg-slate-950 rounded-full h-3.5 p-0.5 border border-slate-800/80 overflow-hidden">
                      <div className="h-full rounded-full bg-slate-800/60 w-full" />
                    </div>

                    <p className="text-[11px] text-slate-400">
                      Could not reach this database. Re-check its keys with Test under Accounts.
                    </p>

                    <div className="flex justify-between text-[11px] text-slate-500">
                      <span>0 B tracked</span>
                      <span>{limitMb} MB Reference Cap</span>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2 mt-4">
                    <div className="flex justify-between items-baseline text-xs">
                      <span className="text-slate-400">Capacity Used:</span>
                      <span className="font-mono text-slate-200">
                        <strong className={styling.text}>{db.used_pretty}</strong> / {limitMb} MB
                      </span>
                    </div>

                    {/* Visual Progress Bar */}
                    <div className="w-full bg-slate-950 rounded-full h-3.5 p-0.5 border border-slate-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${styling.bar}`}
                        style={{ width: `${Math.min(100, Math.max(2, db.usage_percentage))}%` }}
                      />
                    </div>

                    <div className="flex justify-between text-[11px] text-slate-400">
                      <span>0 MB</span>
                      <span className={`font-bold ${styling.text}`}>
                        {db.usage_percentage.toFixed(1)}%
                      </span>
                      <span>{limitMb} MB (Reference)</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Action / Warning Footer */}
              <div className="mt-5 pt-3 border-t border-slate-800">
                {isUnconfigured ? (
                  <p className="text-[11px] text-slate-500 text-center flex items-center justify-center space-x-1.5">
                    <span>🔒</span>
                    <span>Awaiting cloud credentials • Local DB excluded</span>
                  </p>
                ) : isCritical ? (
                  <div className="space-y-2">
                    <div className="inline-flex items-center px-2 py-1 rounded bg-rose-950/80 border border-rose-800 text-[11px] text-rose-300 font-medium w-full justify-center">
                      ⚠️ Review Capacity
                    </div>
                    <button
                      onClick={() => handleOpenArchiveModal(db.connection_id)}
                      className="w-full px-3 py-1.5 bg-rose-600 hover:bg-rose-500 text-white rounded text-xs font-semibold shadow transition-colors"
                    >
                      Estimate Capacity
                    </button>
                  </div>
                ) : db.usage_percentage >= 70 ? (
                  <button
                    onClick={() => handleOpenArchiveModal(db.connection_id)}
                    className="w-full px-3 py-1.5 bg-amber-600/80 hover:bg-amber-600 text-white rounded text-xs font-medium transition-colors"
                  >
                    Estimate Capacity
                  </button>
                ) : (
                  <p className="text-[11px] text-slate-400 text-center">
                    Healthy headroom — {(100 - db.usage_percentage).toFixed(1)}% remaining
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Archival Preview Modal */}
      {selectedDbForArchive && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-slate-900 border border-slate-800 rounded-xl max-w-lg w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-lg font-bold text-white">
                  Capacity Planning Estimate
                </h3>
                <p className="text-xs text-slate-400">
                  Target Database:{' '}
                  <span className="font-semibold text-indigo-400 capitalize">
                    {selectedDbForArchive}
                  </span>
                </p>
              </div>
              <button
                onClick={closeArchiveModal}
                className="text-slate-400 hover:text-white text-lg font-bold p-1"
              >
                ✕
              </button>
            </div>

            {isCalculating && (
              <div className="py-8 text-center text-slate-400 text-sm">
                <span className="inline-block animate-spin mr-2">⚙️</span>
                Estimating from database size and average row size...
              </div>
            )}
            {archiveResult && (
              <div className="space-y-4 text-xs">
                <p className="rounded border border-amber-800 bg-amber-950/50 p-3 text-amber-200">
                  Capacity estimate only. This view uses database size and average row size; it does not identify eligible records or move or delete data.
                </p>
                <div className="bg-slate-950 p-3 rounded-lg border border-slate-800 space-y-2">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Current Storage:</span>
                    <span className="font-mono text-white">
                      {(archiveResult.current_usage_bytes / (1024 * 1024)).toFixed(1)} MB
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Target Reference Storage:</span>
                    <span className="font-mono text-emerald-400">
                      {(archiveResult.target_usage_bytes / (1024 * 1024)).toFixed(1)} MB (
                      {targetPercent}% capacity)
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-slate-800/80 pt-2">
                    <span className="text-slate-400">Estimated Row Equivalent:</span>
                    <span className="font-bold text-rose-400 font-mono">
                      {archiveResult.estimated_row_equivalent.toLocaleString()} rows
                    </span>
                  </div>
                </div>

                {archiveResult.pinned_tables_not_subtracted.length > 0 && (
                  <div className="bg-amber-950/50 border border-amber-800/80 p-3 rounded-lg text-amber-200">
                    <span className="font-semibold">🔒 Pinned Tables (not reflected in estimate):</span>
                    <p className="mt-1 text-[11px] text-amber-300/90">
                      Pins are saved as review notes. The estimate above does not account for them, and no data is archived automatically.
                    </p>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {archiveResult.pinned_tables_not_subtracted.map((tbl) => (
                        <span
                          key={tbl}
                          className="px-2 py-0.5 rounded bg-black/40 text-amber-300 font-mono text-[11px] border border-amber-700/60"
                        >
                          {tbl}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex items-center space-x-2 pt-2">
                  <label className="text-slate-400">Target Capacity %:</label>
                  <input
                    type="number"
                    min={20}
                    max={70}
                    value={targetPercent}
                    onChange={(e) => setTargetPercent(Number(e.target.value))}
                    className="w-16 bg-slate-800 border border-slate-700 text-white px-2 py-1 rounded text-xs"
                  />
                  <button
                    onClick={handleRecalculate}
                    className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-xs"
                  >
                    Recalculate
                  </button>
                </div>
              </div>
            )}
            {archiveError && (
              <div role="alert" className="rounded border border-rose-800 bg-rose-950/50 p-3 text-sm text-rose-200">
                <p>Capacity estimate unavailable: {archiveError}</p>
                <button type="button" onClick={handleRecalculate} className="mt-3 rounded border border-rose-700 px-3 py-1 text-xs hover:bg-rose-900">
                  Retry estimate
                </button>
              </div>
            )}

            {selectedDatabase?.service === 'supabase_postgresql' && (
              <section className="space-y-3 border-t border-slate-800 pt-4 text-xs">
                <div>
                  <h4 className="font-semibold text-white">Date-Based Eligibility Estimate</h4>
                  <p className="mt-1 text-slate-400">
                    Select a table and date column, then estimate rows before a UTC cutoff. Planner statistics are used; no rows are read, moved, or deleted.
                  </p>
                </div>

                {dateEstimateTables.length ? (
                  <label className="block space-y-1">
                    <span className="text-slate-300">Table</span>
                    <select
                      value={selectedTableKey}
                      onChange={(event) => void handleSelectDateTable(event.target.value)}
                      className="w-full rounded border border-slate-700 bg-slate-800 px-2 py-2 text-white"
                    >
                      <option value="">Choose a listed table</option>
                      {dateEstimateTables.map((table) => {
                        const key = JSON.stringify([table.schema_name, table.table_name]);
                        return (
                          <option key={key} value={key}>
                            {table.schema_name}.{table.table_name}{table.is_pinned ? ' (pinned)' : ''}
                          </option>
                        );
                      })}
                    </select>
                  </label>
                ) : (
                  <p className="rounded border border-slate-700 bg-slate-950 p-3 text-slate-400">
                    No PostgreSQL tables are available in the current hot-table list.
                  </p>
                )}

                {isLoadingDateColumns && <p className="text-slate-400">Loading date columns…</p>}
                {selectedTable && dateColumns.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1">
                      <span className="block text-slate-300">Date column</span>
                      <select
                        value={selectedDateColumn}
                        onChange={(event) => {
                          dateColumnsRequest.current += 1;
                          setSelectedDateColumn(event.target.value);
                          setDateResult(null);
                          setIsCalculatingDate(false);
                        }}
                        className="w-full rounded border border-slate-700 bg-slate-800 px-2 py-2 text-white"
                      >
                        {dateColumns.map((column) => (
                          <option key={column.name} value={column.name}>{column.name} ({column.data_type})</option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="block text-slate-300">Estimate rows before (UTC)</span>
                      <input
                        type="date"
                        value={cutoffDate}
                        onChange={(event) => {
                          dateColumnsRequest.current += 1;
                          setCutoffDate(event.target.value);
                          setDateResult(null);
                          setIsCalculatingDate(false);
                        }}
                        className="w-full rounded border border-slate-700 bg-slate-800 px-2 py-2 text-white"
                      />
                    </label>
                  </div>
                )}

                {selectedTable && dateColumns.length === 0 && !isLoadingDateColumns && !dateError && (
                  <p className="text-slate-400">No supported date or timestamp columns were found for this table.</p>
                )}
                {selectedTable?.is_pinned && (
                  <p className="rounded border border-amber-800 bg-amber-950/50 p-2 text-amber-200">
                    This table is pinned. Date-matching rows remain visible for review, but are excluded from archive-candidate estimates.
                  </p>
                )}
                {dateError && <p role="alert" className="text-rose-300">Date estimate unavailable: {dateError}</p>}

                {dateColumns.length > 0 && (
                  <button
                    type="button"
                    onClick={handleDateEstimate}
                    disabled={!selectedDateColumn || !cutoffDate || isCalculatingDate}
                    className="rounded bg-indigo-600 px-3 py-2 font-medium text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isCalculatingDate ? 'Estimating…' : 'Estimate archive candidates'}
                  </button>
                )}

                {dateResult && (
                  <div className="space-y-2 rounded border border-slate-700 bg-slate-950 p-3">
                    <p className="text-slate-300">
                      {dateResult.schema_name}.{dateResult.table_name}.{dateResult.date_column} before {dateResult.cutoff_date} UTC
                      {dateResult.is_pinned ? ' • pinned; archive candidates excluded' : ''}
                    </p>
                    {dateResult.statistics_available ? (
                      <>
                        <div className="flex justify-between gap-4">
                          <span className="text-slate-400">Estimated rows before cutoff</span>
                          <strong className="font-mono text-white">{dateResult.estimated_date_match_rows?.toLocaleString()}</strong>
                        </div>
                        <div className="flex justify-between gap-4">
                          <span className="text-slate-400">Estimated archive candidates</span>
                          <strong className="font-mono text-white">{dateResult.estimated_archive_candidate_rows?.toLocaleString()} rows</strong>
                        </div>
                        <div className="flex justify-between gap-4">
                          <span className="text-slate-400">Estimated candidate storage</span>
                          <strong className="font-mono text-white">
                            {((dateResult.estimated_archive_candidate_bytes ?? 0) / (1024 * 1024)).toFixed(2)} MB
                          </strong>
                        </div>
                      </>
                    ) : (
                      <p className="text-amber-200">Planner row statistics are unavailable, so eligible rows and storage could not be estimated.</p>
                    )}
                    <div className="flex justify-between gap-4">
                      <span className="text-slate-400">Current table footprint</span>
                      <strong className="font-mono text-white">{(dateResult.table_bytes / (1024 * 1024)).toFixed(2)} MB</strong>
                    </div>
                    <p className="border-t border-slate-800 pt-2 text-[11px] text-slate-400">
                      Estimates depend on PostgreSQL statistics. Storage is apportioned from table, index, and TOAST size; deleting rows would not necessarily reduce physical disk usage immediately.
                    </p>
                  </div>
                )}
              </section>
            )}

            <div className="flex justify-end space-x-2 pt-3 border-t border-slate-800">
              <button
                onClick={closeArchiveModal}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs rounded transition-colors"
              >
                Close Estimate
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
