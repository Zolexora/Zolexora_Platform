'use client';

import React, { FormEvent, useCallback, useEffect, useState } from 'react';
import {
  createArchiveTarget,
  deleteArchiveTarget,
  fetchArchiveTargets,
  testArchiveTarget,
} from '@/lib/api';
import { ArchiveTarget, ArchiveTargetInput, ArchiveTargetProbe } from '@/lib/types';

export default function ArchiveTargetManager() {
  const [targets, setTargets] = useState<ArchiveTarget[]>([]);
  const [name, setName] = useState('');
  const [keyRef, setKeyRef] = useState('');
  const [busy, setBusy] = useState<'test' | 'save' | string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = useCallback(async () => setTargets(await fetchArchiveTargets()), []);

  useEffect(() => {
    refresh().catch((error) => setMessage({ ok: false, text: (error as Error).message || 'Could not load archive destinations.' }));
  }, [refresh]);

  const input: ArchiveTargetInput = { name, key_ref: keyRef };

  const runTest = async () => {
    setBusy('test');
    setMessage(null);
    try {
      const result: ArchiveTargetProbe = await testArchiveTarget(input);
      setMessage({
        ok: result.status === 'healthy',
        text: `${result.detail}${result.latency_ms ? ` (${result.latency_ms} ms)` : ''}`,
      });
    } catch (error: any) {
      setMessage({ ok: false, text: error?.message || 'Destination check failed.' });
    } finally {
      setBusy(null);
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy('save');
    setMessage(null);
    try {
      await createArchiveTarget(input);
      await refresh();
      setName('');
      setKeyRef('');
      setMessage({ ok: true, text: 'Archive destination registered.' });
    } catch (error: any) {
      setMessage({ ok: false, text: error?.message || 'Could not register destination.' });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (target: ArchiveTarget) => {
    setBusy(target.id);
    setMessage(null);
    try {
      await deleteArchiveTarget(target.id);
      await refresh();
      setMessage({ ok: true, text: `Removed ${target.name}.` });
    } catch (error: any) {
      setMessage({ ok: false, text: error?.message || 'Could not remove destination.' });
    } finally {
      setBusy(null);
    }
  };

  const field = 'w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder-slate-600 focus:border-indigo-500 focus:outline-none';

  return (
    <section className="space-y-4 rounded-lg border border-slate-800 bg-slate-900 p-4">
      <div>
        <h2 className="text-base font-bold text-white">Archive Destinations</h2>
        <p className="mt-1 text-xs text-slate-400">
          Register a separate PostgreSQL destination by its Infisical key name. Use a dedicated database role limited to the archive schema. Admincore stores the key reference and probes with a read-only query; archive copy jobs are not enabled yet.
        </p>
      </div>

      <form onSubmit={save} className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1.5fr_auto_auto] sm:items-end">
        <label className="text-xs text-slate-400">
          Destination name
          <input className={`${field} mt-1`} required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} placeholder="Long-term archive" />
        </label>
        <label className="text-xs text-slate-400">
          Infisical PostgreSQL URL key
          <input className={`${field} mt-1 font-mono`} required maxLength={255} autoComplete="off" spellCheck={false} value={keyRef} onChange={(event) => setKeyRef(event.target.value)} placeholder="ADMINCORE_ARCHIVE_PG_URL" />
        </label>
        <button type="button" disabled={!!busy || !keyRef.trim()} onClick={runTest} className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50">
          {busy === 'test' ? 'Checking…' : 'Test'}
        </button>
        <button type="submit" disabled={!!busy || !name.trim() || !keyRef.trim()} className="rounded bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">
          {busy === 'save' ? 'Saving…' : 'Register'}
        </button>
      </form>

      {message && <p role={message.ok ? 'status' : 'alert'} className={`text-xs ${message.ok ? 'text-emerald-300' : 'text-rose-300'}`}>{message.text}</p>}

      {targets.length > 0 && (
        <ul className="divide-y divide-slate-800 rounded border border-slate-800">
          {targets.map((target) => (
            <li key={target.id} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white">{target.name}</p>
                <p className="break-all font-mono text-[11px] text-slate-500">Infisical: {target.key_ref}</p>
              </div>
              <button type="button" disabled={!!busy} onClick={() => remove(target)} className="self-start rounded border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:border-rose-800 hover:text-rose-200 disabled:opacity-50 sm:self-auto">
                {busy === target.id ? 'Removing…' : 'Remove'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {targets.length === 0 && <p className="text-xs text-slate-500">No archive destinations registered.</p>}
    </section>
  );
}
