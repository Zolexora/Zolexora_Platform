import { useEffect, useRef, useState } from 'react';
import { Loader2, ShieldCheck } from 'lucide-react';
import { useAdminAuth } from './useAdminAuth';

export function LoginPage() {
  const { startSignIn } = useAdminAuth();
  const [error, setError] = useState<string | null>(null);
  const [logoFailed, setLogoFailed] = useState(false);
  const started = useRef(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    setError(null);
    try {
      void startSignIn().catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : 'Unable to open MyAccount administrator sign-in.');
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to open MyAccount administrator sign-in.');
    }
  }, [attempt, startSignIn]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-brand-black px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center gap-3">
          {logoFailed ? (
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-silver-800 bg-navy-900/60 text-silver-200" aria-hidden="true">
              <ShieldCheck className="h-7 w-7" />
            </div>
          ) : (
            <img src="/logo.png" alt="Zolexora Fleetcores" onError={() => setLogoFailed(true)} className="h-14 w-14 rounded-2xl object-contain" />
          )}
          <div className="text-center">
            <h1 className="text-xl font-bold tracking-tight text-white">Zolexora Fleetcores</h1>
            <p className="mt-0.5 text-xs font-semibold uppercase tracking-widest text-silver-600">Admin Panel</p>
          </div>
        </div>

        <div className="rounded-2xl border border-silver-900/60 bg-brand-near/60 p-8 text-center shadow-xl backdrop-blur">
          <h2 className="mb-2 text-base font-semibold text-white">Sign in through Zolexora MyAccount</h2>
          <p className="mb-6 text-xs text-silver-500">Platform administrator access is verified by AuthGuard.</p>
          {!error ? (
            <p className="flex items-center justify-center gap-2 text-sm text-silver-400"><Loader2 className="h-4 w-4 animate-spin" />Redirecting to MyAccount…</p>
          ) : (
            <>
              <p role="alert" className="mb-4 text-xs text-rose-300">{error}</p>
              <button type="button" onClick={() => { started.current = false; setAttempt((value) => value + 1); }} className="w-full rounded-xl bg-navy-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-navy-500">
                Try again
              </button>
            </>
          )}
        </div>
        <p className="mt-6 text-center text-xs text-silver-700">Zolexora Platform · Admin Portal</p>
      </div>
    </div>
  );
}
