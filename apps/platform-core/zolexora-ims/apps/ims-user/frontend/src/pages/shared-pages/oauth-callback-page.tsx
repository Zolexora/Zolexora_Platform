import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { useAuth as useZolexoraAuth } from '@zolexora/auth-client/react';
import { saveAuthSession } from '@zolexora/auth-client/business-session';
import { useAuth } from '../../lib/auth-context';

export default function OAuthCallbackPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { completeOAuthSignIn } = useZolexoraAuth();
  const { adoptSession } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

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
        const res = await completeOAuthSignIn(code, state, `${window.location.origin}/auth/callback`);
        if (res?.access_token && res?.refresh_token) {
          saveAuthSession(res);
          await adoptSession();
        }
        navigate('/inv/dashboard', { replace: true });
      } catch (err: any) {
        setError(err?.message || 'Sign-in callback failed.');
      }
    })();
  }, [searchParams, completeOAuthSignIn, adoptSession, navigate]);

  return (
    <div className="min-h-screen bg-[#07080e] text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0c0e18] p-8 text-center space-y-4">
        {!error ? (
          <>
            <Loader2 className="w-8 h-8 animate-spin text-indigo-400 mx-auto" />
            <h1 className="text-lg font-semibold text-white">Completing sign-in…</h1>
            <p className="text-xs text-slate-400">Connecting your Zolexora Account to Zolexora IMS.</p>
          </>
        ) : (
          <>
            <h1 className="text-lg font-semibold text-rose-400">Sign-in could not be completed</h1>
            <p className="text-xs text-slate-300">{error}</p>
            <div className="pt-2 flex justify-center gap-3">
              <Link
                to="/login"
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                Try again
              </Link>
              <Link
                to="/landing"
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-white/5"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Home
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
