import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import {
  checkZolexoraHandleAvailable,
  type ZolexoraHandleAvailability,
} from '../lib/authServiceApi';
import { useDebouncedValue } from '../hooks/useDebouncedValue';

export interface ZolexoraIdCheckState {
  checking: boolean;
  available?: boolean;
  zolexora_id?: string;
  reason?: string;
}

interface ZolexoraIdStatusProps {
  value?: string | null;
  originalValue?: string | null;
  mode?: 'claim' | 'lookup';
  onStatusChange?: (state: ZolexoraIdCheckState) => void;
}

function normalizeCandidate(raw?: string | null): string {
  const s = (raw || '').trim().toLowerCase();
  if (!s) return '';
  return s.includes('@') ? s : `${s}@zolexora.com`;
}

export function ZolexoraIdStatus({
  value,
  originalValue,
  mode = 'claim',
  onStatusChange,
}: ZolexoraIdStatusProps) {
  const clean = (value || '').trim();
  const debounced = useDebouncedValue(clean, 300);
  const [state, setState] = useState<ZolexoraIdCheckState>({ checking: false });

  const matchesOriginal =
    Boolean(clean) &&
    Boolean(originalValue?.trim()) &&
    normalizeCandidate(clean) === normalizeCandidate(originalValue);

  useEffect(() => {
    let cancelled = false;

    if (!clean || matchesOriginal) {
      const next: ZolexoraIdCheckState = { checking: false };
      setState(next);
      onStatusChange?.(next);
      return;
    }

    if (clean !== debounced) {
      const next: ZolexoraIdCheckState = { checking: true };
      setState(next);
      onStatusChange?.(next);
      return;
    }

    setState({ checking: true });
    onStatusChange?.({ checking: true });

    checkZolexoraHandleAvailable(debounced)
      .then((res: ZolexoraHandleAvailability) => {
        if (cancelled) return;
        const next: ZolexoraIdCheckState = { checking: false, ...res };
        setState(next);
        onStatusChange?.(next);
      })
      .catch(() => {
        if (cancelled) return;
        const next: ZolexoraIdCheckState = { checking: false };
        setState(next);
        onStatusChange?.(next);
      });

    return () => {
      cancelled = true;
    };
  }, [clean, debounced, matchesOriginal]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!clean) return null;

  if (matchesOriginal) {
    return (
      <p className="mt-1 flex items-center gap-1 text-[11px] text-slate-400">
        <CheckCircle2 className="h-3.5 w-3.5 text-slate-400 shrink-0" />
        Current Zolexora ID
      </p>
    );
  }

  if (state.checking) {
    return (
      <p className="mt-1 flex items-center gap-1 text-[11px] text-slate-400">
        <Loader2 className="h-3 w-3 animate-spin shrink-0" />
        Checking Zolexora ID availability...
      </p>
    );
  }

  if (mode === 'lookup') {
    if (state.available === false && state.zolexora_id) {
      return (
        <p className="mt-1 flex items-center gap-1 text-[11px] text-emerald-400">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          Zolexora account found: {state.zolexora_id}
        </p>
      );
    }
    if (state.available === true) {
      return (
        <p className="mt-1 flex items-center gap-1 text-[11px] text-amber-300">
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          No existing Zolexora account for {state.zolexora_id || clean}
        </p>
      );
    }
    if (state.available === false) {
      return (
        <p className="mt-1 flex items-center gap-1 text-[11px] text-rose-400">
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          {state.reason || 'Invalid Zolexora ID format'}
        </p>
      );
    }
    return null;
  }

  if (state.available === true) {
    return (
      <p className="mt-1 flex items-center gap-1 text-[11px] text-emerald-400">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        {state.zolexora_id} is available
      </p>
    );
  }

  if (state.available === false) {
    return (
      <p className="mt-1 flex items-center gap-1 text-[11px] text-rose-400">
        <XCircle className="h-3.5 w-3.5 shrink-0" />
        {state.reason || 'This Zolexora ID is not available'}
      </p>
    );
  }

  return null;
}
