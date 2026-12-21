import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { useAdminAuth } from './useAdminAuth';

export function AdminOAuthCallbackPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { isLoading, completeSignIn, startSignIn } = useAdminAuth();
  const [error, setError] = useState<string | null>(null);
  const attempted = useRef(false);

  useEffect(() => {
    if (isLoading || attempted.current) return;
    attempted.current = true;
    const code = searchParams.get('code') || '';
    const state = searchParams.get('state') || '';
    const oauthError = searchParams.get('error');
    window.history.replaceState(window.history.state, '', window.location.pathname);
    if (oauthError) {
      setError(oauthError);
      return;
    }
    if (!code || !state) {
      setError('The AuthGuard response is incomplete. Start sign-in again from Fleet Admin.');
      return;
    }
    void completeSignIn(code, state)
      .then(() => navigate('/', { replace: true }))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Administrator sign-in could not be completed.'));
  }, [completeSignIn, isLoading, navigate, searchParams]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-brand-black px-4 text-center">
      <div className="w-full max-w-md rounded-2xl border border-silver-900/60 bg-brand-near/60 p-8 shadow-xl">
        {!error ? (
          <>
            <Loader2 className="mx-auto h-7 w-7 animate-spin text-silver-300" />
            <h1 className="mt-4 text-lg font-semibold text-white">Completing administrator sign-in…</h1>
            <p className="mt-2 text-sm text-silver-500">Verifying your MyAccount session with AuthGuard.</p>
          </>
        ) : (
          <>
            <h1 className="text-lg font-semibold text-white">Sign-in could not be completed</h1>
            <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>
            <div className="mt-5 flex justify-center gap-3">
              <button type="button" onClick={() => void startSignIn().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Unable to restart sign-in.'))} className="rounded-xl bg-navy-600 px-4 py-2 text-sm font-medium text-white hover:bg-navy-500">
                Start again
              </button>
              <Link to="/" className="inline-flex items-center gap-1.5 rounded-xl border border-silver-700 px-4 py-2 text-sm font-medium text-silver-300 hover:bg-silver-900">
                <ArrowLeft className="h-4 w-4" /> Fleet Admin
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
