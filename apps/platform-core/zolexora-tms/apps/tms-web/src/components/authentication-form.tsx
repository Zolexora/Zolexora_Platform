import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Building2, Home, Loader2, ShieldCheck, UserCheck } from 'lucide-react';
import { useAuth as useZolexoraAuth } from '@zolexora/auth-client/react';

export function AuthenticationForm() {
  const { startOAuthSignIn, myAccountUrl } = useZolexoraAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLaunch = async (mode: 'login' | 'signup') => {
    setError(null);
    if (!startOAuthSignIn) {
      setError('Authentication client is not initialized.');
      return;
    }
    setBusy(true);
    try {
      await startOAuthSignIn({
        product: 'tms',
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
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 hover:text-white transition"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Home
        </Link>
        <Link
          to="/"
          className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200"
        >
          <Home className="h-3.5 w-3.5" />
          Home
        </Link>
      </div>

      <div className="space-y-1.5">
        <h2 className="text-xl font-bold text-white">Sign in to Zolexora TMS</h2>
        <p className="text-sm text-slate-400">
          Authenticate via your central Zolexora Account (<span className="font-mono text-slate-300">myaccount.zolexora.com</span>) for Personal, Business, and Fleet Member workspaces.
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-red-800/70 bg-red-950/50 px-3.5 py-2.5 text-xs text-red-200">
          {error}
        </div>
      )}

      <div className="space-y-3">
        <button
          type="button"
          disabled={busy}
          onClick={() => handleLaunch('login')}
          className="w-full h-11 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-semibold text-sm flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-60"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserCheck className="h-4 w-4" />}
          Continue with Zolexora Account
          {!busy && <ArrowRight className="h-4 w-4" />}
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => handleLaunch('signup')}
          className="w-full h-11 rounded-xl border border-slate-700 bg-slate-900/70 hover:bg-slate-800 text-slate-100 font-medium text-sm flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-60"
        >
          <Building2 className="h-4 w-4 text-cyan-400" />
          Create Personal or Business Account
        </button>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 text-xs text-slate-400 space-y-1">
        <div className="flex items-center gap-2 text-slate-300 font-medium">
          <ShieldCheck className="h-4 w-4 text-cyan-400 shrink-0" />
          Single Sign-On with OAuth2 PKCE
        </div>
        <p>
          Drivers and fleet members created by an organisation can also sign in directly through the unified Zolexora login screen with their assigned Zolexora ID, email, or phone.
        </p>
        {myAccountUrl && (
          <p className="text-[11px] text-slate-500 pt-1">
            Portal: <span className="font-mono text-slate-400">{myAccountUrl}</span>
          </p>
        )}
      </div>
    </div>
  );
}
