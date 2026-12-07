'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckType, QueueItem, VStatus, VerificationDetail, decideVerification, documentUrl, fetchQueue, fetchVerification,
} from '@/lib/identity';

const CHECKS: (CheckType | '')[] = ['', 'identity', 'pan', 'gst', 'registration', 'authority', 'bank'];
const STATUSES: VStatus[] = ['pending', 'needs_revision', 'rejected', 'verified'];
const badge: Record<VStatus, string> = {
  pending: 'bg-[var(--warning-soft)] text-[var(--warning)] border-[var(--warning-border)]',
  verified: 'bg-[var(--success-soft)] text-[var(--success)] border-[var(--success-border)]',
  rejected: 'bg-[var(--danger-soft)] text-[var(--danger)] border-[var(--danger-border)]',
  needs_revision: 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--border)]',
};
const field = 'bg-[var(--surface-solid)] border border-[var(--border)] rounded px-2 py-1.5 text-sm text-[var(--ink)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]';
const button = 'px-3 py-1.5 rounded text-xs font-semibold border border-[var(--border)] transition-colors disabled:opacity-50';

export default function VerificationsPage() {
  const [status, setStatus] = useState<VStatus>('pending');
  const [check, setCheck] = useState<CheckType | ''>('');
  const [items, setItems] = useState<QueueItem[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setItems(await fetchQueue(status, check || undefined));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [status, check]);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-6">
      <div className="border-b border-[var(--border)] pb-4">
        <h1 className="text-2xl font-black tracking-tight text-[var(--ink)]">Verification queue</h1>
        <p className="text-sm text-[var(--muted)] mt-1">
          Checks waiting for a decision: documents, name mismatches and anything a provider could not settle. Oldest first.
        </p>
      </div>

      <div className="flex flex-wrap gap-3 items-center">
        <select className={field} value={status} onChange={(e) => setStatus(e.target.value as VStatus)}>
          {STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
        </select>
        <select className={field} value={check} onChange={(e) => setCheck(e.target.value as CheckType | '')}>
          {CHECKS.map((c) => <option key={c} value={c}>{c || 'all checks'}</option>)}
        </select>
        <button className={`${button} bg-[var(--surface-soft)] text-[var(--ink)] hover:opacity-80`} onClick={load}>↻ Refresh</button>
        {error && <span className="text-sm text-[var(--danger)]">{error}</span>}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="rounded-lg border border-[var(--border)] divide-y divide-[var(--border)]">
          {items.length === 0 && <p className="p-4 text-sm text-[var(--muted)]">Nothing here.</p>}
          {items.map((i) => (
            <button
              key={i.id}
              onClick={() => setSelected(i.id)}
              className={`w-full text-left p-3 hover:bg-[var(--surface-soft)] ${selected === i.id ? 'bg-[var(--surface-soft)]' : ''}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[var(--ink)]">{i.org_name ?? i.user_name ?? i.user_zolexora_id}</span>
                <span className={`text-[11px] px-2 py-0.5 rounded border ${badge[i.status]}`}>{i.check_type}</span>
              </div>
              <div className="text-xs text-[var(--muted)] mt-1">
                {i.zolexora_org_id ?? i.user_zolexora_id} · {i.business_kind ?? 'person'} · via {i.provider}
                {i.value_last4 ? ` · ••${i.value_last4}` : ''}
              </div>
              {i.reason && <div className="text-xs text-[var(--warning)] mt-1">{i.reason}</div>}
            </button>
          ))}
        </div>
        {selected ? <Detail id={selected} onDecided={() => { setSelected(null); load(); }} /> : (
          <p className="text-sm text-[var(--muted)] p-4">Pick an item to review it.</p>
        )}
      </div>
    </div>
  );
}

function Detail({ id, onDecided }: { id: string; onDecided: () => void }) {
  const [d, setD] = useState<VerificationDetail | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setD(null);
    setReason('');
    fetchVerification(id).then(setD).catch((e) => setError((e as Error).message));
  }, [id]);

  const open = async (documentId: string) => {
    const tab = window.open('about:blank', '_blank');
    if (!tab) {
      setError('Allow pop-ups for Admincore to open the verification document.');
      return;
    }
    tab.opener = null;
    try {
      const { signed_url } = await documentUrl(documentId);
      tab.location.replace(signed_url);
    } catch (e) {
      tab.close();
      setError((e as Error).message);
    }
  };
  const decide = async (s: VStatus) => {
    if (s !== 'verified' && reason.trim().length < 3) return setError('Write a reason the business can act on.');
    setBusy(true);
    try {
      await decideVerification(id, s, reason.trim() || undefined);
      onDecided();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!d) return <p className="text-sm text-[var(--muted)] p-4">{error ?? 'Loading…'}</p>;
  const v = d.verification;
  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-5 text-sm">
      <div>
        <h2 className="text-lg font-bold text-[var(--ink)] capitalize">{v.check_type} check</h2>
        <p className="text-[var(--muted)]">Status <b className="text-[var(--ink)]">{v.status}</b> · via {v.provider}{v.method ? ` (${v.method})` : ''}</p>
        {v.reason && <p className="text-[var(--warning)] mt-1">{v.reason}</p>}
      </div>

      {d.organization && (
        <dl className="grid grid-cols-[9rem_1fr] gap-y-1">
          <dt className="text-[var(--muted)]">Business</dt><dd className="text-[var(--ink)]">{d.organization.name} ({d.organization.zolexora_org_id})</dd>
          <dt className="text-[var(--muted)]">Legal name</dt><dd className="text-[var(--ink)]">{d.organization.legal_name ?? '—'}</dd>
          <dt className="text-[var(--muted)]">Trade name</dt><dd className="text-[var(--ink)]">{d.organization.trade_name ?? '—'}</dd>
          <dt className="text-[var(--muted)]">Type</dt><dd className="text-[var(--ink)]">{d.organization.business_kind}</dd>
          <dt className="text-[var(--muted)]">PAN (masked)</dt><dd className="font-mono text-[var(--ink)]">{d.organization.pan}</dd>
          <dt className="text-[var(--muted)]">Owner identity</dt><dd className="text-[var(--ink)]">{d.organization.owner_identity_names.join(', ') || 'not verified'}</dd>
        </dl>
      )}

      <dl className="grid grid-cols-[9rem_1fr] gap-y-1">
        <dt className="text-[var(--muted)]">Submitted value (masked)</dt>
        <dd className="font-mono text-[var(--ink)] break-all">{d.value === null ? '—' : typeof d.value === 'string' ? d.value : JSON.stringify(d.value)}</dd>
        <dt className="text-[var(--muted)]">Name from source</dt><dd className="text-[var(--ink)]">{v.registered_name ?? '—'}</dd>
        {Object.entries(v.details ?? {}).filter(([, x]) => x !== null && x !== '').map(([k, x]) => (
          <React.Fragment key={k}>
            <dt className="text-[var(--muted)]">{k.replace(/_/g, ' ')}</dt>
            <dd className="text-[var(--ink)] break-all">{typeof x === 'string' ? x : JSON.stringify(x)}</dd>
          </React.Fragment>
        ))}
      </dl>

      {d.documents.length > 0 && (
        <div>
          <h3 className="font-semibold text-[var(--ink)] mb-2">Documents</h3>
          <ul className="space-y-2">
            {d.documents.map((doc) => (
              <li key={doc.document_id} className="flex flex-wrap items-center gap-2">
                <span className="text-[var(--ink)]">{doc.label ?? doc.document_type}</span>
                <button className={`${button} bg-[var(--accent-soft)] border-[var(--border)] text-[var(--accent)]`} onClick={() => open(doc.document_id)}>
                  Open (15-minute link)
                </button>
                {doc.verify_url && (
                  <a className="text-xs text-[var(--accent)] underline" href={doc.verify_url} target="_blank" rel="noopener noreferrer">
                    Verify on official portal ↗
                  </a>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <h3 className="font-semibold text-[var(--ink)] mb-2">History</h3>
        <ol className="space-y-1 text-xs text-[var(--muted)]">
          {d.attempts.map((a, i) => (
            <li key={i}>
              {new Date(a.created_at).toLocaleString()} · {a.provider}{a.method ? `/${a.method}` : ''} · <b className="text-[var(--ink)]">{a.outcome}</b>
              {a.paid ? ' · paid' : ''}{a.registered_name ? ` · “${a.registered_name}”` : ''}{a.note ? ` · ${a.note}` : ''}
            </li>
          ))}
        </ol>
      </div>

      <div className="space-y-2 border-t border-[var(--border)] pt-4">
        <textarea
          className={`${field} w-full`} rows={2} value={reason} onChange={(e) => setReason(e.target.value)}
          placeholder="Reason (required to reject or ask for changes; shown to the business)"
        />
        <div className="flex flex-wrap gap-2">
          <button disabled={busy} className={`${button} bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)]`} onClick={() => decide('verified')}>Approve</button>
          <button disabled={busy} className={`${button} bg-[var(--accent-soft)] text-[var(--accent)]`} onClick={() => decide('needs_revision')}>Ask for changes</button>
          <button disabled={busy} className={`${button} bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)]`} onClick={() => decide('rejected')}>Reject</button>
        </div>
        {error && <p className="text-[var(--danger)]">{error}</p>}
      </div>
    </div>
  );
}
