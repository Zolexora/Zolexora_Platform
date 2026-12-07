'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@zolexora/auth-client/react';

export default function AdminAuthCallbackPage() {
  const router = useRouter();
  const { loading, completeAdminOAuthSignIn, startAdminOAuthSignIn } = useAuth();
  const attempted = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (loading || attempted.current) return;
    attempted.current = true;
    const callback = new URL(window.location.href);
    const code = callback.searchParams.get('code') || '';
    const state = callback.searchParams.get('state');
    window.history.replaceState(window.history.state, '', callback.pathname);
    if (!code || !state || !completeAdminOAuthSignIn) {
      setError('The administrator sign-in response is incomplete. Start again from Admincore.');
      return;
    }
    void completeAdminOAuthSignIn(code, state, `${callback.origin}${callback.pathname}`)
      .then(() => router.replace('/'))
      .catch((cause: any) => setError(cause?.message || 'Administrator sign-in could not be completed.'));
  }, [completeAdminOAuthSignIn, loading, router]);

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--surface-solid)] p-8 text-center">
          <h1 className="text-lg font-bold text-[var(--ink)]">Admincore sign-in failed</h1>
          <p role="alert" className="mt-3 text-sm text-[var(--danger)]">{error}</p>
          <button
            type="button"
            className="mt-5 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-ink)] hover:opacity-90"
            onClick={() => {
              if (!startAdminOAuthSignIn) {
                setError('MyAccount sign-in is unavailable. Stop and restart `pnpm run start:admincore`, then refresh this page.');
                return;
              }
              void startAdminOAuthSignIn({ product: 'zolexora-admincore' }).catch((cause: any) => {
                setError(cause?.message || 'Unable to restart administrator sign-in.');
              });
            }}
          >
            Start again
          </button>
        </div>
      </div>
    );
  }

  return <div className="flex min-h-screen items-center justify-center text-sm text-[var(--muted)]">Completing administrator sign-in…</div>;
}
