import { useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Building2, Home, Loader2, ShieldAlert, ShieldCheck, UserCheck } from 'lucide-react';
import { useAuth as useZolexoraAuth } from '@zolexora/auth-client/react';
import { useAuth } from '../../lib/auth-context';
import { IMS_PRODUCT } from '../../lib/runtime';

export default function LoginPage() {
  const { user, loading } = useAuth();
  const { startOAuthSignIn, myAccountUrl } = useZolexoraAuth();
  const location = useLocation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!loading && user) {
    return <Navigate to={(location.state as { from?: { pathname: string } } | null)?.from?.pathname || '/'} replace />;
  }

  const handleLaunch = async (mode: 'login' | 'signup') => {
    setError(null);
    if (!startOAuthSignIn) {
      setError('Authentication client is not initialized.');
      return;
    }
    setBusy(true);
    try {
      await startOAuthSignIn({
        product: IMS_PRODUCT,
        redirectUri: `${window.location.origin}/auth/callback`,
        returnTo: window.location.origin,
        mode,
      });
    } catch (err: any) {
      setError(err?.message || 'Unable to redirect to Zolexora Account.');
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#07080e] text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0c0e18]/90 p-7 shadow-2xl space-y-5">
        <div className="flex items-center justify-between">
          <Link
            to="/landing"
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/10 hover:text-white transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back
          </Link>
          <Link to="/landing" className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200">
            <Home className="w-3.5 h-3.5" /> Home
          </Link>
        </div>

        <div className="text-center space-y-1">
          <h2 className="text-xl font-bold text-white tracking-tight">Sign in to Zolexora IMS</h2>
          <p className="text-xs text-slate-400">
            Use your central Zolexora Account (<span className="font-mono text-slate-300">myaccount.zolexora.com</span>) for Personal, Business, and Staff logins.
          </p>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-500/20 bg-rose-500/10 p-3 text-xs text-rose-400 flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => handleLaunch('login')}
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 py-2.5 px-4 text-sm font-semibold text-white disabled:opacity-50 cursor-pointer"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserCheck className="w-4 h-4" />}
            Continue with Zolexora Account
            {!busy && <ArrowRight className="w-4 h-4" />}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => handleLaunch('signup')}
            className="w-full flex items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 py-2.5 px-4 text-sm font-medium text-slate-200 disabled:opacity-50 cursor-pointer"
          >
            <Building2 className="w-4 h-4 text-indigo-400" />
            Create Personal or Business Account
          </button>
        </div>

        <div className="rounded-xl border border-white/10 bg-black/20 p-3.5 text-xs text-slate-400 space-y-1">
          <div className="flex items-center gap-2 text-slate-300 font-medium">
            <ShieldCheck className="w-4 h-4 text-indigo-400 flex-shrink-0" />
            OAuth2 PKCE Single Sign-On
          </div>
          {myAccountUrl && (
            <p className="text-[11px] text-slate-500 font-mono truncate">
              {myAccountUrl}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
