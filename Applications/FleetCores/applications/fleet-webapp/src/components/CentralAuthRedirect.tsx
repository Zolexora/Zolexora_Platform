import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { useAuth as useZolexoraAuth } from '@zolexora/auth-client/react';
import { useAuth } from '../features/auth/useAuth';
import { getCanonicalAppOrigin } from '../lib/runtime';

/** Sends every Fleetcores sign-in flow to the shared MyAccount authentication page. */
export function CentralAuthRedirect() {
  const navigate = useNavigate();
  const { startOAuthSignIn, myAccountUrl } = useZolexoraAuth();
  const { businessSession, authMe, isLoading } = useAuth();
  const canonicalOrigin = getCanonicalAppOrigin();
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const started = useRef(false);

  useEffect(() => {
    if (canonicalOrigin && window.location.origin !== canonicalOrigin) {
      window.location.replace(`${canonicalOrigin}${window.location.pathname}${window.location.search}${window.location.hash}`);
      return;
    }
    if (isLoading || started.current || !startOAuthSignIn || (businessSession && authMe)) return;
    started.current = true;

    startOAuthSignIn({
      product: 'fleetcores',
      redirectUri: `${canonicalOrigin}/auth/callback`,
      returnTo: canonicalOrigin,
      mode: 'login',
    }).catch((err: unknown) => {
      started.current = false;
      setError(err instanceof Error ? err.message : 'Unable to open MyAccount authentication.');
    });
  }, [attempt, authMe, businessSession, canonicalOrigin, isLoading, startOAuthSignIn]);

  useEffect(() => {
    if (!isLoading && businessSession && authMe?.organisation_id) {
      navigate('/dashboard', { replace: true });
    }
  }, [authMe?.organisation_id, businessSession, isLoading, navigate]);

  useEffect(() => {
    if (!isLoading && businessSession && authMe && !authMe.organisation_id) {
      navigate('/onboarding', { replace: true });
    }
  }, [authMe, businessSession, isLoading, navigate]);

  if (isLoading) {
    return <Loader2 className="h-8 w-8 animate-spin text-cyan-400" />;
  }

  if (businessSession && authMe?.organisation_id) {
    return <Loader2 className="h-8 w-8 animate-spin text-cyan-400" />;
  }

  if (businessSession && authMe) {
    return <Loader2 className="h-8 w-8 animate-spin text-cyan-400" />;
  }

  if (error) {
    return (
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-950/80 p-7 text-center shadow-2xl">
        <h1 className="text-lg font-semibold text-white">Authentication unavailable</h1>
        <p className="mt-2 text-sm text-slate-400">{error}</p>
        <div className="mt-5 flex justify-center gap-3">
          <button
            type="button"
            onClick={() => {
              setError(null);
              started.current = false;
              setAttempt((value) => value + 1);
            }}
            className="rounded-xl bg-cyan-600 px-4 py-2 text-sm font-medium text-white hover:bg-cyan-500"
          >
            Try again
          </button>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800"
          >
            <ArrowLeft className="h-4 w-4" /> Home
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-3 text-center text-slate-400">
      <Loader2 className="h-8 w-8 animate-spin text-cyan-400" />
      <p className="text-sm">Opening Zolexora MyAccount…</p>
      {myAccountUrl && <p className="text-xs text-slate-500">{myAccountUrl.replace(/^https?:\/\//, '')}</p>}
    </div>
  );
}
