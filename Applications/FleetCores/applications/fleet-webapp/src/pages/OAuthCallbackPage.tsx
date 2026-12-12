import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Loader2, ArrowLeft } from 'lucide-react';
import { useAuth as useZolexoraAuth } from '@zolexora/auth-client/react';
import { saveAuthSession } from '@zolexora/auth-client/business-session';
import { useAuth } from '../features/auth/useAuth';
import { getCanonicalAppOrigin } from '../lib/runtime';

const OAUTH_RETRY_STORAGE_KEY = 'zolexora_oauth_retry_ts';
const OAUTH_RETRY_WINDOW_MS = 60_000;

function isRecoverableOAuthCallbackError(message: string): boolean {
  return /OAuth sign-in expired|Missing PKCE session state|Authorization code is invalid or expired/i.test(message);
}

export function OAuthCallbackPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { completeOAuthSignIn } = useZolexoraAuth();
  const { adoptBusinessSession } = useAuth();
  const canonicalOrigin = getCanonicalAppOrigin();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    if (canonicalOrigin && window.location.origin !== canonicalOrigin) {
      window.location.replace(`${canonicalOrigin}${window.location.pathname}${window.location.search}${window.location.hash}`);
      return;
    }

    const code = searchParams.get('code');
    const state = searchParams.get('state');
    const oauthErr = searchParams.get('error');

    if (oauthErr) {
      setError(oauthErr);
      return;
    }
    if (!code || !completeOAuthSignIn) {
      setError('Missing authorization code. Please sign in again.');
      return;
    }

    (async () => {
      try {
        const res = await completeOAuthSignIn(code, state, `${canonicalOrigin}/auth/callback`);
        if (res?.access_token && res?.refresh_token) {
          saveAuthSession(res);
          await adoptBusinessSession();
        }
        try {
          sessionStorage.removeItem(OAUTH_RETRY_STORAGE_KEY);
        } catch {
          // ignore storage errors
        }
        navigate('/dashboard', { replace: true });
      } catch (err: any) {
        const message = err?.message || 'Sign-in callback failed.';
        // If PKCE state or the code expired while idle on MyAccount, restart /authentication once cleanly.
        if (isRecoverableOAuthCallbackError(message)) {
          try {
            const lastRetry = Number(sessionStorage.getItem(OAUTH_RETRY_STORAGE_KEY) || '0');
            if (!lastRetry || Date.now() - lastRetry > OAUTH_RETRY_WINDOW_MS) {
              sessionStorage.setItem(OAUTH_RETRY_STORAGE_KEY, String(Date.now()));
              navigate('/authentication', { replace: true });
              return;
            }
          } catch {
            // ignore storage errors and fall through to UI error
          }
        }
        setError(message);
      }
    })();
  }, [searchParams, completeOAuthSignIn, adoptBusinessSession, canonicalOrigin, navigate]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/80 p-8 text-center space-y-4">
        {!error ? (
          <>
            <Loader2 className="h-8 w-8 animate-spin text-cyan-400 mx-auto" />
            <h1 className="text-lg font-semibold text-white">Completing sign-in…</h1>
            <p className="text-sm text-slate-400">Connecting your Zolexora Account to Zolexora Fleetcores.</p>
          </>
        ) : (
          <>
            <h1 className="text-lg font-semibold text-red-400">Sign-in could not be completed</h1>
            <p className="text-sm text-slate-300">{error}</p>
            <div className="pt-2 flex justify-center gap-3">
              <Link
                to="/authentication"
                className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-4 py-2 text-sm font-medium text-white hover:bg-cyan-500"
              >
                Try again
              </Link>
              <Link
                to="/"
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800"
              >
                <ArrowLeft className="h-4 w-4" /> Home
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
