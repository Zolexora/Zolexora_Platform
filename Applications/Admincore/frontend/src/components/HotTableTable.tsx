'use client';

import React, { useEffect, useState } from 'react';
import { HotTableMetric } from '@/lib/types';
import { toggleArchiveExclusion } from '@/lib/api';

interface HotTableTableProps {
  tables: HotTableMetric[];
  onPinChange?: () => void;
}

export default function HotTableTable({ tables, onPinChange }: HotTableTableProps) {
  const [pinnedMap, setPinnedMap] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    tables.forEach((t) => {
      initial[`${t.schema_name}.${t.table_name}`] = !!t.is_pinned;
    });
    return initial;
  });

  const [togglingTable, setTogglingTable] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setPinnedMap(Object.fromEntries(tables.map((table) => [
      `${table.schema_name}.${table.table_name}`,
      !!table.is_pinned,
    ])));
  }, [tables]);

  const handleTogglePin = async (schema: string, table: string) => {
    const fullName = `${schema}.${table}`;
    const nextState = !pinnedMap[fullName];
    setTogglingTable(fullName);

    // Optimistic update
    setPinnedMap((prev) => ({ ...prev, [fullName]: nextState }));
    setActionError(null);

    try {
      await toggleArchiveExclusion(fullName, nextState);
      if (onPinChange) onPinChange();
    } catch (e) {
      console.error(`Failed to toggle pin for ${fullName}:`, e);
      setActionError((e as Error).message || `Could not update the pin for ${fullName}.`);
      // Revert on error
      setPinnedMap((prev) => ({ ...prev, [fullName]: !nextState }));
    } finally {
      setTogglingTable(null);
    }
  };

  return (
    <div className="bg-[var(--surface-solid)] border border-[var(--border)] rounded-lg overflow-hidden shadow-sm">
      <div className="p-4 border-b border-[var(--border)] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-bold text-[var(--ink)]">
            Largest & Most Active Tables
          </h3>
          <p className="text-xs text-[var(--muted)] mt-0.5">
            Shows the 50 largest tables and 50 with the most scan activity per database. Counters are cumulative since the reset time shown below each table.
          </p>
        </div>
        <div className="flex items-center space-x-2 text-xs text-[var(--muted)]">
          <span className="inline-block w-2.5 h-2.5 rounded-full bg-[var(--accent)]"></span>
          <span>Pins are review notes only. The estimate does not apply them and no automatic archival runs.</span>
        </div>
      </div>

      {actionError && <p role="alert" className="border-b border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-xs text-[var(--danger)]">{actionError}</p>}

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-[var(--page-bg)] text-[var(--muted)] uppercase font-semibold border-b border-[var(--border)]">
            <tr>
              <th className="px-4 py-3">Schema & Namespace</th>
              <th className="px-4 py-3">Table</th>
              <th className="px-4 py-3">Est. Row Count</th>
              <th className="px-4 py-3">Total Size</th>
              <th className="px-4 py-3 text-right">Scans</th>
              <th className="px-4 py-3 text-right">Rows Inserted</th>
              <th className="px-4 py-3 text-right">Policy Pin</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {tables.map((tbl) => {
              const fullName = `${tbl.schema_name}.${tbl.table_name}`;
              const isPinned = pinnedMap[fullName] ?? !!tbl.is_pinned;
              const isToggling = togglingTable === fullName;
              return (
                <tr key={`${tbl.connection_id}-${fullName}`} className="hover:bg-[var(--surface-soft)] transition-colors">
                  <td className="px-4 py-3 font-mono text-[var(--accent)]">
                    <span className="px-2 py-0.5 rounded bg-[var(--accent-soft)] border border-[var(--border)]">
                      {tbl.schema_name}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-semibold text-[var(--ink)]">
                    {tbl.table_name}
                    <span className="block pt-1 text-[10px] font-normal text-[var(--muted)]">
                      Stats reset: {tbl.stats_reset_at ? new Date(tbl.stats_reset_at).toLocaleString() : 'not reported'}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-[var(--ink)]">
                    {tbl.row_count_estimate.toLocaleString()}
                  </td>
                  <td className="px-4 py-3 font-mono text-[var(--success)] font-semibold">
                    {tbl.total_size_pretty}
                  </td>
                  <td
                    className="px-4 py-3 text-right font-mono text-[var(--ink)]"
                    title={tbl.stats_reset_at ? `Counters reset ${new Date(tbl.stats_reset_at).toLocaleString()}` : 'Statistics reset time unavailable'}
                  >
                    {(tbl.scan_count ?? 0).toLocaleString()}
                  </td>
                  <td
                    className="px-4 py-3 text-right font-mono text-[var(--ink)]"
                    title={tbl.stats_reset_at ? `Counters reset ${new Date(tbl.stats_reset_at).toLocaleString()}` : 'Statistics reset time unavailable'}
                  >
                    {(tbl.inserted_rows ?? 0).toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      onClick={() => handleTogglePin(tbl.schema_name, tbl.table_name)}
                      disabled={isToggling}
                      className={`inline-flex items-center space-x-1.5 px-3 py-1 rounded text-xs font-semibold transition-all shadow-sm ${
                        isPinned
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--border)] hover:bg-[var(--surface-soft)]'
                          : 'bg-[var(--surface-soft)] text-[var(--muted)] border border-[var(--border)] hover:text-[var(--ink)] hover:bg-[var(--surface-soft)]'
                      }`}
                    >
                      <span>{isPinned ? '🔒' : '🔓'}</span>
                      <span>
                        {isToggling
                          ? 'Updating...'
                          : isPinned
                          ? 'Pinned'
                          : 'Pin Table'}
                      </span>
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {tables.length === 0 && (
          <div className="p-8 text-center space-y-3">
            <div className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-[var(--surface-soft)] text-[var(--muted)]">
              <svg className="w-5 h-5 text-[var(--accent)]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 7v10c0 2 1.5 3 3.5 3h9c2 0 3.5-1 3.5-3V7M4 7c0-2 1.5-3 3.5-3h9c2 0 3.5 1 3.5 3M4 7c0 2 1.5 3 3.5 3h9c2 0 3.5-1 3.5-3m-16 5c0 2 1.5 3 3.5 3h9c2 0 3.5-1 3.5-3" />
              </svg>
            </div>
            <div>
              <h4 className="text-sm font-semibold text-[var(--ink)]">No PostgreSQL Activity Available</h4>
              <p className="text-xs text-[var(--muted)] max-w-md mx-auto mt-1">
                Table size and activity profiling require a Supabase connection with its optional PostgreSQL URL key configured in Infisical. The connection form stores the key name; Admincore reads its value from Infisical.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
